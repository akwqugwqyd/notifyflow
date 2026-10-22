import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { readyHandler, startProcessHealth } from '../src/services/readiness.js';

afterEach(() => vi.restoreAllMocks());

it('checks migrated database availability without requiring Kafka or admin login', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const query = vi.fn().mockResolvedValue([]);
  const app = createApp({
    getClient: () => ({ $queryRaw: query }) as unknown as PrismaClient,
  });
  await request(app)
    .get('/ready')
    .expect(200, { status: 'ready', service: 'notifyflow-api' });
  expect(query).toHaveBeenCalledOnce();
  query.mockRejectedValueOnce(
    new Error('private database password and hostname'),
  );
  await request(app)
    .get('/ready')
    .expect(503, { status: 'unavailable', service: 'notifyflow-api' });
  // Liveness stays independent from the failed dependency.
  await request(app).get('/health').expect(200);
  expect(query).toHaveBeenCalledTimes(2);
});

it('bounds readiness response time and coalesces probes against a stalled dependency', async () => {
  let release!: () => void;
  const check = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const app = express().get('/ready', readyHandler('test-service', check, 20));
  await request(app).get('/ready').expect(503);
  await request(app).get('/ready').expect(503);
  expect(check).toHaveBeenCalledOnce();
  release();
});

it('does not open health ports in local publisher/worker processes by default', async () => {
  expect(
    await startProcessHealth('test', async () => {}, { PORT: '3000' }),
  ).toBeUndefined();
  await expect(
    startProcessHealth('test', async () => {}, {
      PROCESS_HEALTH_ENABLED: 'yes',
    }),
  ).rejects.toThrow('PROCESS_HEALTH_ENABLED');
});
