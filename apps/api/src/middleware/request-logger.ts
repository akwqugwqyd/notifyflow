import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import { recordHttpRequest } from '../services/metrics.js';

const requestIdPattern = /^[a-zA-Z0-9._-]{1,128}$/;

export const requestLogger: RequestHandler = (req, res, next) => {
  const startedAt = performance.now();
  const incomingId = req.get('X-Request-Id');
  const requestId =
    incomingId && requestIdPattern.test(incomingId) ? incomingId : randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  // Express trims req.url while a mounted router handles the response.
  const path = req.path.replace(/nf_[a-f0-9]{64}/g, '[REDACTED]');

  res.once('finish', () => {
    recordHttpRequest(req.method, res.statusCode);
    console.info(
      JSON.stringify({
        requestId,
        method: req.method,
        path,
        statusCode: res.statusCode,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      }),
    );
  });

  next();
};
