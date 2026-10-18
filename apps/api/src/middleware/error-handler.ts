import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { HttpError } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';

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

  if (error instanceof ZodError) {
    res.status(400).json({
      error: {
        message: 'Validation failed',
        details: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
    return;
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({ error: { message: error.message } });
    return;
  }

  if (
    error instanceof Prisma.PrismaClientInitializationError ||
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037'].includes(
        error.code,
      ))
  ) {
    console.error('Database unavailable');
    res.status(503).json({ error: { message: 'Database unavailable' } });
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
    // Raw database errors can contain SQL, credentials, or notification content.
    console.error('Unhandled request error', {
      name: error instanceof Error ? error.name : 'UnknownError',
      ...(error instanceof Prisma.PrismaClientKnownRequestError
        ? { code: error.code }
        : {}),
    });
  }

  const message =
    statusCode === 500
      ? 'Internal server error'
      : statusCode === 413
        ? 'Request body too large'
        : 'Invalid request';

  res.status(statusCode).json({ error: { message } });
};
