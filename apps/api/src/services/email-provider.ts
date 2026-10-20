export type EmailInput = {
  id: string;
  recipient: string;
  subject: string;
  message: string;
};
export type DeliveryResult =
  | { ok: true; providerMessageId: string; httpStatus: number }
  | { ok: false; errorCode: string; errorMessage: string; httpStatus?: number };
export type EmailProvider = {
  send(input: EmailInput): Promise<DeliveryResult>;
};

// Use native fetch rather than adding an SDK for one bounded HTTP operation.
export function createResendProvider(
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): EmailProvider {
  return {
    async send(input) {
      if (!env.RESEND_API_KEY || !env.EMAIL_FROM)
        return {
          ok: false,
          errorCode: 'PROVIDER_NOT_CONFIGURED',
          errorMessage:
            'Configure RESEND_API_KEY and EMAIL_FROM in the worker environment before delivery.',
        };
      try {
        const response = await fetcher('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `notification/${input.id}`,
          },
          body: JSON.stringify({
            from: env.EMAIL_FROM,
            to: [input.recipient],
            subject: input.subject,
            text: input.message,
          }),
        });
        // Never persist arbitrary provider bodies: they can echo credentials or content.
        if (!response.ok) {
          await response.body?.cancel();
          return {
            ok: false,
            errorCode: `PROVIDER_HTTP_${response.status}`,
            httpStatus: response.status,
            errorMessage: [429, 503].includes(response.status)
              ? 'Provider temporarily rejected the request. Delivery can be retried according to the configured policy.'
              : [409, 500, 502, 504].includes(response.status)
                ? 'Provider returned an ambiguous response. Acceptance cannot be ruled out; manual reconciliation required.'
                : 'Resend rejected the request. Check sender verification, credentials, recipient restrictions, and provider limits.',
          };
        }
        const body: unknown = await response.json();
        if (
          typeof body !== 'object' ||
          body === null ||
          !('id' in body) ||
          typeof body.id !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,255}$/.test(body.id)
        )
          return {
            ok: false,
            errorCode: 'PROVIDER_INVALID_RESPONSE',
            errorMessage:
              'Provider acceptance could not be confirmed. No automatic retry was made.',
          };
        return {
          ok: true,
          providerMessageId: body.id,
          httpStatus: response.status,
        };
      } catch {
        return {
          ok: false,
          errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
          errorMessage:
            'Provider timeout or network failure. Email acceptance is unknown; do not blindly resend. No automatic retry was made.',
        };
      }
    },
  };
}
