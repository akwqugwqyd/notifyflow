import { Link } from 'react-router-dom';
import { Icon } from '../icons';

const deliveryStates = [
  ['Pending', 'Queued for delivery, or waiting for a scheduled retry.'],
  ['Processing', 'A worker is handling the delivery attempt.'],
  ['Sent', 'Accepted by the provider. Inbox delivery is not confirmed.'],
  [
    'Failed',
    'Inspect the attempt and the provider response to understand the failure.',
  ],
  ['Unknown', 'Acceptance is uncertain. Reconcile manually before resending.'],
];

export function Landing({ authenticated }: { authenticated: boolean }) {
  const consolePath = authenticated ? '/' : '/login';
  return (
    <div className="landing">
      <a className="skip-link" href="#landing-content">
        Skip to content
      </a>
      <header className="landing-nav landing-container">
        <Link className="brand" to="/welcome" aria-label="NotifyFlow home">
          <span className="brand-mark" aria-hidden="true">
            N
          </span>
          NotifyFlow
        </Link>
        <nav aria-label="Product navigation">
          <a className="landing-nav-detail" href="#delivery">
            Delivery states
          </a>
          <Link className="button secondary" to={consolePath}>
            Open console
          </Link>
        </nav>
      </header>
      <main id="landing-content" tabIndex={-1}>
        <section
          className="landing-hero landing-container"
          aria-labelledby="landing-title"
        >
          <div className="landing-introduction">
            <h1 id="landing-title">
              Every notification.
              <br />
              Every delivery attempt.
            </h1>
            <div className="landing-lead">
              <p>
                Send transactional emails and follow each delivery attempt in
                one workspace.
              </p>
              <Link className="button" to={consolePath}>
                Open the console
                <Icon name="arrow" size={20} />
              </Link>
            </div>
          </div>
          <figure className="landing-product">
            <picture>
              <source
                media="(max-width: 600px)"
                srcSet="/images/workspace-mobile.png"
              />
              <img
                src="/images/workspace-preview.png"
                alt="NotifyFlow console showing notification outcomes and recent activity with sample data"
                width="1440"
                height="900"
                fetchPriority="high"
              />
            </picture>
            <figcaption>
              Example workspace with sample notification data.
            </figcaption>
          </figure>
        </section>
        <section
          className="landing-states"
          id="delivery"
          aria-labelledby="delivery-title"
        >
          <div className="landing-container landing-states-layout">
            <div className="landing-section-intro">
              <h2 id="delivery-title">Know where every email stands.</h2>
              <p>
                Provider responses, retry schedules and uncertain outcomes stay
                visible.
              </p>
            </div>
            <dl>
              {deliveryStates.map(([state, description]) => (
                <div key={state}>
                  <dt>
                    <span className={`badge status-${state!.toLowerCase()}`}>
                      {state}
                    </span>
                  </dt>
                  <dd>{description}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
        <section
          className="landing-workflow landing-container"
          aria-labelledby="workflow-title"
        >
          <div className="landing-section-intro">
            <h2 id="workflow-title">The message is only the beginning.</h2>
            <p>The console keeps the delivery record alongside the email.</p>
          </div>
          <div className="landing-workflow-rows">
            <article>
              <h3>Compose with context</h3>
              <p>
                Choose a saved template or write a plain text email for your
                recipient.
              </p>
            </article>
            <article>
              <h3>Read the delivery record</h3>
              <p>
                Inspect each attempt, its timestamps, and the original provider
                response.
              </p>
            </article>
            <article>
              <h3>Keep organizations separate</h3>
              <p>
                Switch workspaces to manage their notifications, templates and
                API keys.
              </p>
            </article>
          </div>
        </section>
        <section className="landing-entry" aria-labelledby="entry-title">
          <div className="landing-container">
            <h2 id="entry-title">Your notification workspace awaits.</h2>
            <Link className="button" to={consolePath}>
              Enter your workspace
            </Link>
          </div>
        </section>
      </main>
      <footer className="landing-footer landing-container">
        <span className="brand">NotifyFlow</span>
        <p>Transactional email. Traceable delivery attempts.</p>
        <Link to={consolePath}>Administrator sign in</Link>
      </footer>
    </div>
  );
}
