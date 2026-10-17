import type { ErrorRequestHandler } from 'express';

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  // Preserve client error statuses from Express's JSON parser without exposing
  // raw input, stack traces, or arbitrary exception messages to clients.
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? error.status
      : undefined;
  const statusCode =
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status < 500
      ? status
      : 500;

  if (statusCode === 500) {
    console.error('Unhandled request error', error);
  }

  const message =
    statusCode === 500
      ? 'Internal server error'
      : statusCode === 413
        ? 'Request body too large'
        : 'Invalid request';

  res.status(statusCode).json({ error: { message } });
};
