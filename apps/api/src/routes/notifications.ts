import { Router } from 'express';
import { createNotificationController } from '../controllers/notification-controller.js';
import type { NotificationService } from '../services/notification-service.js';

export function createNotificationRouter(service: NotificationService) {
  const router = Router();
  const controller = createNotificationController(service);
  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.getById);
  return router;
}
