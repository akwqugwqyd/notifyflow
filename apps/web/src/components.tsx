import { Link, useLocation } from 'react-router-dom';
import type { Notification } from './api';
import { Icon, type IconName } from './icons';

export function ErrorMessage({ error, id }: { error: string; id?: string }) {
  return error ? (
    <div role="alert" className="notice error" id={id}>
      <Icon name="alert" size={19} />
      <div>{error}</div>
    </div>
  ) : null;
}
export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`badge status-${status.toLowerCase()}`}>
      {status.charAt(0) + status.slice(1).toLowerCase()}
    </span>
  );
}
export function EmptyState({
  title,
  children,
  icon = 'inbox',
}: {
  title: string;
  children?: React.ReactNode;
  icon?: IconName;
}) {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={26} />
      </span>
      <h3>{title}</h3>
      {children && <div>{children}</div>}
    </div>
  );
}
export function LoadingState({ children }: { children: React.ReactNode }) {
  return (
    <div className="loading-state" role="status">
      <Icon name="activity" size={18} />
      {children}
      <div className="loading-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}
export function NotificationTable({
  items,
  filtered = false,
  onClear,
}: {
  items: Notification[];
  filtered?: boolean;
  onClear?: () => void;
}) {
  const location = useLocation();
  const from = `${location.pathname}${location.search}`;
  if (!items.length)
    return (
      <EmptyState
        title={filtered ? 'No matching notifications' : 'No notifications yet'}
      >
        <p>
          {filtered
            ? 'Try another status or channel.'
            : 'Create a notification to start your delivery history.'}
        </p>
        {filtered && onClear ? (
          <button className="secondary" onClick={onClear}>
            Clear filters
          </button>
        ) : (
          <Link className="text-link" to="/send">
            Create a notification
          </Link>
        )}
      </EmptyState>
    );
  return (
    <div className="table-scroll">
      <table
        className="notification-records"
        role="table"
        aria-label="Notifications"
      >
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col">Notification</th>
            <th scope="col">Recipient</th>
            <th scope="col">Channel</th>
            <th scope="col">Status</th>
            <th scope="col">Created</th>
            <th scope="col">
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {items.map((item) => {
            const created = new Date(item.createdAt);
            return (
              <tr key={item.id} role="row">
                <td role="cell">
                  <div className="notification-cell">
                    <div className="notification-title">
                      <Link
                        to={`/notifications/${item.id}`}
                        state={{ from }}
                        title={item.subject}
                      >
                        {item.subject}
                      </Link>
                      <code className="subtle-id" title={item.id}>
                        {item.id}
                      </code>
                    </div>
                  </div>
                </td>
                <td
                  className="recipient-cell"
                  role="cell"
                  title={item.recipient}
                >
                  {item.recipient}
                </td>
                <td className="channel-cell" role="cell">
                  <span className="channel-label">
                    <Icon name="mail" size={14} />
                    {item.channel === 'EMAIL' ? 'Email' : item.channel}
                  </span>
                </td>
                <td className="status-cell" role="cell">
                  <StatusBadge status={item.status} />
                </td>
                <td className="created-cell" role="cell">
                  <time dateTime={item.createdAt} className="table-date">
                    {created.toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                    <span>
                      {created.toLocaleTimeString(undefined, {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </time>
                </td>
                <td className="action-cell" role="cell">
                  <Link
                    className="row-action"
                    aria-label={`View notification ${item.id}`}
                    to={`/notifications/${item.id}`}
                    state={{ from }}
                  >
                    <Icon name="arrowUpRight" size={17} />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
