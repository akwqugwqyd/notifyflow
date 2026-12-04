import type { RequestHandler } from 'express';
import { HttpError } from '../errors.js';
import { organizationId } from '../middleware/auth.js';
import type { NotificationService } from '../services/notification-service.js';
import {
  createNotificationSchema,
  listNotificationsSchema,
  notificationIdSchema,
  idempotencyKeySchema,
} from '../validation/notification.js';

export function createNotificationController(
  service: NotificationService,
  creationStatus: 201 | 202 = 202,
) {
  const create: RequestHandler = async (req, res) => {
    const contentType = req
      .get('Content-Type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== 'application/json')
      throw new HttpError(415, 'Content-Type must be application/json');
    const input = createNotificationSchema.parse(req.body);
    const key = idempotencyKeySchema.parse(req.get('Idempotency-Key'));
    const { notification, created } = await service.create(
      input,
      organizationId(res),
      key,
    );
    console.info(
      JSON.stringify({
        event: 'notification_accepted',
        requestId:
          typeof res.locals.requestId === 'string'
            ? res.locals.requestId
            : undefined,
        notificationId: notification.id,
        organizationId: notification.organizationId,
        status: notification.status,
        created,
      }),
    );
    res
      .location(`/api/v1/notifications/${notification.id}`)
      .status(created ? creationStatus : 200)
      .json({ data: notification });
  };
  const getById: RequestHandler = async (req, res) => {
    const id = notificationIdSchema.parse(req.params.id);
    res.json({ data: await service.getById(id, organizationId(res)) });
  };
  const list: RequestHandler = async (req, res) => {
    const query = listNotificationsSchema.parse(req.query);
    res.json(await service.list(query, organizationId(res)));
  };
  return { create, getById, list };
}
