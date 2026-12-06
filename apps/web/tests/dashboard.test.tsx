import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { api, setCsrfToken } from '../src/api';

const org = {
  id: 'org-1',
  name: 'Acme',
  createdAt: '2026-10-18T00:00:00Z',
  updatedAt: '2026-10-18T00:00:00Z',
};
const notification = {
  id: 'notification-1',
  organizationId: org.id,
  recipient: 'person@example.com',
  subject: 'Welcome',
  message: 'Hello',
  channel: 'EMAIL',
  status: 'SENT',
  createdAt: org.createdAt,
  updatedAt: org.updatedAt,
  attempts: [],
  attemptCount: 1,
  maxAttempts: 3,
  nextRetryAt: null,
  exhaustedAt: null,
};
let loggedIn: boolean;
let serverError: boolean;
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.unstubAllEnvs();
  loggedIn = true;
  serverError = false;
  setCsrfToken('');
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockReset().mockImplementation(async (url, options) => {
    const path = String(url);
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (path === '/api/admin/login')
      return json({ data: { authenticated: true, csrfToken: 'csrf-test' } });
    if (path === '/api/admin/session')
      return loggedIn
        ? json({ data: { authenticated: true, csrfToken: 'csrf-test' } })
        : json({ error: { message: 'Sign in required' } }, 401);
    if (path === '/api/admin/organizations') return json({ data: [org] });
    if (path === '/api/v1/stats')
      return json({
        data: {
          total: 27,
          sent: 20,
          failed: 3,
          pending: 2,
          processing: 2,
          unknown: 0,
        },
      });
    if (path === '/api/v1/templates') return json({ data: [] });
    if (path === '/api/v1/notifications' && options?.method === 'POST')
      return serverError
        ? json({ error: { message: 'Database unavailable' } }, 503)
        : json({ data: { ...notification, status: 'PENDING' } }, 202);
    if (path.startsWith('/api/v1/notifications?'))
      return json({
        data: [notification],
        pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
      });
    if (path === '/api/v1/notifications/notification-1')
      return json({ data: notification });
    return json({ error: { message: 'Not found' } }, 404);
  });
});

it('uses a configured public origin while preserving same-origin cookie credentials', async () => {
  vi.stubEnv('VITE_API_BASE_URL', window.location.origin);
  try {
    fetcher.mockResolvedValueOnce(
      Response.json({ data: { authenticated: true } }),
    );
    await api('/admin/session');
    expect(fetcher).toHaveBeenCalledWith(
      `${window.location.origin}/api/admin/session`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it('never sends a session or CSRF token to a configured different API origin', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://other.example.invalid');
  try {
    setCsrfToken('synthetic-csrf');
    await expect(api('/admin/logout', { method: 'POST' })).rejects.toThrow(
      'Cannot reach the API',
    );
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});
const mount = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('dashboard connected through the centralized API client', () => {
  it('opens the public landing page and leads into administrator sign-in', async () => {
    loggedIn = false;
    mount();
    expect(
      await screen.findByRole('heading', {
        name: /Every notification.*Every delivery attempt/,
      }),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Open the console' }));
    expect(await screen.findByLabelText('Admin password')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Overview' }),
    ).not.toBeInTheDocument();
  });
  it('collapses navigation while keeping every destination accessible', async () => {
    mount();
    await screen.findByText('27');
    const user = userEvent.setup();
    const collapse = screen.getByRole('button', {
      name: 'Collapse navigation',
    });
    await user.click(collapse);
    expect(
      screen.getByRole('button', { name: 'Expand navigation' }),
    ).toHaveAttribute('aria-expanded', 'false');
    const navigation = screen.getByRole('navigation', {
      name: 'Main navigation',
    });
    await user.click(within(navigation).getByRole('link', { name: 'History' }));
    expect(
      await screen.findByRole('heading', { name: 'Notification history' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expand navigation' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Expand navigation' }));
    expect(
      screen.getByRole('button', { name: 'Collapse navigation' }),
    ).toHaveAttribute('aria-expanded', 'true');
  });
  it('protects pages until sign-in and sends the password only to the login endpoint', async () => {
    loggedIn = false;
    mount('/api-keys');
    expect(
      await screen.findByRole('heading', { name: 'Welcome to NotifyFlow' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'API keys' }),
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Admin password'), 'test-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByRole('heading', { name: 'API keys' }),
    ).toBeInTheDocument();
    expect(
      fetcher.mock.calls.find(([url]) => url === '/api/admin/login')?.[1]?.body,
    ).toBe(JSON.stringify({ password: 'test-password' }));
    expect(localStorage.length).toBe(0);
  });
  it('renders actual API statistics and recent notifications', async () => {
    mount();
    expect(await screen.findByText('27')).toBeInTheDocument();
    expect(screen.getByText('20')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Welcome' })).toHaveAttribute(
      'href',
      '/notifications/notification-1',
    );
  });
  it('submits a notification with CSRF, tenant scope and an idempotency key', async () => {
    mount('/send');
    const user = userEvent.setup();
    await screen.findByLabelText('Recipient email');
    await user.type(
      screen.getByLabelText('Recipient email'),
      'person@example.com',
    );
    await user.type(screen.getByLabelText('Subject'), 'Welcome');
    await user.type(screen.getByLabelText('Message'), 'Hello');
    expect(
      screen.getByRole('heading', { name: 'Welcome' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Email preview' })).getByText(
        'Hello',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    expect(
      await screen.findByText('Notification accepted; delivery is queued.'),
    ).toBeInTheDocument();
    const call = fetcher.mock.calls.find(
      ([url, options]) =>
        url === '/api/v1/notifications' && options?.method === 'POST',
    );
    expect(call?.[1]?.headers).toMatchObject({
      'X-CSRF-Token': 'csrf-test',
      'X-Organization-Id': org.id,
      'Idempotency-Key': expect.any(String),
    });
    expect(JSON.parse(call?.[1]?.body as string)).toEqual({
      recipient: 'person@example.com',
      subject: 'Welcome',
      message: 'Hello',
      channel: 'EMAIL',
    });
  });
  it('renders history and sends selected status and channel filters', async () => {
    mount('/notifications');
    const user = userEvent.setup();
    expect(await screen.findByText('person@example.com')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Status'), 'SENT');
    await user.selectOptions(screen.getByLabelText('Channel'), 'EMAIL');
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(([url]) =>
          String(url).includes('status=SENT&channel=EMAIL'),
        ),
      ).toBe(true),
    );
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });
  it('reuses the idempotency key after a failed request and changes it only when content changes', async () => {
    mount('/send');
    const user = userEvent.setup();
    await screen.findByLabelText('Recipient email');
    await user.type(
      screen.getByLabelText('Recipient email'),
      'person@example.com',
    );
    await user.type(screen.getByLabelText('Subject'), 'Welcome');
    await user.type(screen.getByLabelText('Message'), 'Hello');
    serverError = true;
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    await screen.findByRole('alert');
    serverError = false;
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    await screen.findByText('Notification accepted; delivery is queued.');
    await user.type(screen.getByLabelText('Subject'), ' again');
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    await screen.findByText('Notification accepted; delivery is queued.');
    const keys = fetcher.mock.calls
      .filter(
        ([url, options]) =>
          url === '/api/v1/notifications' && options?.method === 'POST',
      )
      .map(
        ([, options]) =>
          (options?.headers as Record<string, string>)['Idempotency-Key'],
      );
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });
  it('keeps polling an unchanged queued status and stops after delivery', async () => {
    const fallback = fetcher.getMockImplementation()!;
    let reads = 0;
    fetcher.mockImplementation(async (url, options) => {
      if (String(url) !== '/api/v1/notifications/notification-1')
        return fallback(url, options);
      reads++;
      return new Response(
        JSON.stringify({
          data: {
            ...notification,
            status: reads < 3 ? 'PENDING' : 'SENT',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    mount('/notifications/notification-1');
    expect(await screen.findByText('Pending')).toBeInTheDocument();
    expect(
      await screen.findByText('Sent', {}, { timeout: 6_000 }),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    expect(reads).toBe(3);
  }, 10_000);
  it('rejects blank content locally and displays backend errors', async () => {
    mount('/send');
    const user = userEvent.setup();
    await screen.findByLabelText('Recipient email');
    await user.type(
      screen.getByLabelText('Recipient email'),
      'person@example.com',
    );
    await user.type(screen.getByLabelText('Subject'), ' ');
    await user.type(screen.getByLabelText('Message'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'cannot be blank',
    );
    await user.clear(screen.getByLabelText('Subject'));
    await user.type(screen.getByLabelText('Subject'), 'Welcome');
    serverError = true;
    await user.click(screen.getByRole('button', { name: 'Send notification' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Database unavailable',
    );
  });
  it('shows attempts used and the next scheduled retry time', async () => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, options) =>
      String(url) === '/api/v1/notifications/notification-1'
        ? Response.json({
            data: {
              ...notification,
              status: 'PENDING',
              nextRetryAt: '2099-01-01T00:00:00Z',
            },
          })
        : fallback(url, options),
    );
    mount('/notifications/notification-1');
    expect(await screen.findByText(/failed temporarily/)).toHaveTextContent(
      'Attempt 1 of 3',
    );
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByText(/Next retry:/)).toBeInTheDocument();
  });
  it('shows terminal retry exhaustion without offering an unsafe automatic resend', async () => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, options) =>
      String(url) === '/api/v1/notifications/notification-1'
        ? Response.json({
            data: {
              ...notification,
              status: 'FAILED',
              attemptCount: 3,
              exhaustedAt: notification.updatedAt,
            },
          })
        : fallback(url, options),
    );
    mount('/notifications/notification-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Retry limit reached after 3 attempts',
    );
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
  });
  it('returns to sign-in when an authenticated request expires', async () => {
    mount();
    await screen.findByText('27');
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Session expired' } }), {
        status: 401,
      }),
    );
    await expect(api('/v1/stats', { organizationId: org.id })).rejects.toThrow(
      'Session expired',
    );
    expect(
      await screen.findByRole('heading', { name: 'Welcome to NotifyFlow' }),
    ).toBeInTheDocument();
  });
  it('returns from details to the same history filters and page', async () => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, options) =>
      String(url).startsWith('/api/v1/notifications?')
        ? Response.json({
            data: [notification],
            pagination: { page: 2, limit: 10, total: 21, totalPages: 3 },
          })
        : fallback(url, options),
    );
    mount('/notifications?page=2&status=FAILED&channel=EMAIL');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Welcome' }));
    await screen.findByRole('heading', { name: 'Delivery outcome' });
    await user.click(
      screen.getByRole('link', { name: 'Notification history' }),
    );
    expect(await screen.findByLabelText('Status')).toHaveValue('FAILED');
    expect(screen.getByLabelText('Channel')).toHaveValue('EMAIL');
    expect(await screen.findByText(/Page 2 of 3/)).toBeInTheDocument();
    expect(
      fetcher.mock.calls.some(([url]) =>
        String(url).includes('page=2&limit=10&status=FAILED&channel=EMAIL'),
      ),
    ).toBe(true);
  });
  it('retains visible history during a refresh failure and recovers with Refresh', async () => {
    mount('/notifications');
    const user = userEvent.setup();
    await screen.findByText('person@example.com');
    let fail!: (value: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          fail = resolve;
        }),
    );
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.getByText('person@example.com')).toBeInTheDocument();
    expect(screen.getByText('Refreshing notifications…')).toBeInTheDocument();
    fail(
      Response.json(
        { error: { message: 'Temporarily unavailable' } },
        { status: 503 },
      ),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Temporarily unavailable',
    );
    expect(screen.getByText('person@example.com')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
  });
  it('puts UNKNOWN reconciliation and provider diagnosis ahead of message content', async () => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, options) =>
      String(url) === '/api/v1/notifications/notification-1'
        ? Response.json({
            data: {
              ...notification,
              status: 'UNKNOWN',
              attempts: [
                {
                  id: 'attempt-1',
                  attemptNumber: 1,
                  provider: 'smtp',
                  status: 'UNKNOWN',
                  startedAt: notification.createdAt,
                  finishedAt: notification.updatedAt,
                  providerMessageId: 'provider-1',
                  providerResponse: { diagnostic: 'timeout' },
                  errorCode: 'PROVIDER_TIMEOUT',
                  errorMessage: 'Provider response was ambiguous.',
                },
              ],
            },
          })
        : fallback(url, options),
    );
    mount('/notifications/notification-1');
    const outcome = await screen.findByRole('region', {
      name: 'Delivery outcome',
    });
    expect(within(outcome).getByRole('alert')).toHaveTextContent(
      'resending may send another email',
    );
    expect(within(outcome).getByText('PROVIDER_TIMEOUT')).toBeInTheDocument();
    const message = screen.getByRole('region', { name: 'Message content' });
    expect(
      outcome.compareDocumentPosition(message) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/"diagnostic": "timeout"/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /resend/i }),
    ).not.toBeInTheDocument();
  });
  it('offers filter recovery when a filtered history is empty', async () => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, options) =>
      String(url).startsWith('/api/v1/notifications?')
        ? Response.json({
            data: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
          })
        : fallback(url, options),
    );
    mount('/notifications?status=FAILED');
    expect(
      await screen.findByRole('heading', { name: 'No matching notifications' }),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(
      screen.getAllByRole('button', { name: 'Clear filters' }).at(-1)!,
    );
    expect(screen.getByLabelText('Status')).toHaveValue('');
  });

  it('reconciles an UNKNOWN notification from the details page with CSRF and tenant scope', async () => {
    const fallback = fetcher.getMockImplementation()!;
    let currentStatus: 'UNKNOWN' | 'SENT' = 'UNKNOWN';
    fetcher.mockImplementation(async (url, options) => {
      if (url === '/api/v1/notifications/n-unknown') {
        return Response.json({
          data: {
            id: 'n-unknown',
            organizationId: 'org-1',
            recipient: 'u@example.com',
            subject: 'Uncertain delivery',
            message: 'Body',
            channel: 'EMAIL',
            status: currentStatus,
            attemptCount: 1,
            maxAttempts: 3,
            nextRetryAt: null,
            exhaustedAt: null,
            createdAt: '2026-10-18T12:00:00Z',
            updatedAt: '2026-10-18T12:00:05Z',
            attempts: [
              {
                id: 'a-1',
                attemptNumber: 1,
                status: 'UNKNOWN',
                provider: 'resend',
                providerMessageId: null,
                providerResponse: null,
                errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
                errorMessage: 'Timeout',
                startedAt: '2026-10-18T12:00:00Z',
                finishedAt: '2026-10-18T12:00:05Z',
                providerStartedAt: '2026-10-18T12:00:01Z',
              },
            ],
          },
        });
      }
      if (url === '/api/v1/notifications/n-unknown/reconcile') {
        currentStatus = 'SENT';
        return Response.json({ data: { id: 'n-unknown', status: 'SENT' } });
      }
      return fallback(url, options);
    });

    mount('/notifications/n-unknown');
    const form = await screen.findByRole('form', {
      name: 'Reconcile unknown outcome',
    });
    const user = userEvent.setup();
    await user.type(
      within(form).getByLabelText('Provider message ID (optional)'),
      're_verified_456',
    );
    await user.type(
      within(form).getByLabelText('Reconciliation note (optional)'),
      'Confirmed in Resend',
    );
    await user.click(
      within(form).getByRole('button', { name: 'Record outcome' }),
    );

    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        '/api/v1/notifications/n-unknown/reconcile',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'X-CSRF-Token': 'csrf-test',
            'X-Organization-Id': 'org-1',
          }),
          body: JSON.stringify({
            outcome: 'SENT',
            providerMessageId: 're_verified_456',
            note: 'Confirmed in Resend',
          }),
        }),
      ),
    );
    expect(
      await screen.findByText(
        'Accepted by provider. Inbox delivery is not confirmed.',
      ),
    ).toBeInTheDocument();
  });
});
