export type Organization = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
};
export type Status = 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED' | 'UNKNOWN';
export type Attempt = {
  id: string;
  attemptNumber: number;
  status: string;
  provider: string;
  providerMessageId: string | null;
  providerResponse: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  providerStartedAt: string | null;
};
export type Notification = {
  id: string;
  organizationId: string;
  recipient: string;
  subject: string;
  message: string;
  channel: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  attempts?: Attempt[];
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  exhaustedAt: string | null;
};
export type Stats = {
  total: number;
  sent: number;
  failed: number;
  pending: number;
  processing: number;
  unknown: number;
};
export type Template = {
  id: string;
  name: string;
  subject: string;
  message: string;
  createdAt: string;
};
export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  revokedAt: string | null;
  rawKey?: string;
};
export type Page<T> = {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};
export type Envelope<T> = { data: T };
export type CreateNotificationRequest = {
  recipient: string;
  channel: 'EMAIL';
  subject?: string;
  message?: string;
  templateId?: string;
};
export type CreateTemplateRequest = {
  name: string;
  subject: string;
  message: string;
};
export type CreateOrganizationRequest = { name: string };
export type CreateApiKeyRequest = { name: string };
export type ReconcileNotificationRequest = {
  outcome: 'SENT' | 'FAILED';
  providerMessageId?: string;
  note?: string;
};
export type LoginRequest = { password: string };
export type Session = { authenticated: true; csrfToken: string };
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

// Tokens live only in memory. Authentication itself is an HTTP-only cookie.
let csrfToken = '';
export function setCsrfToken(token: string) {
  csrfToken = token;
}
export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    organizationId?: string;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.organizationId)
    headers['X-Organization-Id'] = options.organizationId;
  if (options.idempotencyKey)
    headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.method && options.method !== 'GET')
    headers['X-CSRF-Token'] = csrfToken;
  let response: Response;
  try {
    const base = import.meta.env.VITE_API_BASE_URL ?? '';
    // Staging keeps one browser origin: no private DNS in the bundle and no
    // cross-site cookie/CORS relaxation. This is a public build-time setting.
    if (base && new URL(base).origin !== window.location.origin)
      throw new Error('API base URL must match the frontend origin');
    response = await fetch(`${base}/api${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
  } catch {
    throw new ApiError(
      'Cannot reach the API. Check that the backend is running.',
      0,
    );
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (response.status === 401)
      window.dispatchEvent(new Event('notifyflow:unauthorized'));
    throw new ApiError(
      body?.error?.message ?? `Request failed (${response.status})`,
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
