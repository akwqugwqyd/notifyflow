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
  it('redacts API keys mistakenly placed in request paths', async () => {
    const key = `nf_${'a'.repeat(64)}`;
    await request(app).get(`/unknown/${key}`).expect(404);
    const output = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(output).not.toContain(key);
    expect(output).toContain('[REDACTED]');
  });
  it('logs the complete mounted route without query parameters', async () => {
    await request(app)
      .get('/api/v1/notifications/not-a-uuid?token=secret')
      .expect(401);

    expect(console.info).toHaveBeenCalledOnce();
    const entry = vi.mocked(console.info).mock.calls[0]?.[0] as string;
    expect(JSON.parse(entry)).toMatchObject({
      method: 'GET',
      path: '/api/v1/notifications/not-a-uuid',
      statusCode: 401,
    });
  });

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
      requestId: expect.any(String),
      method: 'POST',
      path: '/does-not-exist',
      statusCode: 404,
      durationMs: expect.any(Number),
    });
  });

  it('propagates a valid X-Request-Id header into response headers and logs', async () => {
    const response = await request(app)
      .get('/health')
      .set('X-Request-Id', 'req-trace-123')
      .expect(200);
    expect(response.headers['x-request-id']).toBe('req-trace-123');
    const entry = vi.mocked(console.info).mock.calls[0]?.[0] as string;
    expect(JSON.parse(entry)).toMatchObject({
      requestId: 'req-trace-123',
      method: 'GET',
      path: '/health',
      statusCode: 200,
    });
  });
});
