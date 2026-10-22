import { Router } from 'express';
import { getHealth } from '../controllers/health-controller.js';
import { readyHandler } from '../services/readiness.js';

export function createHealthRouter(checkReady: () => Promise<unknown>) {
  const router = Router();
  router.get('/health', getHealth);
  router.get('/ready', readyHandler('notifyflow-api', checkReady));
  return router;
}
