import { Router, type RequestHandler } from 'express';
import { createNotificationController } from '../controllers/notification-controller.js';
import type { NotificationService } from '../services/notification-service.js';

export function createNotificationRouter(
  service: NotificationService,
  creationStatus: 201 | 202 = 202,
  createLimiter: RequestHandler = (_req, _res, next) => next(),
) {
  const router = Router();
  const controller = createNotificationController(service, creationStatus);
  router.post('/', createLimiter, controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.getById);
  return router;
}
