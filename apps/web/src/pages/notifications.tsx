import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  api,
  type CreateNotificationRequest,
  type Envelope,
  type Notification,
  type Page,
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
import { Icon, type IconName } from '../icons';
import { useRemote } from '../use-remote';

const statDefinitions: {
  key: keyof Stats;
  label: string;
  icon: IconName;
  tone: string;
  note: string;
}[] = [
  {
    key: 'total',
    label: 'Total notifications',
    icon: 'bell',
    tone: 'indigo',
    note: 'Across your organization',
  },
  {
    key: 'sent',
    label: 'Sent',
    icon: 'checkCircle',
    tone: 'green',
    note: 'Accepted by provider',
  },
  {
    key: 'failed',
    label: 'Failed',
    icon: 'alert',
    tone: 'red',
    note: 'Review delivery attempts',
  },
  {
    key: 'unknown',
    label: 'Unknown',
    icon: 'alert',
    tone: 'amber',
    note: 'Manual reconciliation required',
  },
  {
    key: 'pending',
    label: 'Pending',
    icon: 'clock',
    tone: 'amber',
    note: 'Awaiting processing',
  },
  {
    key: 'processing',
    label: 'Processing',
    icon: 'activity',
    tone: 'violet',
    note: 'Delivery in progress',
  },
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
          <p className="eyebrow">
            <span />
            YOUR NOTIFICATION WORKSPACE
          </p>
          <h1>Overview</h1>
          <p className="muted">
            Every message, a little more clarity. Here’s what’s happening in{' '}
            {organization?.name ?? 'your workspace'}.
          </p>
        </div>
        <Link className="button" to="/send">
          <Icon name="plus" size={18} />
          Create notification
        </Link>
      </div>
      <ErrorMessage error={error} />
      {loading && <LoadingState>Loading dashboard…</LoadingState>}
      {data && (
        <>
          <div className="stats-grid">
            {statDefinitions.map((stat) => (
              <section className={`stat tone-${stat.tone}`} key={stat.key}>
                <div className="stat-top">
                  <span className="stat-icon">
                    <Icon name={stat.icon} size={20} />
                  </span>
                  <span className="stat-marker" />
                </div>
                <p>{stat.label}</p>
                <strong>{data.stats[stat.key]}</strong>
                <span className="stat-note">{stat.note}</span>
              </section>
            ))}
          </div>
          <div className="overview-grid">
            <section className="card activity-card">
              <div className="section-heading">
                <div>
                  <h2>Recent activity</h2>
                  <p className="muted small">
                    The latest messages and where they stand.
                  </p>
                </div>
                <button className="secondary compact" onClick={reload}>
                  <Icon name="refresh" size={16} />
                  Refresh
                </button>
              </div>
              <NotificationTable items={data.recent} />
              <div className="card-bottom">
                <Link className="text-link" to="/notifications">
                  View all notifications <Icon name="arrow" size={16} />
                </Link>
                <span>Latest {data.recent.length} messages</span>
              </div>
            </section>
            <section className="card distribution-card">
              <div className="section-heading">
                <div>
                  <h2>Delivery snapshot</h2>
                  <p className="muted small">All-time status distribution</p>
                </div>
                <Icon className="muted-icon" name="activity" size={19} />
              </div>
              <div className="acceptance-rate">
                <strong>
                  {data.stats.total
                    ? Math.round((data.stats.sent / data.stats.total) * 100)
                    : 0}
                  <span>%</span>
                </strong>
                <span>accepted by provider</span>
              </div>
              <div
                className="distribution-bar"
                role="img"
                aria-label={`Notification distribution: ${data.stats.sent} sent, ${data.stats.failed} failed, ${data.stats.unknown} unknown, ${data.stats.pending} pending, ${data.stats.processing} processing`}
              >
                {statDefinitions.slice(1).map((stat) => (
                  <span
                    key={stat.key}
                    className={`segment-${stat.tone}`}
                    style={{
                      width: `${data.stats.total ? (data.stats[stat.key] / data.stats.total) * 100 : 0}%`,
                    }}
                  />
                ))}
              </div>
              <div className="distribution-legend">
                {statDefinitions.slice(1).map((stat) => (
                  <div key={stat.key}>
                    <span>
                      <i className={`legend-dot segment-${stat.tone}`} />
                      {stat.label}
                    </span>
                    <span>{data.stats[stat.key]} notifications</span>
                  </div>
                ))}
              </div>
              <p className="snapshot-note">
                <Icon name="info" size={15} />
                Provider acceptance does not confirm inbox delivery.
              </p>
            </section>
          </div>
          <section className="quick-actions" aria-label="Workspace shortcuts">
            <Link to="/send">
              <span className="quick-icon tone-indigo">
                <Icon name="send" size={20} />
              </span>
              <span>
                <strong>A message worth sending</strong>
                <small>Compose your next transactional email.</small>
              </span>
              <Icon name="arrowUpRight" size={18} />
            </Link>
            <Link to="/templates">
              <span className="quick-icon tone-violet">
                <Icon name="template" size={20} />
              </span>
              <span>
                <strong>Start with a template</strong>
                <small>Keep your communication consistent.</small>
              </span>
              <Icon name="arrowUpRight" size={18} />
            </Link>
            <Link to="/api-keys">
              <span className="quick-icon tone-green">
                <Icon name="key" size={20} />
              </span>
              <span>
                <strong>Connect your application</strong>
                <small>Manage your organization’s API keys.</small>
              </span>
              <Icon name="arrowUpRight" size={18} />
            </Link>
          </section>
        </>
      )}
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
  const {
    data: templates,
    error: templateError,
    loading: templatesLoading,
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
          <p className="eyebrow">COMPOSE & DELIVER</p>
          <h1>Send notification</h1>
          <p className="muted">
            Make the next message count. Compose an email for your recipient.
          </p>
        </div>
        <span className="channel-label channel-header">
          <Icon name="mail" size={16} />
          Email notification
        </span>
      </div>
      <div className="composer-grid">
        <section className="card composer-card">
          <div className="section-heading">
            <div>
              <h2>Message details</h2>
              <p className="muted small">
                Choose a template or make it your own.
              </p>
            </div>
            <span className="section-icon">
              <Icon name="send" size={20} />
            </span>
          </div>
          <ErrorMessage error={templateError} />
          <form onSubmit={submit}>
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
                required
                maxLength={255}
                value={subject}
                onChange={(event) => {
                  setSubject(event.target.value);
                  changed();
                }}
                placeholder="Give your message a clear subject"
              />
              <div className="field-label-row">
                <label htmlFor="notification-message">Message</label>
                <span>{message.length.toLocaleString()} / 10,000</span>
              </div>
              <textarea
                id="notification-message"
                required
                maxLength={10000}
                rows={9}
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  changed();
                }}
                placeholder="Write something your recipient will appreciate…"
              />
              <ErrorMessage error={error} />
              <div className="form-actions">
                <span>
                  <Icon name="lock" size={14} />
                  Plain text email
                </span>
                <button disabled={busy || !!sent}>
                  <Icon name={sent ? 'check' : 'send'} size={17} />
                  {busy
                    ? 'Sending…'
                    : sent
                      ? 'Request recorded'
                      : 'Send notification'}
                </button>
              </div>
            </fieldset>
          </form>
          {sent && (
            <div
              className={`notice result-notice ${sent.status === 'FAILED' ? 'error' : 'success'}`}
              role="status"
            >
              <Icon
                name={sent.status === 'FAILED' ? 'alert' : 'checkCircle'}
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
                  View notification and delivery attempts →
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
                <span className="email-avatar">
                  <Icon name="mail" size={22} />
                </span>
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
            <span className="tip-icon">
              <Icon name="info" size={20} />
            </span>
            <div>
              <h3>A little delivery clarity</h3>
              <p>
                After sending, open the notification to see its status and
                delivery attempt. A SENT status means the provider accepted your
                email.
              </p>
              <p>
                Failed requests are recorded. There are no automatic retries.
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
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({
    page: String(page),
    limit: '10',
    ...(status ? { status } : {}),
    ...(channel ? { channel } : {}),
  });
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
          <p className="eyebrow">MESSAGE EXPLORER</p>
          <h1>Notification history</h1>
          <p className="muted">
            Every notification has a story. Find the details here.
          </p>
        </div>
        <Link className="button" to="/send">
          <Icon name="plus" size={18} />
          Create notification
        </Link>
      </div>
      <ErrorMessage error={error} />
      <section className="card history-card">
        <div className="section-heading history-heading">
          <div>
            <h2>
              All notifications{' '}
              {data && (
                <span className="count-pill">{data.pagination.total}</span>
              )}
            </h2>
            <p className="muted small">
              Your organization’s notification records, newest first.
            </p>
          </div>
          <button className="secondary compact" onClick={reload}>
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        </div>
        <div className="filters">
          <span className="filter-caption">
            <Icon name="overview" size={16} />
            Filter by
          </span>
          <div className="filter-field">
            <label htmlFor="history-status">Status</label>
            <select
              id="history-status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN'].map(
                (value) => (
                  <option key={value}>{value}</option>
                ),
              )}
            </select>
          </div>
          <div className="filter-field">
            <label htmlFor="history-channel">Channel</label>
            <select
              id="history-channel"
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All channels</option>
              <option>EMAIL</option>
            </select>
          </div>
          {(status || channel) && (
            <button
              className="text-button"
              onClick={() => {
                setStatus('');
                setChannel('');
                setPage(1);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        {loading && <LoadingState>Loading notifications…</LoadingState>}
        {data && (
          <>
            <NotificationTable items={data.data} />
            <div className="pagination">
              <span>
                {data.pagination.total} notifications{' '}
                <span className="pagination-divider">/</span> Page {page} of{' '}
                {Math.max(1, data.pagination.totalPages)}
              </span>
              <div>
                <button
                  className="secondary compact"
                  disabled={page === 1}
                  onClick={() => setPage((value) => value - 1)}
                >
                  <Icon className="icon-back" name="chevron" size={15} />
                  Previous
                </button>
                <button
                  className="secondary compact"
                  disabled={page >= data.pagination.totalPages}
                  onClick={() => setPage((value) => value + 1)}
                >
                  Next
                  <Icon name="chevron" size={15} />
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
  const { data, error, loading, reload } = useRemote(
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
    if (data?.status !== 'PENDING' && data?.status !== 'PROCESSING') return;
    const timer = setTimeout(reload, 2_000);
    return () => clearTimeout(timer);
  }, [data?.status, data?.updatedAt, reload]);
  return (
    <>
      <Link className="back-link" to="/notifications">
        <Icon className="icon-back" name="arrow" size={16} />
        Notification history
      </Link>
      <div className="page-heading">
        <div>
          <p className="eyebrow">FOLLOW THE MESSAGE</p>
          <h1>Notification details</h1>
          <p className="muted">
            A complete view of this notification and its delivery attempt.
          </p>
        </div>
        <button className="secondary" onClick={reload}>
          <Icon name="refresh" size={17} />
          Refresh status
        </button>
      </div>
      <ErrorMessage error={error} />
      {data?.status === 'UNKNOWN' && (
        <div role="alert" className="notice error">
          Provider acceptance could not be determined. Reconcile this delivery
          manually; resending may send another email.
        </div>
      )}
      {data?.nextRetryAt && (
        <div role="status" className="notice">
          Attempt {data.attemptCount} of {data.maxAttempts} failed temporarily.
          Next retry: {new Date(data.nextRetryAt).toLocaleString()}.
        </div>
      )}
      {data?.exhaustedAt && (
        <div role="alert" className="notice error">
          Retry limit reached after {data.attemptCount} attempts. No more
          automatic delivery attempts will be made.
        </div>
      )}
      {loading && <LoadingState>Loading notification…</LoadingState>}
      {data && (
        <>
          <div className="details-grid">
            <section className="card message-detail-card">
              <div className="section-heading">
                <div className="section-heading-title">
                  <span className="section-icon">
                    <Icon name="mail" size={22} />
                  </span>
                  <div>
                    <p className="eyebrow">EMAIL NOTIFICATION</p>
                    <h2>{data.subject}</h2>
                  </div>
                </div>
                <StatusBadge status={data.status} />
              </div>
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
                <dd>
                  <span className="channel-label">
                    <Icon name="mail" size={14} />
                    {data.channel}
                  </span>
                </dd>
                <dt>Created</dt>
                <dd>{new Date(data.createdAt).toLocaleString()}</dd>
                <dt>Last updated</dt>
                <dd>{new Date(data.updatedAt).toLocaleString()}</dd>
                <dt>Attempts used</dt>
                <dd>
                  {data.attemptCount} / {data.maxAttempts}
                </dd>
              </dl>
            </section>
          </div>
          <section className="card">
            <div className="section-heading">
              <div>
                <h2>Delivery attempts</h2>
                <p className="muted small">
                  Provider responses and timestamps for this message.
                </p>
              </div>
              <span className="section-icon">
                <Icon name="history" size={21} />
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
                  <span className="timeline-dot" />
                  <div className="section-heading">
                    <h3>
                      Attempt {attempt.attemptNumber} · {attempt.provider}
                    </h3>
                    <StatusBadge status={attempt.status} />
                  </div>
                  <div className="attempt-times">
                    <span>
                      <Icon name="clock" size={15} />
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
                  {attempt.providerResponse && (
                    <details className="provider-response">
                      <summary>Provider response</summary>
                      <pre className="message">
                        {JSON.stringify(attempt.providerResponse, null, 2)}
                      </pre>
                    </details>
                  )}
                  {attempt.errorCode && (
                    <div className="notice error">
                      <Icon name="alert" size={19} />
                      <div>
                        <strong>{attempt.errorCode}</strong>
                        <p>{attempt.errorMessage}</p>
                      </div>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        </>
      )}
    </>
  );
}
