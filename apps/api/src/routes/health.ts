import { Router } from 'express';
import { getHealth } from '../controllers/health-controller.js';
import { readyHandler } from '../services/readiness.js';

export function createHealthRouter(
  checkReady: () => Promise<unknown>,
  getMetrics?: () => Promise<string>,
) {
  const router = Router();
  router.get('/health', getHealth);
  router.get('/ready', readyHandler('notifyflow-api', checkReady));
  if (getMetrics) {
    router.get('/metrics', async (_req, res) => {
      const body = await getMetrics();
      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.status(200).send(body);
    });
  }
  return router;
}
