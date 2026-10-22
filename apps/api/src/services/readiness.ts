import express, { type RequestHandler } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import { readConfig } from '../config.js';
import { createKafka } from '../messaging/kafka.js';
import type { MessagingConfig } from '../messaging/config.js';

export async function checkDatabaseReady(database: PrismaClient) {
  // Validate a required migrated table/column even when it contains no rows.
  await database.$queryRaw`SELECT "attemptCount", "nextRetryAt" FROM "Notification" LIMIT 0`;
}

export async function checkKafkaReady(config: MessagingConfig) {
  // Independent, bounded probe: never publish or consume a notification.
  const admin = createKafka(config, {
    retries: 0,
    requestTimeout: 3_000,
  }).admin();
  try {
    await admin.connect();
    const metadata = await admin.fetchTopicMetadata({
      topics: [config.topic, config.deadLetterTopic],
    });
    if (
      metadata.topics.length !== 2 ||
      metadata.topics.some(
        (topic) =>
          !topic.partitions.length ||
          topic.partitions.some(
            (part) => part.leader < 0 || part.partitionErrorCode !== 0,
          ),
      )
    )
      throw new Error('Messaging topics unavailable');
  } finally {
    await admin.disconnect();
  }
}

export function readyHandler(
  service: string,
  check: () => Promise<unknown>,
  timeoutMs = 8_000,
): RequestHandler {
  // Coalesce concurrent probes; a slow dependency cannot create an unbounded
  // collection of queries/connections. A deadline changes HTTP status only;
  // the underlying operation must settle before another probe is started.
  let pending: Promise<unknown> | undefined;
  return async (_req, res) => {
    pending ??= Promise.resolve()
      .then(check)
      .finally(() => {
        pending = undefined;
      });
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pending,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Readiness timeout')),
            timeoutMs,
          );
        }),
      ]);
      res.status(200).json({ status: 'ready', service });
    } catch {
      res.status(503).json({ status: 'unavailable', service });
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function startProcessHealth(
  service: string,
  check: () => Promise<unknown>,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (env.PROCESS_HEALTH_ENABLED !== 'true') {
    if (env.PROCESS_HEALTH_ENABLED && env.PROCESS_HEALTH_ENABLED !== 'false')
      throw new Error('PROCESS_HEALTH_ENABLED must be true or false');
    return undefined;
  }
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok', service }));
  app.get('/ready', readyHandler(service, check));
  const { port, host } = readConfig(env);
  return await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const server = app.listen(port, host, () => resolve(server));
    server.once('error', reject);
  });
}
