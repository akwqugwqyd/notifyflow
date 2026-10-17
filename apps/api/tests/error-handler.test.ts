import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../src/middleware/error-handler.js';

describe('centralized error handling', () => {
  it('handles rejected asynchronous handlers without leaking internal details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = express();
    app.get('/failure', async () => {
      throw new Error('private internal details');
    });
    app.use(errorHandler);

    const response = await request(app).get('/failure').expect(500);

    expect(response.body).toEqual({
      error: { message: 'Internal server error' },
    });
    expect(log).toHaveBeenCalledOnce();
  });
});
