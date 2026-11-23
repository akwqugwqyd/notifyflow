// Synthetic data for visual verification only. No request reaches a real provider.
export const organization = {
  id: 'org-example',
  name: 'Example workspace',
  createdAt: '2026-10-18T00:00:00Z',
  updatedAt: '2026-10-18T00:00:00Z',
};
export const notifications = [
  'SENT',
  'FAILED',
  'UNKNOWN',
  'PENDING',
  'PROCESSING',
].map((status, index) => ({
  id: `notification-${index + 1}`,
  organizationId: organization.id,
  recipient: 'person@example.com',
  subject: [
    'Welcome to your workspace',
    'Your receipt is ready',
    'Confirm your email address',
    'Your account update',
    'Password reset requested',
  ][index],
  message:
    'Hello,\n\nThis is sample message content for frontend verification.\n\nThank you.',
  channel: 'EMAIL',
  status,
  createdAt: '2026-10-31T12:00:00Z',
  updatedAt: '2026-10-31T12:01:00Z',
  attemptCount: status === 'PENDING' ? 1 : 2,
  maxAttempts: 3,
  nextRetryAt: status === 'PENDING' ? '2099-01-01T00:00:00Z' : null,
  exhaustedAt: status === 'FAILED' ? '2026-10-31T12:01:00Z' : null,
  attempts: [
    {
      id: `attempt-${index}`,
      attemptNumber: 1,
      provider: 'smtp',
      status:
        status === 'SENT'
          ? 'SENT'
          : status === 'UNKNOWN'
            ? 'UNKNOWN'
            : 'FAILED',
      startedAt: '2026-10-31T12:00:00Z',
      finishedAt: '2026-10-31T12:01:00Z',
      providerStartedAt: '2026-10-31T12:00:01Z',
      providerMessageId: status === 'SENT' ? 'example-provider-message' : null,
      providerResponse: {
        diagnostic: status === 'SENT' ? 'accepted' : 'sample provider response',
      },
      errorCode:
        status === 'SENT'
          ? null
          : status === 'UNKNOWN'
            ? 'PROVIDER_TIMEOUT'
            : 'PROVIDER_REJECTED',
      errorMessage:
        status === 'SENT'
          ? null
          : status === 'UNKNOWN'
            ? 'Provider acceptance could not be confirmed.'
            : 'The provider could not accept this message.',
    },
  ],
}));

export function fixtureResponse(
  url,
  { loggedIn = true, mode = 'full', method = 'GET' } = {},
) {
  const path = new URL(url, 'http://localhost').pathname;
  if (path === '/api/admin/session')
    return loggedIn
      ? { data: { authenticated: true, csrfToken: 'synthetic-csrf' } }
      : { error: { message: 'Sign in required' } };
  if (path === '/api/admin/organizations')
    return { data: mode === 'no-organization' ? [] : [organization] };
  if (path === '/api/v1/stats')
    return {
      data: {
        total: 27,
        sent: 19,
        failed: 3,
        unknown: 1,
        pending: 2,
        processing: 2,
      },
    };
  if (path === '/api/v1/templates')
    return {
      data: [
        {
          id: 'template-1',
          name: 'Welcome email',
          subject: 'Welcome',
          message: 'Hello from your workspace.',
          createdAt: organization.createdAt,
        },
      ],
    };
  if (path.endsWith('/api-keys'))
    return {
      data: [
        {
          id: 'key-1',
          name: 'Website integration',
          prefix: 'example',
          createdAt: organization.createdAt,
          revokedAt: null,
        },
      ],
    };
  if (path === '/api/v1/notifications' && method === 'POST')
    return { data: { ...notifications[3], attempts: [] } };
  if (path === '/api/v1/notifications') {
    const query = new URL(url, 'http://localhost').searchParams;
    let data = notifications.filter(
      (item) => !query.get('status') || item.status === query.get('status'),
    );
    if (mode === 'empty') data = [];
    if (mode === 'long')
      data = [
        {
          ...notifications[0],
          subject: 'A'.repeat(255),
          recipient: `${'account'.repeat(35)}@example.com`,
          id: 'notification-1',
        },
      ];
    return {
      data,
      pagination: {
        page: Number(query.get('page') || 1),
        limit: 10,
        total: data.length,
        totalPages: data.length ? 1 : 0,
      },
    };
  }
  return {
    data:
      notifications.find((item) => path.endsWith(item.id)) ?? notifications[0],
  };
}
