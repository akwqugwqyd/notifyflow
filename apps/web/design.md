# NotifyFlow frontend design

The existing React application is a notification operations console. Keep its routes, authentication, tenant boundaries, request contracts and delivery semantics.

Use `src/tokens.css` as the source of truth for colors, typography, spacing and radii. Use light neutral surfaces, a compact dark sidebar, one restrained indigo action color, solid focus outlines and precise borders. Bundled Manrope carries interface copy at a medium weight with dark secondary text; monospace is reserved for identifiers and provider data. Status text accompanies every status color. Unknown is amber and always preserves manual reconciliation guidance.

The desktop sidebar scrolls with the document and can collapse to an icon rail. Keep accessible link names and hover titles in the collapsed state. Mobile uses the existing native Menu disclosure.

`/welcome` is the public landing page, with an actual console capture labeled as sample data. A signed-out visit to `/` opens the landing page; authenticated `/` remains the overview. `/login` opens the existing administrator-password form. Public presentation must not bypass authentication or change API contracts.

The overview leads with a compact summary of all six API metrics and recent messages. Desktop notification records remain a table; mobile records expose subject, recipient, status and timestamp together. Details put outcome, diagnosis and attempt budget before delivery history, message content and metadata. The composer has one submit action associated with the existing form. Login is a focused administrator-password screen.

Retain visible data only for refreshes of the exact same organization and resource key. New keys must never show previous resource data. Keep polling queued/in-progress notifications after every completed read, including unchanged responses, and stop on terminal statuses. Filters and pagination live in the URL and return links retain them.

Interactive controls have 44px targets, immediate keyboard focus and readable disabled states. Reduced motion disables motion. No decorative illustrations, tracked capital labels, gradients, icon tiles or fabricated analytics.
