import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';

export const requestLogger: RequestHandler = (req, res, next) => {
  const startedAt = performance.now();
  // Express trims req.url while a mounted router handles the response.
  const path = req.path.replace(/nf_[a-f0-9]{64}/g, '[REDACTED]');

  res.once('finish', () => {
    console.info(
      JSON.stringify({
        method: req.method,
        path,
        statusCode: res.statusCode,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      }),
    );
  });

  next();
};
