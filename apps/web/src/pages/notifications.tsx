import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Link,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  api,
  type CreateNotificationRequest,
  type Envelope,
  type Notification,
  type Page,
  type ReconcileNotificationRequest,
  type Stats,
  type Template,
} from '../api';
import { useWorkspace } from '../context';
import {
  EmptyState,
  ErrorMessage,
  LoadingState,
  NotificationTable,
  StatusBadge,
} from '../components';
import { Icon } from '../icons';
import { useRemote } from '../use-remote';

const statDefinitions: { key: keyof Stats; label: string; note: string }[] = [
  { key: 'failed', label: 'Failed', note: 'Review attempts' },
  { key: 'unknown', label: 'Unknown', note: 'Reconcile manually' },
  { key: 'pending', label: 'Pending', note: 'Queued or retry scheduled' },
  { key: 'processing', label: 'Processing', note: 'Delivery in progress' },
  { key: 'total', label: 'Total notifications', note: 'All time' },
  { key: 'sent', label: 'Sent', note: 'Accepted by provider' },
];

export function Dashboard() {
  const { organization } = useWorkspace();
  const { data, error, loading, reload } = useRemote(
    organization?.id ?? '',
    async () => {
      if (!organization) return null;
      const options = { organizationId: organization.id };
      const [stats, recent] = await Promise.all([
        api<Envelope<Stats>>('/v1/stats', options),
        api<Page<Notification>>('/v1/notifications?limit=5', options),
      ]);
      return { stats: stats.data, recent: recent.data };
    },
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Overview</h1>
          <p className="muted">
            Notification operations for{' '}
            {organization?.name ?? 'your organization'}.
          </p>
        </div>
        <Link className="button" to="/send">
          <Icon name="plus" size={20} />
          Create notification
        </Link>
      </div>
      <ErrorMessage error={error} />
      {loading && !data && <LoadingState>Loading dashboard…</LoadingState>}
      {data && (
        <>
          <dl className="stats-grid" aria-label="Notification summary">
            {statDefinitions.map((stat) => (
              <div className={`stat stat-${stat.key}`} key={stat.key}>
                <dt>{stat.label}</dt>
                <dd>
                  {data.stats[stat.key]}
                  <span className="stat-note">{stat.note}</span>
                </dd>
              </div>
            ))}
          </dl>
          <div className="summary-note">
            <p>
              <strong>
                {data.stats.total
                  ? Math.round((data.stats.sent / data.stats.total) * 100)
                  : 0}
                %
              </strong>{' '}
              accepted by provider
            </p>
            <span>Provider acceptance does not confirm inbox delivery.</span>
          </div>
        </>
      )}
      <section className="card activity-card" aria-labelledby="activity-title">
        <div className="section-heading">
          <div>
            <h2 id="activity-title">Recent activity</h2>
            <p className="muted small">Latest messages, newest first.</p>
          </div>
          <button
            className="secondary compact"
            onClick={reload}
            disabled={loading}
          >
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        </div>
        <div className="refresh-status" role="status">
          {loading && data
            ? 'Refreshing activity…'
            : error && data
              ? 'Showing the last loaded activity.'
              : ''}
        </div>
        {data && <NotificationTable items={data.recent} />}
        {!data && !loading && (
          <p className="loading-state">
            {organization
              ? 'Activity is unavailable. Use Refresh to try again.'
              : 'Choose an organization to view recent activity.'}
          </p>
        )}
        <div className="card-bottom">
          <Link className="text-link" to="/notifications">
            View all notifications
          </Link>
          {data && <span>Latest {data.recent.length} messages</span>}
        </div>
      </section>
      <nav className="quick-actions" aria-label="Workspace shortcuts">
        <Link to="/send">Compose an email</Link>
        <Link to="/templates">Email templates</Link>
        <Link to="/api-keys">Manage API keys</Link>
      </nav>
    </>
  );
}

export function SendNotification() {
  const { organization } = useWorkspace();
  const [recipient, setRecipient] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Notification | null>(null);
  const key = useRef(crypto.randomUUID());
  const contentInvalid = error === 'Subject and message cannot be blank.';
  const {
    data: templates,
    error: templateError,
    loading: templatesLoading,
    reload: reloadTemplates,
  } = useRemote(organization?.id ?? '', async () =>
    organization
      ? (
          await api<Envelope<Template[]>>('/v1/templates', {
            organizationId: organization.id,
          })
        ).data
      : [],
  );
  function changed() {
    key.current = crypto.randomUUID();
    setSent(null);
    setError('');
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organization) return;
    if (!subject.trim() || !message.trim()) {
      setError('Subject and message cannot be blank.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api<Envelope<Notification>>('/v1/notifications', {
        method: 'POST',
        organizationId: organization.id,
        idempotencyKey: key.current,
        body: {
          recipient,
          subject,
          message,
          channel: 'EMAIL',
          ...(templateId ? { templateId } : {}),
        } satisfies CreateNotificationRequest,
      });
      setSent(result.data);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Send notification</h1>
          <p className="muted">Compose a plain text email for one recipient.</p>
        </div>
        <button
          form="notification-form"
          type="submit"
          disabled={!organization || busy || !!sent}
        >
          <Icon name={sent ? 'check' : 'send'} size={20} />
          {busy ? 'Sending…' : sent ? 'Request recorded' : 'Send notification'}
        </button>
      </div>
      <div className="composer-grid">
        <section className="card composer-card">
          <div className="section-heading">
            <h2>Message details</h2>
            <span className="muted small">
              Recipient, subject and message are required.
            </span>
          </div>
          <ErrorMessage error={templateError} />
          {templateError && (
            <button
              type="button"
              className="secondary"
              onClick={reloadTemplates}
              disabled={templatesLoading}
            >
              Reload templates
            </button>
          )}
          <form id="notification-form" onSubmit={submit} aria-busy={busy}>
            <fieldset disabled={!organization || busy}>
              <label htmlFor="notification-recipient">Recipient email</label>
              <div className="input-wrap">
                <Icon name="mail" size={18} />
                <input
                  id="notification-recipient"
                  type="email"
                  required
                  maxLength={320}
                  value={recipient}
                  onChange={(event) => {
                    setRecipient(event.target.value);
                    changed();
                  }}
                  placeholder="person@example.com"
                />
              </div>
              <label htmlFor="notification-template">
                Email template <span className="optional">Optional</span>
              </label>
              <select
                id="notification-template"
                disabled={templatesLoading}
                value={templateId}
                onChange={(event) => {
                  const selected = templates?.find(
                    (item) => item.id === event.target.value,
                  );
                  setTemplateId(event.target.value);
                  if (selected) {
                    setSubject(selected.subject);
                    setMessage(selected.message);
                  }
                  changed();
                }}
              >
                <option value="">
                  {templatesLoading
                    ? 'Loading templates…'
                    : 'Write a custom email'}
                </option>
                {templates?.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <label htmlFor="notification-subject">Subject</label>
              <input
                id="notification-subject"
                aria-describedby={error ? 'send-error' : undefined}
                aria-invalid={
                  contentInvalid && !subject.trim() ? true : undefined
                }
                required
                maxLength={255}
                value={subject}
                onChange={(event) => {
                  setSubject(event.target.value);
                  changed();
                }}
                placeholder="Email subject"
              />
              <div className="field-label-row">
                <label htmlFor="notification-message">Message</label>
                <span>{message.length.toLocaleString()} / 10,000</span>
              </div>
              <textarea
                id="notification-message"
                aria-describedby={error ? 'send-error' : undefined}
                aria-invalid={
                  contentInvalid && !message.trim() ? true : undefined
                }
                required
                maxLength={10000}
                rows={5}
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  changed();
                }}
                placeholder="Email message"
              />
              <ErrorMessage error={error} id="send-error" />
              <div className="form-actions">
                <span>
                  <Icon name="lock" size={14} />
                  Plain text email
                </span>
              </div>
            </fieldset>
          </form>
          {sent && (
            <div
              className={`notice result-notice ${sent.status === 'FAILED' ? 'error' : sent.status === 'UNKNOWN' ? 'unknown' : 'success'}`}
              role="status"
            >
              <Icon
                name={
                  sent.status === 'FAILED' || sent.status === 'UNKNOWN'
                    ? 'alert'
                    : 'checkCircle'
                }
                size={21}
              />
              <div>
                <strong>
                  {sent.status === 'SENT'
                    ? 'Email accepted by provider.'
                    : sent.status === 'FAILED'
                      ? 'Email request failed.'
                      : sent.status === 'UNKNOWN'
                        ? 'Delivery outcome unknown; do not automatically resend.'
                        : 'Notification accepted; delivery is queued.'}
                </strong>
                <p>
                  Notification ID: <code>{sent.id}</code>
                </p>
                {sent.attempts?.at(-1)?.errorMessage && (
                  <p>{sent.attempts.at(-1)!.errorMessage}</p>
                )}
                <Link to={`/notifications/${sent.id}`}>
                  View notification and delivery attempts
                </Link>
              </div>
            </div>
          )}
        </section>
        <aside className="composer-aside">
          <section className="card preview-card" aria-label="Email preview">
            <div className="section-heading">
              <div>
                <h2>Email preview</h2>
                <p className="muted small">Your message as you compose it.</p>
              </div>
              <Icon name="eye" size={19} />
            </div>
            <div className="email-preview">
              <div className="email-preview-header">
                <div>
                  <strong>{organization?.name ?? 'Your organization'}</strong>
                  <p>To: {recipient || 'your recipient'}</p>
                </div>
              </div>
              <h3>{subject || 'Your subject goes here'}</h3>
              <div
                className={`email-preview-body ${message ? '' : 'preview-placeholder'}`}
              >
                {message || 'Your email message will appear here as you type.'}
              </div>
            </div>
          </section>
          <div className="delivery-tip">
            <div>
              <h3>Delivery behavior</h3>
              <p>
                After sending, open the notification to see its status and
                delivery attempt. A SENT status means the provider accepted your
                email.
              </p>
              <p>
                Confirmed transient failures may retry within the attempt limit.
                An unknown outcome requires manual reconciliation; do not
                blindly resend.
              </p>
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

export function History() {
  const { organization } = useWorkspace();
  const [search, setSearch] = useSearchParams();
  const statuses = ['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN'];
  const status = statuses.includes(search.get('status') ?? '')
    ? search.get('status')!
    : '';
  const channel = search.get('channel') === 'EMAIL' ? 'EMAIL' : '';
  const requestedPage = Number(search.get('page') ?? '1');
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;
  const query = new URLSearchParams({
    page: String(page),
    limit: '10',
    ...(status ? { status } : {}),
    ...(channel ? { channel } : {}),
  });
  function update(next: { status?: string; channel?: string; page?: number }) {
    const params = new URLSearchParams(search);
    const values = { status, channel, page: String(page), ...next };
    for (const [key, value] of Object.entries(values)) {
      if (!value || (key === 'page' && String(value) === '1'))
        params.delete(key);
      else params.set(key, String(value));
    }
    setSearch(params);
  }
  function clearFilters() {
    update({ status: '', channel: '', page: 1 });
  }
  const { data, error, loading, reload } = useRemote(
    `${organization?.id}:${query}`,
    async () =>
      organization
        ? api<Page<Notification>>(`/v1/notifications?${query}`, {
            organizationId: organization.id,
          })
        : null,
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Notification history</h1>
          <p className="muted">
            Find a message and inspect its delivery attempts.
          </p>
        </div>
        <Link className="button" to="/send">
          <Icon name="plus" size={20} />
          Create notification
        </Link>
      </div>
      <ErrorMessage error={error} />
      <section className="card history-card" aria-labelledby="history-title">
        <div className="section-heading history-heading">
          <div>
            <h2 id="history-title">
              {status || channel
                ? 'Filtered notifications'
                : 'All notifications'}{' '}
              {data && (
                <span className="count-pill">({data.pagination.total})</span>
              )}
            </h2>
          </div>
          <button
            className="secondary compact"
            onClick={reload}
            disabled={loading}
          >
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        </div>
        <div className="filters">
          <div className="filter-field">
            <label htmlFor="history-status">Status</label>
            <select
              id="history-status"
              value={status}
              onChange={(event) =>
                update({ status: event.target.value, page: 1 })
              }
            >
              <option value="">All statuses</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {value.charAt(0) + value.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label htmlFor="history-channel">Channel</label>
            <select
              id="history-channel"
              value={channel}
              onChange={(event) =>
                update({ channel: event.target.value, page: 1 })
              }
            >
              <option value="">All channels</option>
              <option value="EMAIL">Email</option>
            </select>
          </div>
          {(status || channel) && (
            <button className="text-button" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        <div className="refresh-status" role="status">
          {loading && data
            ? 'Refreshing notifications…'
            : error && data
              ? 'Showing the last loaded notifications.'
              : ''}
        </div>
        {loading && !data && (
          <LoadingState>Loading notifications…</LoadingState>
        )}
        {!loading && !data && (
          <p className="loading-state">
            {organization
              ? 'Notifications are unavailable. Use Refresh to try again.'
              : 'Choose an organization to view its notifications.'}
          </p>
        )}
        {data && (
          <>
            <NotificationTable
              items={data.data}
              filtered={!!(status || channel)}
              onClear={clearFilters}
            />
            <div className="pagination">
              <span>
                {data.pagination.total} notifications{' '}
                <span className="pagination-divider">/</span> Page {page} of{' '}
                {Math.max(1, data.pagination.totalPages)}
              </span>
              <div>
                <button
                  className="secondary compact"
                  disabled={loading || page === 1}
                  onClick={() => update({ page: page - 1 })}
                >
                  <Icon className="icon-back" name="chevron" size={16} />
                  Previous
                </button>
                <button
                  className="secondary compact"
                  disabled={loading || page >= data.pagination.totalPages}
                  onClick={() => update({ page: page + 1 })}
                >
                  Next
                  <Icon name="chevron" size={16} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </>
  );
}

export function NotificationDetails() {
  const { organization } = useWorkspace();
  const { id } = useParams();
  const location = useLocation();
  const candidate: unknown = location.state?.from;
  const from =
    typeof candidate === 'string' && /^\/notifications(?:\?|$)/.test(candidate)
      ? candidate
      : '/notifications';
  const { data, error, loading, revision, reload } = useRemote(
    `${organization?.id}:${id}`,
    async () =>
      organization
        ? (
            await api<Envelope<Notification>>(`/v1/notifications/${id}`, {
              organizationId: organization.id,
            })
          ).data
        : null,
  );
  useEffect(() => {
    if (
      loading ||
      (data?.status !== 'PENDING' && data?.status !== 'PROCESSING')
    )
      return;
    const timer = setTimeout(reload, 2_000);
    return () => clearTimeout(timer);
  }, [data?.status, data?.updatedAt, loading, revision, reload]);
  const latest = data?.attempts?.toSorted(
    (a, b) => b.attemptNumber - a.attemptNumber,
  )[0];
  const [reconcileOutcome, setReconcileOutcome] = useState<'SENT' | 'FAILED'>(
    'SENT',
  );
  const [providerMessageId, setProviderMessageId] = useState('');
  const [reconcileNote, setReconcileNote] = useState('');
  const [reconcileError, setReconcileError] = useState('');
  const [reconciling, setReconciling] = useState(false);

  async function reconcile(event: FormEvent) {
    event.preventDefault();
    if (!organization || !data) return;
    setReconcileError('');
    setReconciling(true);
    try {
      const body: ReconcileNotificationRequest = {
        outcome: reconcileOutcome,
        ...(reconcileOutcome === 'SENT' && providerMessageId.trim()
          ? { providerMessageId: providerMessageId.trim() }
          : {}),
        ...(reconcileNote.trim() ? { note: reconcileNote.trim() } : {}),
      };
      await api<Envelope<Notification>>(
        `/v1/notifications/${data.id}/reconcile`,
        {
          method: 'POST',
          organizationId: organization.id,
          body,
        },
      );
      setProviderMessageId('');
      setReconcileNote('');
      reload();
    } catch (err) {
      setReconcileError((err as Error).message);
    } finally {
      setReconciling(false);
    }
  }
  return (
    <>
      <Link className="back-link" to={from}>
        <Icon className="icon-back" name="arrow" size={16} />
        Notification history
      </Link>
      <div className="page-heading">
        <div>
          <h1>Notification details</h1>
          <p className="muted">Current outcome and full delivery record.</p>
        </div>
        <button className="secondary" onClick={reload} disabled={loading}>
          <Icon name="refresh" size={16} />
          Refresh status
        </button>
      </div>
      <ErrorMessage error={error} />
      <div className="refresh-status" role="status">
        {loading && data
          ? 'Refreshing delivery status…'
          : error && data
            ? 'Showing the last loaded delivery record.'
            : ''}
      </div>
      {loading && !data && <LoadingState>Loading notification…</LoadingState>}
      {!loading && !data && (
        <p className="loading-state">
          {organization
            ? 'Notification unavailable. Use Refresh status to try again.'
            : 'Choose an organization to inspect this notification.'}
        </p>
      )}
      {data && (
        <>
          <section
            className="card outcome-card"
            aria-labelledby="outcome-title"
          >
            <div className="outcome-line">
              <div>
                <h2 id="outcome-title">Delivery outcome</h2>
                <StatusBadge status={data.status} />
              </div>
              <p>
                Attempts used{' '}
                <strong>
                  {data.attemptCount} / {data.maxAttempts}
                </strong>
              </p>
            </div>
            {data.status === 'UNKNOWN' ? (
              <>
                <div role="alert" className="notice unknown">
                  Provider acceptance could not be determined. Reconcile this
                  delivery manually; resending may send another email.
                </div>
                <form
                  className="reconcile-form"
                  onSubmit={reconcile}
                  aria-label="Reconcile unknown outcome"
                >
                  <label htmlFor="reconcile-outcome">Verified outcome</label>
                  <select
                    id="reconcile-outcome"
                    value={reconcileOutcome}
                    onChange={(event) =>
                      setReconcileOutcome(
                        event.target.value as 'SENT' | 'FAILED',
                      )
                    }
                  >
                    <option value="SENT">Sent (accepted by provider)</option>
                    <option value="FAILED">Failed (not accepted)</option>
                  </select>
                  {reconcileOutcome === 'SENT' && (
                    <>
                      <label htmlFor="reconcile-provider-id">
                        Provider message ID (optional)
                      </label>
                      <input
                        id="reconcile-provider-id"
                        value={providerMessageId}
                        onChange={(event) =>
                          setProviderMessageId(event.target.value)
                        }
                        placeholder="e.g. re_123abc"
                        maxLength={255}
                      />
                    </>
                  )}
                  <label htmlFor="reconcile-note">
                    Reconciliation note (optional)
                  </label>
                  <input
                    id="reconcile-note"
                    value={reconcileNote}
                    onChange={(event) => setReconcileNote(event.target.value)}
                    placeholder="Verified in provider dashboard"
                    maxLength={500}
                  />
                  <ErrorMessage error={reconcileError} />
                  <button type="submit" disabled={reconciling}>
                    {reconciling ? 'Recording…' : 'Record outcome'}
                  </button>
                </form>
              </>
            ) : data.status === 'SENT' ? (
              <p className="small">
                Accepted by provider. Inbox delivery is not confirmed.
              </p>
            ) : data.status === 'PROCESSING' ? (
              <p className="small">A delivery attempt is in progress.</p>
            ) : data.status === 'PENDING' && !data.nextRetryAt ? (
              <p className="small">
                Queued for delivery. Status updates automatically.
              </p>
            ) : data.status === 'FAILED' && !data.exhaustedAt ? (
              <p className="small">
                Delivery failed. Review the provider response below.
              </p>
            ) : null}
            {(latest?.errorCode || latest?.errorMessage) && (
              <div
                className={`outcome-diagnosis ${data.status === 'UNKNOWN' ? 'diagnosis-unknown' : ''}`}
              >
                <strong>{latest.errorCode ?? 'Provider error'}</strong>
                {latest.errorMessage && <p>{latest.errorMessage}</p>}
              </div>
            )}
            {data.nextRetryAt && (
              <div role="status" className="notice">
                Attempt {data.attemptCount} of {data.maxAttempts} failed
                temporarily. Next retry:{' '}
                {new Date(data.nextRetryAt).toLocaleString()}.
              </div>
            )}
            {data.exhaustedAt && (
              <div role="alert" className="notice error">
                Retry limit reached after {data.attemptCount} attempts. No more
                automatic delivery attempts will be made.
              </div>
            )}
          </section>
          <section className="card" aria-labelledby="attempts-title">
            <div className="section-heading">
              <h2 id="attempts-title">Delivery attempts</h2>
              <span className="muted small">
                Provider responses and timestamps
              </span>
            </div>
            {!data.attempts?.length && (
              <EmptyState title="No delivery attempts yet" icon="clock">
                <p>
                  Queued notifications appear here when a worker starts
                  delivery. Legacy notifications are not automatically sent.
                </p>
              </EmptyState>
            )}
            <div className="attempt-timeline">
              {data.attempts?.map((attempt) => (
                <article
                  className={`attempt attempt-${attempt.status.toLowerCase()}`}
                  key={attempt.id}
                >
                  <div className="section-heading">
                    <h3>
                      Attempt {attempt.attemptNumber}: {attempt.provider}
                    </h3>
                    <StatusBadge status={attempt.status} />
                  </div>
                  <div className="attempt-times">
                    <span>
                      Started {new Date(attempt.startedAt).toLocaleString()}
                    </span>
                    <span>
                      Finished{' '}
                      {attempt.finishedAt
                        ? new Date(attempt.finishedAt).toLocaleString()
                        : '—'}
                    </span>
                  </div>
                  {attempt.providerMessageId && (
                    <p className="provider-id">
                      Provider ID <code>{attempt.providerMessageId}</code>
                    </p>
                  )}
                  {(attempt.errorCode || attempt.errorMessage) && (
                    <div
                      className={`notice ${attempt.status === 'UNKNOWN' ? 'unknown' : 'error'}`}
                    >
                      <div>
                        {attempt.errorCode && (
                          <strong>{attempt.errorCode}</strong>
                        )}
                        <p>{attempt.errorMessage}</p>
                      </div>
                    </div>
                  )}
                  {attempt.providerResponse && (
                    <details className="provider-response">
                      <summary>Provider response</summary>
                      <pre className="message">
                        {JSON.stringify(attempt.providerResponse, null, 2)}
                      </pre>
                    </details>
                  )}
                </article>
              ))}
            </div>
          </section>
          <div className="details-grid">
            <section
              className="card message-detail-card"
              aria-label="Message content"
            >
              <h2>{data.subject}</h2>
              <div className="message-recipient">
                <span>To</span>
                <strong>{data.recipient}</strong>
              </div>
              <pre className="message detail-message">{data.message}</pre>
            </section>
            <section className="card metadata-card">
              <h2>Message information</h2>
              <dl>
                <dt>Notification ID</dt>
                <dd>
                  <code>{data.id}</code>
                </dd>
                <dt>Channel</dt>
                <dd>{data.channel === 'EMAIL' ? 'Email' : data.channel}</dd>
                <dt>Created</dt>
                <dd>{new Date(data.createdAt).toLocaleString()}</dd>
                <dt>Last updated</dt>
                <dd>{new Date(data.updatedAt).toLocaleString()}</dd>
              </dl>
            </section>
          </div>
        </>
      )}
    </>
  );
}
