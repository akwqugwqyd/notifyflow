import { createHash, timingSafeEqual } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import express from 'express';

export function readWebConfig(env: NodeJS.ProcessEnv = process.env) {
  const port = Number(env.PORT ?? '4173');
  if (
    !/^[1-9]\d*$/.test(env.PORT ?? '4173') ||
    !Number.isInteger(port) ||
    port > 65535
  )
    throw new Error('Invalid web PORT');
  const host = env.HOST ?? (env.NODE_ENV === 'production' ? '::' : '127.0.0.1');
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::', '::1'].includes(host))
    throw new Error('Invalid web HOST');
  if (env.NODE_ENV === 'production' && !env.API_UPSTREAM_URL)
    throw new Error('API_UPSTREAM_URL is required in production');
  const upstream = new URL(env.API_UPSTREAM_URL ?? 'http://127.0.0.1:3000');
  if (
    !['http:', 'https:'].includes(upstream.protocol) ||
    upstream.username ||
    upstream.password ||
    upstream.pathname !== '/' ||
    upstream.search ||
    upstream.hash
  )
    throw new Error(
      'API_UPSTREAM_URL must be an HTTP(S) origin without credentials',
    );
  const username = env.STAGING_ACCESS_USERNAME ?? '';
  const password = env.STAGING_ACCESS_PASSWORD ?? '';
  // Fail closed for staging; local Vite development is unaffected.
  if (
    (env.NODE_ENV === 'production' || username || password) &&
    (!/^[A-Za-z0-9._-]{1,64}$/.test(username) ||
      password.length < 24 ||
      password.length > 256 ||
      /[\r\n]/.test(password))
  )
    throw new Error(
      'Configure STAGING_ACCESS_USERNAME and a 24..256 character STAGING_ACCESS_PASSWORD',
    );
  return { port, host, upstream, username, password };
}

const hopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
function forwardedHeaders(original: IncomingHttpHeaders) {
  const excluded = new Set([
    ...hopHeaders,
    ...String(original.connection ?? '')
      .toLowerCase()
      .split(',')
      .map((item) => item.trim()),
  ]);
  return Object.fromEntries(
    Object.entries(original).filter(
      ([key]) =>
        !excluded.has(key) &&
        !key.startsWith('x-forwarded-') &&
        key !== 'forwarded',
    ),
  );
}
function sameSecret(actual: string, expected: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

export function createWebApp(
  config = readWebConfig(),
  distDirectory = resolve(import.meta.dirname, '../dist'),
) {
  const index = resolve(distDirectory, 'index.html');
  if (!existsSync(index))
    throw new Error('Build the frontend before starting its server');
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    });
    next();
  });
  // Only a small, non-sensitive liveness response bypasses the staging gate.
  app.get('/health', (_req, res) =>
    res.json({ status: 'ok', service: 'notifyflow-web' }),
  );
  app.use((req, res, next) => {
    // External API clients retain organization Bearer authentication.
    // This exception cannot authenticate an administrator or read the UI.
    if (
      /^\/api\/v1(?:\/|$)/.test(req.path) &&
      /^Bearer nf_[a-f0-9]{64}$/.test(req.get('authorization') ?? '')
    )
      return next();
    if (!config.username) return next();
    const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(
      req.get('authorization') ?? '',
    );
    const supplied = match
      ? Buffer.from(match[1]!, 'base64').toString('utf8')
      : '';
    if (!sameSecret(supplied, `${config.username}:${config.password}`)) {
      res.set(
        'WWW-Authenticate',
        'Basic realm="NotifyFlow staging", charset="UTF-8"',
      );
      res.status(401).json({ error: { message: 'Staging access required' } });
      return;
    }
    next();
  });
  app.use((req, res, next) => {
    if (!/^\/api(?:\/|$)/i.test(req.path)) return next();
    const headers = forwardedHeaders(req.headers);
    // Basic credentials belong to the web gate, not to the API. Preserve
    // Bearer keys, session cookies, Origin, CSRF and idempotency headers.
    if (req.headers.authorization?.startsWith('Bearer '))
      headers.authorization = req.headers.authorization;
    else delete headers.authorization;
    headers.host = config.upstream.host;
    const send =
      config.upstream.protocol === 'https:' ? httpsRequest : httpRequest;
    const upstream = send(
      {
        protocol: config.upstream.protocol,
        hostname: config.upstream.hostname.replace(/^\[|\]$/g, ''),
        port: config.upstream.port || undefined,
        path: req.originalUrl,
        method: req.method,
        headers,
        timeout: 15_000,
      },
      (response) => {
        res.statusCode = response.statusCode ?? 502;
        // Arrays such as Set-Cookie must remain separate headers.
        for (const [name, value] of Object.entries(
          forwardedHeaders(response.headers),
        ))
          if (value !== undefined) res.setHeader(name, value);
        response.on('error', () => res.destroy());
        response.pipe(res);
      },
    );
    upstream.on('timeout', () =>
      upstream.destroy(new Error('Upstream timeout')),
    );
    upstream.on('error', () => {
      // Never log URLs, headers, credentials, request bodies or raw errors.
      if (!res.headersSent)
        res
          .status(502)
          .json({ error: { message: 'API temporarily unavailable' } });
      else res.destroy();
    });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });
  app.use(
    express.static(distDirectory, {
      index: false,
      dotfiles: 'deny',
      redirect: false,
    }),
  );
  app.use((req, res) => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(req.path);
    } catch {
      res.status(400).end();
      return;
    }
    if (pathname.split('/').some((part) => part.startsWith('.'))) {
      res.status(404).end();
      return;
    }
    if (req.method === 'GET' && req.accepts('html') && !extname(req.path))
      res.sendFile(index);
    else res.status(404).end();
  });
  return app;
}
