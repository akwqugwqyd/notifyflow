import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve, extname } from 'node:path';
import express from 'express';

export type TrustProxySetting = boolean | number | string;

export function parseTrustProxy(
  raw: string | undefined,
  fallback: TrustProxySetting,
): TrustProxySetting {
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'false') return false;
  if (/^[1-9]\d*$/.test(raw)) {
    const hops = Number(raw);
    if (Number.isSafeInteger(hops) && hops <= 10) return hops;
  }
  if (
    /^(loopback|linklocal|uniquelocal)(,\s*(loopback|linklocal|uniquelocal))*$/.test(
      raw,
    )
  ) {
    return raw;
  }
  throw new Error('Invalid TRUST_PROXY configuration');
}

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
  const trustProxy = parseTrustProxy(
    env.TRUST_PROXY,
    env.RAILWAY_ENVIRONMENT_ID ? 1 : false,
  );
  return { port, host, upstream, trustProxy };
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
export function createWebApp(
  config = readWebConfig(),
  distDirectory = resolve(import.meta.dirname, '../dist'),
) {
  const index = resolve(distDirectory, 'index.html');
  if (!existsSync(index))
    throw new Error('Build the frontend before starting its server');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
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
  app.get('/health', (_req, res) =>
    res.json({ status: 'ok', service: 'notifyflow-web' }),
  );
  app.use((req, res, next) => {
    if (!/^\/api(?:\/|$)/i.test(req.path)) return next();
    const headers = forwardedHeaders(req.headers);
    // The API accepts organization Bearer keys or administrator session cookies.
    // Preserve Origin, CSRF and idempotency headers; discard other auth schemes.
    if (req.headers.authorization?.startsWith('Bearer '))
      headers.authorization = req.headers.authorization;
    else delete headers.authorization;
    const clientIp = req.ip && isIP(req.ip) ? req.ip : req.socket.remoteAddress;
    if (clientIp && isIP(clientIp)) headers['x-forwarded-for'] = clientIp;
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
