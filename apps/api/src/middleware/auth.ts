import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { readAdminConfig, type AdminConfig } from '../config.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { HttpError } from '../errors.js';
import { hashToken, randomToken, verifyPassword } from '../security.js';

export type Actor =
  | { kind: 'admin'; csrfToken: string }
  | { kind: 'apiKey'; organizationId: string };
const cookieName = 'notifyflow_session';
const sessionDuration = 8 * 60 * 60 * 1000;
const mutations = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export function organizationId(res: Response): string {
  return res.locals.organizationId as string;
}

function sessionToken(req: Request) {
  return req.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
}

export function createAuth(
  getClient: () => PrismaClient,
  getConfig: () => AdminConfig = readAdminConfig,
) {
  // Loopback MVP rate limiting. This bounded in-memory limiter is not distributed.
  const failures = new Map<string, { count: number; until: number }>();
  function checkOrigin(req: Request) {
    if (req.get('Origin') !== getConfig().origin)
      throw new HttpError(403, 'Untrusted request origin');
  }
  function setCookie(res: Response, value: string, expires: Date) {
    res.cookie(cookieName, value, {
      httpOnly: true,
      secure: getConfig().secure,
      sameSite: 'strict',
      path: '/api',
      expires,
    });
  }
  const authenticate: RequestHandler = async (req, res, next) => {
    const authorization = req.get('Authorization');
    if (authorization) {
      const match = /^Bearer (nf_[a-f0-9]{64})$/.exec(authorization);
      if (!match) throw new HttpError(401, 'Invalid API key');
      const key = await getClient().apiKey.findUnique({
        where: { keyHash: hashToken(match[1]!) },
      });
      if (!key || key.revokedAt)
        throw new HttpError(401, 'Invalid or revoked API key');
      res.locals.actor = {
        kind: 'apiKey',
        organizationId: key.organizationId,
      } satisfies Actor;
      next();
      return;
    }
    const token = sessionToken(req);
    if (!token || !/^[a-f0-9]{64}$/.test(token))
      throw new HttpError(401, 'Sign in required');
    const session = await getClient().adminSession.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (
      !session ||
      session.expiresAt.getTime() <= Date.now() ||
      session.credentialVersion !== hashToken(getConfig().passwordHash)
    )
      throw new HttpError(401, 'Session expired; sign in again');
    if (mutations.has(req.method)) {
      checkOrigin(req);
      if (req.get('X-CSRF-Token') !== session.csrfToken)
        throw new HttpError(403, 'Invalid CSRF token');
    }
    res.locals.actor = {
      kind: 'admin',
      csrfToken: session.csrfToken,
    } satisfies Actor;
    next();
  };
  const requireAdmin: RequestHandler = (_req, res, next) => {
    if ((res.locals.actor as Actor).kind !== 'admin')
      throw new HttpError(403, 'Administrator access required');
    next();
  };
  const requireOrganization: RequestHandler = async (req, res, next) => {
    const actor = res.locals.actor as Actor;
    const id =
      actor.kind === 'apiKey'
        ? actor.organizationId
        : z.uuid().parse(req.get('X-Organization-Id'));
    if (
      !(await getClient().organization.findUnique({
        where: { id },
        select: { id: true },
      }))
    )
      throw new HttpError(404, 'Organization not found');
    res.locals.organizationId = id;
    next();
  };
  const login: RequestHandler = async (req, res) => {
    checkOrigin(req);
    const { password } = z
      .strictObject({ password: z.string().min(1).max(256) })
      .parse(req.body);
    const ip = req.ip ?? 'loopback';
    const now = Date.now();
    for (const [key, value] of failures)
      if (value.until < now) failures.delete(key);
    const previous = failures.get(ip);
    if (previous && previous.count >= 5)
      throw new HttpError(
        429,
        'Too many sign-in attempts; try again in 15 minutes',
      );
    const record = previous ?? { count: 0, until: now + 15 * 60 * 1000 };
    record.count++;
    if (failures.size >= 1000 && !failures.has(ip))
      throw new HttpError(429, 'Sign-in temporarily limited');
    failures.set(ip, record);
    if (!(await verifyPassword(password, getConfig().passwordHash)))
      throw new HttpError(401, 'Invalid password');
    failures.delete(ip);
    const client = getClient();
    const oldToken = sessionToken(req);
    if (oldToken)
      await client.adminSession.deleteMany({
        where: { tokenHash: hashToken(oldToken) },
      });
    await client.adminSession.deleteMany({
      where: { expiresAt: { lte: new Date() } },
    });
    const token = randomToken();
    const csrfToken = randomToken();
    const expiresAt = new Date(now + sessionDuration);
    await client.adminSession.create({
      data: {
        tokenHash: hashToken(token),
        csrfToken,
        expiresAt,
        credentialVersion: hashToken(getConfig().passwordHash),
      },
    });
    setCookie(res, token, expiresAt);
    res.json({ data: { authenticated: true, csrfToken, expiresAt } });
  };
  const session: RequestHandler = (_req, res) => {
    res.json({
      data: {
        authenticated: true,
        csrfToken: (res.locals.actor as Extract<Actor, { kind: 'admin' }>)
          .csrfToken,
      },
    });
  };
  const logout: RequestHandler = async (req, res) => {
    const token = sessionToken(req);
    if (token)
      await getClient().adminSession.deleteMany({
        where: { tokenHash: hashToken(token) },
      });
    setCookie(res, '', new Date(0));
    res.status(204).end();
  };
  return {
    authenticate,
    requireAdmin,
    requireOrganization,
    login,
    session,
    logout,
  };
}
