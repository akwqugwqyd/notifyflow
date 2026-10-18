import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import {
  api,
  ApiError,
  setCsrfToken,
  type LoginRequest,
  type Envelope,
  type Organization,
  type Session,
} from './api';
import { WorkspaceContext } from './context';
import { ErrorMessage } from './components';
import { Icon, type IconName } from './icons';
import {
  Dashboard,
  History,
  NotificationDetails,
  SendNotification,
} from './pages/notifications';
import { Organizations, ApiKeys, Templates } from './pages/management';

export function App() {
  const pathname = useLocation().pathname;
  const [showPassword, setShowPassword] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [selectedId, selectOrganization] = useState('');
  const [busy, setBusy] = useState(false);
  const refreshOrganizations = useCallback(async () => {
    const result = await api<Envelope<Organization[]>>('/admin/organizations');
    setOrganizations(result.data);
    selectOrganization((current) =>
      result.data.some((item) => item.id === current)
        ? current
        : (result.data[0]?.id ?? ''),
    );
  }, []);
  useEffect(() => {
    const unauthorized = () => {
      setAuthenticated(false);
      setCsrfToken('');
      setOrganizations([]);
      selectOrganization('');
    };
    window.addEventListener('notifyflow:unauthorized', unauthorized);
    let cancelled = false;
    void api<Envelope<Session>>('/admin/session')
      .then(async (result) => {
        if (cancelled) return;
        setCsrfToken(result.data.csrfToken);
        await refreshOrganizations();
        if (!cancelled) setAuthenticated(true);
      })
      .catch((error: unknown) => {
        if (!(error instanceof ApiError) || error.status !== 401)
          setError((error as Error).message);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
      window.removeEventListener('notifyflow:unauthorized', unauthorized);
    };
  }, [refreshOrganizations]);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    const form = event.currentTarget;
    try {
      const password = String(new FormData(form).get('password'));
      const result = await api<Envelope<Session>>('/admin/login', {
        method: 'POST',
        body: { password } satisfies LoginRequest,
      });
      setCsrfToken(result.data.csrfToken);
      form.reset();
      await refreshOrganizations();
      setAuthenticated(true);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setError('');
    try {
      await api('/admin/logout', { method: 'POST' });
      setAuthenticated(false);
      setCsrfToken('');
      setOrganizations([]);
      selectOrganization('');
    } catch (error) {
      setError((error as Error).message);
    }
  }
  if (checking)
    return (
      <main className="login">
        <div className="session-loading">
          <span className="brand-mark">N</span>
          <p role="status">Opening your workspace…</p>
        </div>
      </main>
    );
  if (!authenticated)
    return (
      <main className="login">
        <section className="login-story">
          <div className="brand">
            <span className="brand-mark">N</span>NotifyFlow
            <span className="brand-tag">CONSOLE</span>
          </div>
          <div className="login-story-content">
            <span className="story-eyebrow">EVERY MESSAGE MATTERS</span>
            <h2>
              Good communication.
              <br />
              <span>Delivered.</span>
            </h2>
            <p>
              One workspace to send transactional emails, follow every attempt,
              and keep your applications connected.
            </p>
            <div className="login-illustration" aria-hidden="true">
              <div className="orbit orbit-one" />
              <div className="orbit orbit-two" />
              <span className="orbit-node node-one">
                <Icon name="template" size={23} />
              </span>
              <span className="orbit-node node-two">
                <Icon name="check" size={24} />
              </span>
              <span className="orbit-node node-three">
                <Icon name="key" size={23} />
              </span>
              <div className="illustration-mail">
                <Icon name="mail" size={54} />
              </div>
            </div>
          </div>
          <p className="story-footer">
            <Icon name="shield" size={16} />A focused workspace for your
            notification operations.
          </p>
        </section>
        <section className="login-form-panel">
          <div className="login-card">
            <span className="login-label">
              <Icon name="lock" size={16} />
              ADMINISTRATOR ACCESS
            </span>
            <h1>Welcome to NotifyFlow</h1>
            <p className="muted">Sign in to keep your notifications moving.</p>
            <form onSubmit={login}>
              <label htmlFor="admin-password">Admin password</label>
              <div className="input-wrap password-input">
                <Icon name="lock" size={18} />
                <input
                  id="admin-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Enter your admin password"
                  required
                  maxLength={256}
                />
                <button
                  className="input-action"
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  <Icon name="eye" size={18} />
                </button>
              </div>
              <ErrorMessage error={error} />
              <button className="login-submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
                <Icon name="arrow" size={18} />
              </button>
            </form>
            <div className="login-footnote">
              <Icon name="shield" size={17} />
              <p>
                Use the administrator password configured for this workspace.
                Only authorized administrators can access this workspace.
              </p>
            </div>
          </div>
          <span className="login-copyright">
            NotifyFlow · Thoughtful communication, simply delivered.
          </span>
        </section>
      </main>
    );
  const organization =
    organizations.find((item) => item.id === selectedId) ?? null;
  const navigation: {
    label: string;
    items: { path: string; title: string; icon: IconName }[];
  }[] = [
    {
      label: 'WORKSPACE',
      items: [
        { path: '/', title: 'Overview', icon: 'overview' },
        { path: '/send', title: 'Send notification', icon: 'send' },
        { path: '/notifications', title: 'History', icon: 'history' },
      ],
    },
    {
      label: 'MANAGEMENT',
      items: [
        { path: '/templates', title: 'Templates', icon: 'template' },
        {
          path: '/organizations',
          title: 'Organizations',
          icon: 'organization',
        },
        { path: '/api-keys', title: 'API keys', icon: 'key' },
      ],
    },
  ];
  const pageTitle = pathname.startsWith('/notifications/')
    ? 'Notification details'
    : (navigation
        .flatMap((group) => group.items)
        .find((item) => item.path === pathname)?.title ?? 'Workspace');
  return (
    <WorkspaceContext.Provider
      value={{
        organization,
        organizations,
        selectOrganization,
        refreshOrganizations,
      }}
    >
      <div className="shell">
        <aside className="sidebar">
          <Link className="brand" to="/">
            <span className="brand-mark">N</span>
            <span>
              NotifyFlow<small>NOTIFICATION PLATFORM</small>
            </span>
          </Link>
          <nav aria-label="Main navigation">
            {navigation.map((group) => (
              <div className="nav-group" key={group.label}>
                <p className="nav-label">{group.label}</p>
                {group.items.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    end={item.path === '/'}
                  >
                    <Icon name={item.icon} size={19} />
                    <span>{item.title}</span>
                    <Icon className="nav-chevron" name="chevron" size={14} />
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-note">
              <span className="sidebar-note-icon">
                <Icon name="shield" size={19} />
              </span>
              <div>
                <strong>Your workspace, connected.</strong>
                <p>
                  Send with clarity.
                  <br />
                  Follow every message.
                </p>
              </div>
            </div>
            <div className="admin-profile">
              <span className="avatar">NF</span>
              <div>
                <strong>Workspace admin</strong>
                <span>Administrator access</span>
              </div>
              <span className="profile-dot" title="Signed in" />
            </div>
          </div>
        </aside>
        <div className="main-column">
          <header className="topbar">
            <div className="breadcrumb">
              <span>Workspace</span>
              <Icon name="chevron" size={13} />
              <strong>{pageTitle}</strong>
            </div>
            <div className="topbar-actions">
              <div className="workspace-select">
                <Icon name="organization" size={18} />
                <label className="organization-picker">
                  Active organization
                  <select
                    aria-label="Active organization"
                    value={selectedId}
                    onChange={(event) => selectOrganization(event.target.value)}
                  >
                    {!organizations.length && (
                      <option value="">Create an organization</option>
                    )}
                    {organizations.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <span className="topbar-divider" />
              <button className="secondary sign-out" onClick={logout}>
                <Icon name="logout" size={17} />
                <span>Sign out</span>
              </button>
            </div>
          </header>
          <main className="content">
            <ErrorMessage error={error} />
            {!organization && (
              <div className="notice">
                <Icon name="organization" size={21} />
                <div>
                  <strong>Let’s set up your workspace</strong>
                  <p>
                    Create an organization to start sending notifications.{' '}
                    <Link to="/organizations">Manage organizations →</Link>
                  </p>
                </div>
              </div>
            )}
            <div key={selectedId}>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/send" element={<SendNotification />} />
                <Route path="/notifications" element={<History />} />
                <Route
                  path="/notifications/:id"
                  element={<NotificationDetails />}
                />
                <Route path="/organizations" element={<Organizations />} />
                <Route path="/api-keys" element={<ApiKeys />} />
                <Route path="/templates" element={<Templates />} />
                <Route
                  path="*"
                  element={
                    <div className="card">
                      <h1>Page not found</h1>
                      <Link className="text-link" to="/">
                        Return to overview <Icon name="arrow" size={16} />
                      </Link>
                    </div>
                  }
                />
              </Routes>
            </div>
          </main>
          <footer>
            <span className="footer-brand">
              <span className="dot" />
              NotifyFlow Console
            </span>
            <span>
              <Icon name="info" size={14} />
              SENT means provider acceptance, not confirmed inbox delivery.
            </span>
          </footer>
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}
