import { Link } from 'react-router-dom';
import type { Notification } from './api';
import { Icon, type IconName } from './icons';

export function ErrorMessage({ error }: { error: string }) {
  return error ? (
    <div role="alert" className="notice error">
      <Icon name="alert" size={19} />
      <div>{error}</div>
    </div>
  ) : null;
}
export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`badge status-${status.toLowerCase()}`}>
      <span className="status-dot" />
      {status}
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
      <span className="empty-icon">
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
    </div>
  );
}
export function NotificationTable({ items }: { items: Notification[] }) {
  if (!items.length)
    return (
      <EmptyState title="A clear view of every message">
        <p>No notifications match this view.</p>
        <Link className="text-link" to="/send">
          Create a notification <Icon name="arrow" size={16} />
        </Link>
      </EmptyState>
    );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Notification</th>
            <th>Recipient</th>
            <th>Channel</th>
            <th>Status</th>
            <th>Created</th>
            <th>
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const created = new Date(item.createdAt);
            return (
              <tr key={item.id}>
                <td>
                  <div className="notification-cell">
                    <span className="message-icon">
                      <Icon name="mail" size={18} />
                    </span>
                    <div className="notification-title">
                      <Link to={`/notifications/${item.id}`}>
                        {item.subject}
                      </Link>
                      <code className="subtle-id" title={item.id}>
                        {item.id}
                      </code>
                    </div>
                  </div>
                </td>
                <td className="recipient-cell">{item.recipient}</td>
                <td>
                  <span className="channel-label">
                    <Icon name="mail" size={14} />
                    {item.channel}
                  </span>
                </td>
                <td>
                  <StatusBadge status={item.status} />
                </td>
                <td>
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
                <td>
                  <Link
                    className="row-action"
                    aria-label={`View notification ${item.id}`}
                    to={`/notifications/${item.id}`}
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
