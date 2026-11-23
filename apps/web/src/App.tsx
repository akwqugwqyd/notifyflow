import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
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
import { Landing } from './pages/landing';

export function App() {
  const pathname = useLocation().pathname;
  const [showPassword, setShowPassword] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [selectedId, selectOrganization] = useState('');
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [loginRequested, setLoginRequested] = useState(false);
  const sessionChecked = useRef(false);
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
      if (sessionChecked.current) setLoginRequested(true);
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
        if (!cancelled) {
          sessionChecked.current = true;
          setChecking(false);
        }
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
      setLoginRequested(false);
      setCsrfToken('');
      setOrganizations([]);
      selectOrganization('');
    } catch (error) {
      setError((error as Error).message);
    }
  }
  if (
    pathname === '/welcome' ||
    (!checking && !authenticated && pathname === '/' && !loginRequested)
  )
    return <Landing authenticated={authenticated} />;
  if (authenticated && pathname === '/login')
    return <Navigate to="/" replace />;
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
        <section className="login-card" aria-labelledby="login-title">
          <Link className="text-link login-back" to="/welcome">
            Back to NotifyFlow
          </Link>
          <div className="brand">
            <span className="brand-mark">N</span>NotifyFlow
          </div>
          <h1 id="login-title">Welcome to NotifyFlow</h1>
          <p className="muted">Sign in with your administrator password.</p>
          <form onSubmit={login} aria-busy={busy}>
            <label htmlFor="admin-password">Admin password</label>
            <div className="input-wrap password-input">
              <input
                id="admin-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Enter your admin password"
                required
                maxLength={256}
                aria-describedby={error ? 'login-error' : 'login-help'}
              />
              <button
                className="input-action"
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((value) => !value)}
              >
                <Icon name="eye" size={20} />
              </button>
            </div>
            <ErrorMessage error={error} id="login-error" />
            <button className="login-submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          <p className="login-footnote" id="login-help">
            Use the administrator password configured for this workspace. Only
            authorized administrators can access this workspace.
          </p>
        </section>
      </main>
    );
  const organization =
    organizations.find((item) => item.id === selectedId) ?? null;
  const navigation: { path: string; title: string; icon: IconName }[] = [
    { path: '/', title: 'Overview', icon: 'overview' },
    { path: '/send', title: 'Send notification', icon: 'send' },
    { path: '/notifications', title: 'History', icon: 'history' },
    { path: '/templates', title: 'Templates', icon: 'template' },
    { path: '/organizations', title: 'Organizations', icon: 'organization' },
    { path: '/api-keys', title: 'API keys', icon: 'key' },
  ];
  const pageTitle = pathname.startsWith('/notifications/')
    ? 'Notification details'
    : (navigation.find((item) => item.path === pathname)?.title ?? 'Workspace');
  const links = navigation.map((item) => (
    <NavLink
      key={item.path}
      to={item.path}
      end={item.path === '/'}
      title={item.title}
    >
      <Icon name={item.icon} size={20} />
      <span>{item.title}</span>
    </NavLink>
  ));
  return (
    <WorkspaceContext.Provider
      value={{
        organization,
        organizations,
        selectOrganization,
        refreshOrganizations,
      }}
    >
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <div className={`shell ${collapsed ? 'nav-collapsed' : ''}`}>
        <aside className="sidebar">
          <Link className="brand" to="/welcome" aria-label="NotifyFlow home">
            <span className="brand-mark" aria-hidden="true">
              N
            </span>
            <span className="brand-name">NotifyFlow</span>
          </Link>
          <nav id="desktop-navigation" aria-label="Main navigation">
            {links}
          </nav>
          <div className="sidebar-bottom">
            <Icon name="shield" size={16} />
            <span>Administrator</span>
          </div>
        </aside>
        <div className="main-column">
          <header className="topbar">
            <div className="desktop-heading">
              <button
                type="button"
                className="secondary sidebar-toggle"
                aria-label={
                  collapsed ? 'Expand navigation' : 'Collapse navigation'
                }
                aria-expanded={!collapsed}
                aria-controls="desktop-navigation"
                onClick={() => setCollapsed((value) => !value)}
              >
                <Icon name="panel" size={20} />
              </button>
              <span className="breadcrumb">{pageTitle}</span>
            </div>
            <details
              className="mobile-navigation"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary>
                Menu <Icon name="chevron" size={16} />
              </summary>
              <nav
                aria-label="Mobile navigation"
                onClick={(event) => {
                  if ((event.target as Element).closest('a')) {
                    event.currentTarget
                      .closest('details')
                      ?.removeAttribute('open');
                    requestAnimationFrame(() =>
                      document.getElementById('main-content')?.focus(),
                    );
                  }
                }}
              >
                {links}
              </nav>
            </details>
            <div className="topbar-actions">
              <label className="organization-picker">
                <span>Organization</span>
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
              <button className="secondary sign-out" onClick={logout}>
                <Icon name="logout" size={20} />
                <span>Sign out</span>
              </button>
            </div>
          </header>
          <main className="content" id="main-content" tabIndex={-1}>
            <ErrorMessage error={error} />
            {!organization && (
              <div className="notice">
                <div>
                  <strong>Create an organization to begin</strong>
                  <p>
                    Notifications, templates and API keys belong to an
                    organization.
                  </p>
                  <Link to="/organizations">Manage organizations</Link>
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
                        Return to overview
                      </Link>
                    </div>
                  }
                />
              </Routes>
            </div>
          </main>
          <footer>
            <span>NotifyFlow Console</span>
            <span>
              SENT means provider acceptance, not confirmed inbox delivery.
            </span>
          </footer>
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}
