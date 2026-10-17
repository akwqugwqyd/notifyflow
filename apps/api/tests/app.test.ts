import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

describe('GET /health', () => {
  it('returns HTTP 200 with the health response as JSON', async () => {
    const response = await request(app)
      .get('/health')
      .expect('Content-Type', /json/)
      .expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      service: 'notifyflow-api',
    });
  });
});

describe('request handling', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const response = await request(app)
      .get('/does-not-exist')
      .expect('Content-Type', /json/)
      .expect(404);

    expect(response.body).toEqual({ error: { message: 'Route not found' } });
  });

  it('handles malformed JSON with a client error', async () => {
    const response = await request(app)
      .post('/does-not-exist')
      .set('Content-Type', 'application/json')
      .send('{"incomplete":')
      .expect(400);

    expect(response.body).toEqual({ error: { message: 'Invalid request' } });
  });

  it('rejects JSON bodies larger than the configured limit', async () => {
    const response = await request(app)
      .post('/does-not-exist')
      .send({ data: 'x'.repeat(101 * 1024) })
      .expect(413);

    expect(response.body).toEqual({
      error: { message: 'Request body too large' },
    });
  });

  it('logs completion metadata without query strings or request bodies', async () => {
    await request(app)
      .post('/does-not-exist?token=secret')
      .send({ sensitive: 'private' })
      .expect(404);

    expect(console.info).toHaveBeenCalledOnce();
    const entry = vi.mocked(console.info).mock.calls[0]?.[0] as string;
    expect(JSON.parse(entry)).toEqual({
      method: 'POST',
      path: '/does-not-exist',
      statusCode: 404,
      durationMs: expect.any(Number),
    });
  });
});
