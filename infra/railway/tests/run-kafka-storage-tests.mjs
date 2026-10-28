import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const result = spawnSync(
  'docker',
  [
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    '0',
    // Override every base-image VOLUME: tests must not create anonymous volumes.
    '--tmpfs',
    '/var/lib/kafka/data:rw,size=1m',
    '--tmpfs',
    '/etc/kafka/secrets:rw,size=1m',
    '--tmpfs',
    '/mnt/shared/config:rw,size=1m',
    '--mount',
    `type=bind,source=${source},target=/tests,readonly`,
    '--entrypoint',
    'bash',
    'apache/kafka:3.9.1',
    '/tests/tests/kafka-storage.test.sh',
  ],
  { stdio: 'inherit', windowsHide: true },
);
if (result.error)
  console.error('Kafka storage tests need a running local Docker engine.');
process.exitCode = result.status ?? 1;
