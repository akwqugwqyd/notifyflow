import express from 'express';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { requestLogger } from './middleware/request-logger.js';
import { healthRouter } from './routes/health.js';

export const app = express();

app.disable('x-powered-by');
app.use(requestLogger);
app.use(express.json({ limit: '100kb' }));
app.use(healthRouter);
app.use(notFound);
app.use(errorHandler);
