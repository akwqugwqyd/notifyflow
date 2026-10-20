import { describe, expect, it, vi } from 'vitest';
import { createResendProvider } from '../src/services/email-provider.js';

const input = {
  id: '123',
  recipient: 'person@example.com',
  subject: 'Hello',
  message: '<plain text>',
};
const env = {
  RESEND_API_KEY: 're_test_private',
  EMAIL_FROM: 'sender@example.com',
};
describe('Resend transport without real external requests', () => {
  it('sends plain text with a stable provider idempotency key and a timeout', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 'provider-123' }), { status: 200 }),
      );
    const result = await createResendProvider(env, fetcher).send(input);
    expect(result).toEqual({
      ok: true,
      providerMessageId: 'provider-123',
      httpStatus: 200,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect(options?.headers).toMatchObject({
      'Idempotency-Key': 'notification/123',
      Authorization: 'Bearer re_test_private',
    });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(options!.body as string)).toEqual({
      from: env.EMAIL_FROM,
      to: [input.recipient],
      subject: input.subject,
      text: input.message,
    });
  });
  it('reports missing configuration without making a network request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await createResendProvider({}, fetcher).send(input)).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_NOT_CONFIGURED',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reuses the logical provider idempotency key on a later confirmed-rejection retry', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ id: 'provider-accepted' }));
    const provider = createResendProvider(env, fetcher);
    expect(await provider.send(input)).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_HTTP_503',
      httpStatus: 503,
    });
    expect(await provider.send(input)).toMatchObject({
      ok: true,
      providerMessageId: 'provider-accepted',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, options] of fetcher.mock.calls)
      expect(options?.headers).toMatchObject({
        'Idempotency-Key': 'notification/123',
      });
  });
  it('records only safe metadata for provider rejections', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('re_test_private content', { status: 422 }),
      );
    const result = await createResendProvider(env, fetcher).send(input);
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_HTTP_422',
      httpStatus: 422,
    });
    expect(JSON.stringify(result)).not.toContain('re_test_private');
  });
  it.each(['network', 'timeout'])(
    'treats %s failures as ambiguous and never retries',
    async (kind) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockRejectedValue(
          kind === 'timeout'
            ? new DOMException('timed out', 'TimeoutError')
            : new Error('network private'),
        );
      expect(
        await createResendProvider(env, fetcher).send(input),
      ).toMatchObject({ ok: false, errorCode: 'PROVIDER_OUTCOME_UNKNOWN' });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it('treats a missing provider identifier as unconfirmed acceptance', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    expect(await createResendProvider(env, fetcher).send(input)).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_INVALID_RESPONSE',
    });
  });
});
