import { fork, type ChildProcess } from 'node:child_process';
import { readConfig } from '../config.js';
import { startProcessHealth } from './readiness.js';
import { KafkaDiagnosticError } from '../messaging/diagnostics.js';

type Role = 'publisher' | 'worker';
const childPorts: Record<Role, number> = { publisher: 8081, worker: 8082 };

export async function runDeliveryRuntime(options: {
  entries: Record<Role, string>;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  shutdownTimeoutMs?: number;
}): Promise<number> {
  const env = options.env ?? process.env;
  const { port } = readConfig(env);
  if (Object.values(childPorts).includes(port))
    throw new Error('Delivery runtime PORT must differ from 8081 and 8082');
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 35_000;
  if (!Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 1)
    throw new Error('Invalid delivery shutdown timeout');
  if (options.signal.aborted) return 0;

  const children: Array<{
    role: Role;
    process: ChildProcess;
    exited: boolean;
  }> = [];
  const healthStop = new AbortController();
  let stopping = false;
  let finished = false;
  let exitCode = 0;
  let forwardedSignal: NodeJS.Signals = 'SIGTERM';
  let timer: NodeJS.Timeout | undefined;
  let resolveDone!: (code: number) => void;
  const done = new Promise<number>((resolve) => {
    resolveDone = resolve;
  });
  const healthy = () =>
    !stopping &&
    children.length === 2 &&
    children.every((child) => !child.exited);
  const health = await startProcessHealth(
    'notifyflow-delivery-runtime',
    async () => {
      if (!healthy()) throw new Error('Delivery processes unavailable');
      await Promise.all(
        children.map(async ({ role }) => {
          try {
            const response = await fetch(
              `http://127.0.0.1:${childPorts[role]}/ready`,
              {
                signal: AbortSignal.any([
                  healthStop.signal,
                  AbortSignal.timeout(7_000),
                ]),
                redirect: 'error',
              },
            );
            await response.body?.cancel();
            if (response.status !== 200)
              throw new Error('Delivery child is not ready');
          } catch (error) {
            throw new KafkaDiagnosticError(
              `${role}-readiness`,
              'unknown',
              error,
            );
          }
        }),
      );
      if (!healthy()) throw new Error('Delivery processes stopping');
    },
    env,
  );

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    options.signal.removeEventListener('abort', abort);
    resolveDone(exitCode);
  };
  const checkFinished = () => {
    if (stopping && children.every((child) => child.exited)) finish();
  };
  const stop = (signal: NodeJS.Signals, failed: boolean) => {
    if (failed) exitCode = 1;
    if (stopping) return;
    stopping = true;
    forwardedSignal = signal;
    healthStop.abort();
    health?.close();
    health?.closeAllConnections();
    // Children already have 30-second drain deadlines. The supervisor grants
    // five extra seconds, then kills stragglers and tells its entrypoint to exit.
    timer = setTimeout(() => {
      exitCode = 1;
      for (const child of children)
        if (!child.exited) child.process.kill('SIGKILL');
      console.error('Delivery runtime shutdown deadline exceeded');
      finish();
    }, shutdownTimeoutMs);
    for (const child of children) if (!child.exited) child.process.kill(signal);
    checkFinished();
  };
  function abort() {
    stop(options.signal.reason === 'SIGINT' ? 'SIGINT' : 'SIGTERM', false);
  }
  options.signal.addEventListener('abort', abort, { once: true });
  if (options.signal.aborted) abort();

  try {
    for (const role of ['publisher', 'worker'] as const) {
      if (stopping) break;
      const childEnv: NodeJS.ProcessEnv = {
        ...env,
        HOST: '127.0.0.1',
        PORT: String(childPorts[role]),
        PROCESS_HEALTH_ENABLED: 'true',
      };
      // The publisher needs PostgreSQL/Kafka, never provider credentials.
      if (role === 'publisher') {
        delete childEnv.RESEND_API_KEY;
        delete childEnv.EMAIL_FROM;
      }
      const child = {
        role,
        process: fork(options.entries[role], [], {
          env: childEnv,
          execArgv: [],
          stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
          windowsHide: true,
        }),
        exited: false,
      };
      children.push(child);
      child.process.once('error', () => {
        if (!child.process.pid) child.exited = true;
        console.error('Delivery process error', { role });
        stop('SIGTERM', true);
        checkFinished();
      });
      child.process.once('exit', (code, signal) => {
        child.exited = true;
        if (!stopping) {
          console.error('Delivery process exited unexpectedly', {
            role,
            code,
            signal,
          });
          stop('SIGTERM', true);
        } else if (code !== 0 && signal !== forwardedSignal) exitCode = 1;
        checkFinished();
      });
      child.process.once('disconnect', () => {
        if (!stopping) {
          console.error('Delivery process disconnected unexpectedly', { role });
          stop('SIGTERM', true);
        }
      });
    }
  } catch {
    console.error('Delivery runtime could not launch both processes');
    stop('SIGTERM', true);
  }
  return await done;
}
