import express from 'express';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { requestLogger } from './middleware/request-logger.js';
import { createHealthRouter } from './routes/health.js';
import { checkDatabaseReady } from './services/readiness.js';
import { createMetricsCollector } from './services/metrics.js';
import { createNotificationRepository } from './repositories/notification-repository.js';
import { createNotificationRouter } from './routes/notifications.js';
import {
  createNotificationService,
  type NotificationService,
} from './services/notification-service.js';
import { getDatabase } from './database.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { createAuth } from './middleware/auth.js';
import {
  createOrganizationRateLimiter,
  readNotificationRateLimitConfig,
  type RateLimitConfig,
} from './middleware/rate-limit.js';
import {
  readAdminConfig,
  readTrustProxy,
  type AdminConfig,
  type TrustProxySetting,
} from './config.js';
import { createManagementRouter } from './routes/management.js';
import { createManagementRepository } from './repositories/management-repository.js';

export function createApp(
  options: {
    getClient?: () => PrismaClient;
    notificationService?: NotificationService;
    creationStatus?: 201 | 202;
    getAdminConfig?: () => AdminConfig;
    notificationRateLimit?: RateLimitConfig;
    trustProxy?: TrustProxySetting;
  } = {},
) {
  const getClient = options.getClient ?? getDatabase;
  const app = express();
  const auth = createAuth(getClient, options.getAdminConfig ?? readAdminConfig);
  const createLimiter = createOrganizationRateLimiter(
    options.notificationRateLimit ?? readNotificationRateLimitConfig(),
  );
  const collectMetrics = createMetricsCollector(getClient);
  app.disable('x-powered-by');
  app.set('trust proxy', options.trustProxy ?? readTrustProxy());
  app.use(requestLogger);
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(
    createHealthRouter(() => checkDatabaseReady(getClient()), collectMetrics),
  );
  app.use(
    '/api',
    createManagementRouter(createManagementRepository(getClient), auth),
  );
  app.use(
    '/api/v1/notifications',
    auth.authenticate,
    auth.requireOrganization,
    createNotificationRouter(
      options.notificationService ??
        createNotificationService(createNotificationRepository(getClient)),
      options.creationStatus ?? 202,
      createLimiter,
    ),
  );
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
export const app = createApp();
