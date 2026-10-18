import { Router } from 'express';
import { z } from 'zod';
import type { createAuth } from '../middleware/auth.js';
import { organizationId } from '../middleware/auth.js';
import type { createManagementRepository } from '../repositories/management-repository.js';
import { messageSchema, subjectSchema } from '../validation/notification.js';

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !value.includes('\0'));
export function createManagementRouter(
  repository: ReturnType<typeof createManagementRepository>,
  auth: ReturnType<typeof createAuth>,
) {
  const router = Router();
  router.post('/admin/login', auth.login);
  router.get(
    '/admin/session',
    auth.authenticate,
    auth.requireAdmin,
    auth.session,
  );
  router.post(
    '/admin/logout',
    auth.authenticate,
    auth.requireAdmin,
    auth.logout,
  );
  router.use('/admin/organizations', auth.authenticate, auth.requireAdmin);
  router.get('/admin/organizations', async (_req, res) =>
    res.json({ data: await repository.organizations() }),
  );
  router.post('/admin/organizations', async (req, res) => {
    const { name } = z.strictObject({ name: nameSchema }).parse(req.body);
    res.status(201).json({ data: await repository.createOrganization(name) });
  });
  router.get('/admin/organizations/:id', async (req, res) =>
    res.json({
      data: await repository.organization(z.uuid().parse(req.params.id)),
    }),
  );
  router.get('/admin/organizations/:id/api-keys', async (req, res) =>
    res.json({ data: await repository.keys(z.uuid().parse(req.params.id)) }),
  );
  router.post('/admin/organizations/:id/api-keys', async (req, res) => {
    const { name } = z.strictObject({ name: nameSchema }).parse(req.body);
    res.status(201).json({
      data: await repository.createKey(z.uuid().parse(req.params.id), name),
    });
  });
  router.delete(
    '/admin/organizations/:id/api-keys/:keyId',
    async (req, res) => {
      await repository.revokeKey(
        z.uuid().parse(req.params.id),
        z.uuid().parse(req.params.keyId),
      );
      res.status(204).end();
    },
  );
  router.get(
    '/v1/stats',
    auth.authenticate,
    auth.requireOrganization,
    async (_req, res) =>
      res.json({ data: await repository.stats(organizationId(res)) }),
  );
  router.use(
    '/v1/templates',
    auth.authenticate,
    auth.requireAdmin,
    auth.requireOrganization,
  );
  router.get('/v1/templates', async (_req, res) =>
    res.json({ data: await repository.templates(organizationId(res)) }),
  );
  router.post('/v1/templates', async (req, res) => {
    const input = z
      .strictObject({
        name: nameSchema,
        subject: subjectSchema,
        message: messageSchema,
      })
      .parse(req.body);
    res.status(201).json({
      data: await repository.createTemplate(organizationId(res), input),
    });
  });
  return router;
}
