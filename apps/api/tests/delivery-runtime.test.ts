import { fork, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { runDeliveryRuntime } from '../src/services/delivery-supervisor.js';

type Event = {
  role: string;
  pid: number;
  kind: string;
  signal?: string;
  host?: string;
  healthEnabled?: string;
  hasProviderKey?: boolean;
};
const running: Array<{ process: ChildProcess; events: Event[] }> = [];
async function unusedPort() {
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const address = socket.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return address.port;
}
async function start(extra: NodeJS.ProcessEnv = {}) {
  const port = await unusedPort();
  const events: Event[] = [];
  let stderr = '';
  const child = fork(
    fileURLToPath(
      new URL('./fixtures/delivery-runtime-harness.ts', import.meta.url),
    ),
    [],
    {
      execArgv: ['--import', 'tsx'],
      // Never pass a developer's database, broker or provider credentials.
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        PROCESS_HEALTH_ENABLED: 'true',
        RESEND_API_KEY: 'synthetic-never-sent',
        ...extra,
      },
      silent: true,
      windowsHide: true,
    },
  );
  running.push({ process: child, events });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  createInterface({ input: child.stdout! }).on('line', (line) => {
    if (!line.startsWith('{')) return;
    const event = JSON.parse(line) as Event;
    events.push(event);
  });
  child.stderr!.on('data', (data: Buffer) => (stderr += data.toString()));
  return {
    process: child,
    port,
    events,
    exited,
    stderr: () => stderr,
    ready: async () => {
      await vi.waitFor(
        () =>
          expect(events.filter((event) => event.kind === 'ready')).toHaveLength(
            2,
          ),
        { timeout: 15_000 },
      );
    },
  };
}
async function request(port: number, path: string) {
  return await fetch(`http://127.0.0.1:${port}${path}`, {
    signal: AbortSignal.timeout(10_000),
  });
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
afterEach(async () => {
  for (const runtime of running.splice(0)) {
    if (
      runtime.process.exitCode === null &&
      runtime.process.signalCode === null
    ) {
      const stopped = new Promise((resolve) =>
        runtime.process.once('exit', resolve),
      );
      runtime.process.kill('SIGKILL');
      await stopped;
    }
    for (const pid of new Set(runtime.events.map((event) => event.pid))) {
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }
});

it('aggregates child readiness and gives each child its own private health port', async () => {
  const runtime = await start({ TEST_UNREADY_ROLE: 'worker' });
  await runtime.ready();
  expect((await request(runtime.port, '/health')).status).toBe(200);
  expect((await request(runtime.port, '/ready')).status).toBe(503);
  await request(8082, '/become-ready');
  const response = await request(runtime.port, '/ready');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    status: 'ready',
    service: 'notifyflow-delivery-runtime',
  });
  expect(runtime.events.filter((event) => event.kind === 'ready')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        host: '127.0.0.1',
        healthEnabled: 'true',
        hasProviderKey: false,
        role: 'publisher',
      }),
      expect.objectContaining({
        host: '127.0.0.1',
        healthEnabled: 'true',
        hasProviderKey: true,
        role: 'worker',
      }),
    ]),
  );
}, 30_000);

it.each([
  ['publisher', 8081, '/exit-zero'],
  ['publisher', 8081, '/exit-error'],
  ['worker', 8082, '/exit-zero'],
  ['worker', 8082, '/exit-error'],
] as const)(
  'fails the service when %s exits unexpectedly (%s %s)',
  async (_role, port, path) => {
    const runtime = await start();
    await runtime.ready();
    await request(port, path);
    expect(await runtime.exited).toBe(1);
    await vi.waitFor(() =>
      expect(runtime.events.every((event) => !alive(event.pid))).toBe(true),
    );
  },
  30_000,
);

it.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGINT'] as const)(
  'forwards %s to both processes and exits cleanly after they stop',
  async (signal) => {
    const runtime = await start();
    await runtime.ready();
    runtime.process.kill(signal);
    expect(await runtime.exited).toBe(0);
    expect(runtime.events.filter((event) => event.kind === 'signal')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'publisher', signal }),
        expect.objectContaining({ role: 'worker', signal }),
      ]),
    );
  },
  30_000,
);

it.skipIf(process.platform === 'win32')(
  'force-kills a stalled sibling at the shutdown deadline',
  async () => {
    const runtime = await start({
      TEST_IGNORE_SHUTDOWN_ROLE: 'publisher',
      TEST_SHUTDOWN_MS: '150',
    });
    await runtime.ready();
    runtime.process.kill('SIGTERM');
    expect(await runtime.exited).toBe(1);
    expect(runtime.stderr()).toContain('shutdown deadline exceeded');
    await vi.waitFor(() =>
      expect(runtime.events.every((event) => !alive(event.pid))).toBe(true),
    );
  },
  30_000,
);

it('stops its sibling if a child cannot load its entrypoint', async () => {
  const runtime = await start({ TEST_MISSING_WORKER: '1' });
  expect(await runtime.exited).toBe(1);
  await vi.waitFor(() =>
    expect(runtime.events.every((event) => !alive(event.pid))).toBe(true),
  );
}, 30_000);

it('does not launch children when shutdown was already requested', async () => {
  const stop = new AbortController();
  stop.abort('SIGTERM');
  expect(
    await runDeliveryRuntime({
      entries: { publisher: 'unused', worker: 'unused' },
      signal: stop.signal,
      env: {},
    }),
  ).toBe(0);
});

it('rejects a supervisor port that would collide with either child', async () => {
  for (const port of ['8081', '8082'])
    await expect(
      runDeliveryRuntime({
        entries: { publisher: 'unused', worker: 'unused' },
        signal: new AbortController().signal,
        env: { PORT: port },
      }),
    ).rejects.toThrow('PORT must differ');
});
