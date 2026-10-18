import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  type CreateOrganizationRequest,
  type CreateApiKeyRequest,
  type CreateTemplateRequest,
  type ApiKey,
  type Envelope,
  type Organization,
  type Template,
} from '../api';
import { useWorkspace } from '../context';
import { EmptyState, ErrorMessage, LoadingState } from '../components';
import { Icon } from '../icons';
import { useRemote } from '../use-remote';

export function Organizations() {
  const {
    organization,
    organizations,
    refreshOrganizations,
    selectOrganization,
  } = useWorkspace();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function create(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    if (!name.trim()) {
      setError('Organization name is required.');
      setBusy(false);
      return;
    }
    try {
      const result = await api<Envelope<Organization>>('/admin/organizations', {
        method: 'POST',
        body: { name } satisfies CreateOrganizationRequest,
      });
      await refreshOrganizations();
      selectOrganization(result.data.id);
      setName('');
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
          <p className="eyebrow">A SPACE FOR EVERY BUSINESS</p>
          <h1>Organizations</h1>
          <p className="muted">
            Keep each organization’s messages, templates, and credentials
            together.
          </p>
        </div>
        <span className="page-count">
          {organizations.length}{' '}
          {organizations.length === 1 ? 'organization' : 'organizations'}
        </span>
      </div>
      <div className="management-grid">
        <div>
          <section className="card creation-panel">
            <span className="creation-icon tone-indigo">
              <Icon name="organization" size={25} />
            </span>
            <h2>Create organization</h2>
            <p className="muted small">
              Give your next workspace a name. Its notification data will stay
              separate.
            </p>
            <form onSubmit={create}>
              <label htmlFor="organization-name">Organization name</label>
              <input
                id="organization-name"
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Acme Studio"
              />
              <ErrorMessage error={error} />
              <button disabled={busy}>
                <Icon name="plus" size={17} />
                {busy ? 'Creating…' : 'Create organization'}
              </button>
            </form>
          </section>
          <div className="context-note">
            <Icon name="shield" size={18} />
            <p>
              Each organization has its own notification history, templates, and
              API keys.
            </p>
          </div>
        </div>
        <section className="card inventory-card">
          <div className="section-heading">
            <div>
              <h2>Your organizations</h2>
              <p className="muted small">
                Select a workspace to view and manage its activity.
              </p>
            </div>
            <span className="count-pill">{organizations.length}</span>
          </div>
          {!organizations.length && (
            <EmptyState
              title="Your first workspace starts here"
              icon="organization"
            >
              <p>Create an organization to start sending notifications.</p>
            </EmptyState>
          )}
          <div className="record-list">
            {organizations.map((item) => (
              <article
                className={`organization-row ${item.id === organization?.id ? 'record-active' : ''}`}
                key={item.id}
              >
                <span className="organization-avatar">
                  {item.name.trim().slice(0, 2).toUpperCase()}
                </span>
                <div className="record-content">
                  <h3>{item.name}</h3>
                  <code>{item.id}</code>
                  <p className="record-date">
                    <Icon name="clock" size={13} />
                    Created{' '}
                    {new Date(item.createdAt).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                    })}
                  </p>
                </div>
                <button
                  className={
                    item.id === organization?.id
                      ? 'selected-button'
                      : 'secondary compact'
                  }
                  disabled={item.id === organization?.id}
                  onClick={() => selectOrganization(item.id)}
                >
                  <Icon
                    name={
                      item.id === organization?.id ? 'checkCircle' : 'arrow'
                    }
                    size={16}
                  />
                  {item.id === organization?.id
                    ? 'Active organization'
                    : 'Select organization'}
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

export function ApiKeys() {
  const { organization } = useWorkspace();
  const [name, setName] = useState('');
  const [rawKey, setRawKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const path = `/admin/organizations/${organization?.id}/api-keys`;
  const {
    data,
    error: loadError,
    loading,
    reload,
  } = useRemote(organization?.id ?? '', async () =>
    organization ? (await api<Envelope<ApiKey[]>>(path)).data : [],
  );
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!organization) return;
    setError('');
    setBusy(true);
    setRawKey('');
    setCopied(false);
    try {
      const result = await api<Envelope<ApiKey>>(path, {
        method: 'POST',
        body: { name } satisfies CreateApiKeyRequest,
      });
      setRawKey(result.data.rawKey!);
      setName('');
      reload();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setError('');
    setBusy(true);
    try {
      await api(`${path}/${id}`, { method: 'DELETE' });
      reload();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(rawKey);
      setCopied(true);
    } catch {
      setError(
        'Clipboard is unavailable. Select and copy the displayed key manually.',
      );
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">BUILT TO CONNECT</p>
          <h1>API keys</h1>
          <p className="muted">
            Connect your applications with credentials scoped to{' '}
            {organization?.name ?? 'your organization'}.
          </p>
        </div>
        <span className="channel-label channel-header">
          <Icon name="shield" size={16} />
          Organization access
        </span>
      </div>
      <div className="management-grid">
        <div>
          <section className="card creation-panel">
            <span className="creation-icon tone-violet">
              <Icon name="key" size={25} />
            </span>
            <h2>Generate API key</h2>
            <p className="muted small">
              Name your key so you can recognize the application that uses it.
            </p>
            <form onSubmit={create}>
              <label htmlFor="key-name">Key name</label>
              <input
                id="key-name"
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Website integration"
              />
              <button disabled={!organization || busy}>
                <Icon name="plus" size={17} />
                {busy ? 'Working…' : 'Generate key'}
              </button>
            </form>
            {rawKey && (
              <div className="key-reveal">
                <span className="key-reveal-label">
                  <Icon name="checkCircle" size={17} />
                  Your new API key
                </span>
                <strong>Copy this key now. It will not be shown again.</strong>
                <code className="key-value">{rawKey}</code>
                <div className="actions">
                  <button className="secondary compact" onClick={copy}>
                    <Icon name={copied ? 'check' : 'copy'} size={15} />
                    {copied ? 'Copied' : 'Copy key'}
                  </button>
                  <button className="text-button" onClick={() => setRawKey('')}>
                    Dismiss key
                  </button>
                </div>
              </div>
            )}
            <ErrorMessage error={error || loadError} />
          </section>
          <div className="context-note">
            <Icon name="lock" size={18} />
            <p>
              Keys are shown in full only once. You can revoke a key whenever
              its access is no longer needed.
            </p>
          </div>
        </div>
        <section className="card inventory-card">
          <div className="section-heading">
            <div>
              <h2>Key inventory</h2>
              <p className="muted small">
                Manage access to your organization’s notifications.
              </p>
            </div>
            {data && <span className="count-pill">{data.length}</span>}
          </div>
          {loading && <LoadingState>Loading API keys…</LoadingState>}
          {data && !data.length && (
            <EmptyState title="Ready for your first integration" icon="key">
              <p>Generate an API key to connect your application.</p>
            </EmptyState>
          )}
          <div className="record-list">
            {data?.map((key) => (
              <article
                className={`organization-row ${key.revokedAt ? 'record-revoked' : ''}`}
                key={key.id}
              >
                <span className="record-icon">
                  <Icon name="key" size={20} />
                </span>
                <div className="record-content">
                  <div className="record-title">
                    <h3>{key.name}</h3>
                    <span
                      className={`key-status ${key.revokedAt ? 'revoked' : ''}`}
                    >
                      <span />
                      {key.revokedAt ? 'Revoked' : 'Active'}
                    </span>
                  </div>
                  <code>{key.prefix}…</code>
                  <p className="record-date">
                    {key.revokedAt
                      ? `Revoked ${new Date(key.revokedAt).toLocaleString()}`
                      : `Created ${new Date(key.createdAt).toLocaleString()}`}
                  </p>
                </div>
                <button
                  className="danger compact"
                  disabled={!!key.revokedAt || busy}
                  onClick={() => revoke(key.id)}
                >
                  {key.revokedAt ? 'Revoked' : 'Revoke key'}
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

export function Templates() {
  const { organization } = useWorkspace();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const {
    data,
    error: loadError,
    loading,
    reload,
  } = useRemote(organization?.id ?? '', async () =>
    organization
      ? (
          await api<Envelope<Template[]>>('/v1/templates', {
            organizationId: organization.id,
          })
        ).data
      : [],
  );
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organization) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body: CreateTemplateRequest = {
      name: String(fields.get('name')),
      subject: String(fields.get('subject')),
      message: String(fields.get('message')),
    };
    if (Object.values(body).some((value) => !value.trim())) {
      setError('All template fields are required.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api('/v1/templates', {
        method: 'POST',
        body,
        organizationId: organization.id,
      });
      form.reset();
      reload();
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
          <p className="eyebrow">WRITE ONCE. SEND WITH CONFIDENCE.</p>
          <h1>Email templates</h1>
          <p className="muted">
            A thoughtful starting point for the messages you send again and
            again.
          </p>
        </div>
      </div>
      <div className="management-grid templates-layout">
        <section className="card creation-panel">
          <span className="creation-icon tone-indigo">
            <Icon name="template" size={25} />
          </span>
          <h2>Create template</h2>
          <p className="muted small">
            Save a subject and message for your next email.
          </p>
          <form onSubmit={create}>
            <fieldset disabled={!organization || busy}>
              <label htmlFor="template-name">Template name</label>
              <input
                id="template-name"
                name="name"
                required
                maxLength={120}
                placeholder="e.g. A warm welcome"
              />
              <label htmlFor="template-subject">Subject</label>
              <input
                id="template-subject"
                name="subject"
                required
                maxLength={255}
                placeholder="Welcome to the team"
              />
              <label htmlFor="template-message">Message</label>
              <textarea
                id="template-message"
                name="message"
                required
                maxLength={10000}
                rows={7}
                placeholder="Write the message you’d like to reuse…"
              />
              <button>
                <Icon name="plus" size={17} />
                {busy ? 'Saving…' : 'Create template'}
              </button>
            </fieldset>
          </form>
          <ErrorMessage error={error || loadError} />
        </section>
        <section className="template-library">
          <div className="section-heading">
            <div>
              <h2>
                Saved templates{' '}
                {data && <span className="count-pill">{data.length}</span>}
              </h2>
              <p className="muted small">
                Select a template from the notification composer.
              </p>
            </div>
            <Link className="text-link" to="/send">
              Compose an email <Icon name="arrowUpRight" size={16} />
            </Link>
          </div>
          {loading && <LoadingState>Loading templates…</LoadingState>}
          {data && !data.length && (
            <div className="card">
              <EmptyState
                title="Good messages start with a template"
                icon="template"
              >
                <p>Create your first reusable email using the form.</p>
              </EmptyState>
            </div>
          )}
          <div className="template-grid">
            {data?.map((template) => (
              <article className="card template-card" key={template.id}>
                <div className="template-card-heading">
                  <span className="template-icon">
                    <Icon name="template" size={21} />
                  </span>
                  <span className="channel-label">
                    <Icon name="mail" size={13} />
                    EMAIL
                  </span>
                </div>
                <h3>{template.name}</h3>
                <p className="template-subject">{template.subject}</p>
                <pre className="message template-message">
                  {template.message}
                </pre>
                <div className="template-card-footer">
                  <Icon name="clock" size={13} />
                  Created{' '}
                  {new Date(template.createdAt).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
