# Local REST API

Base: http://127.0.0.1:3000. JSON bodies are limited to 100 KB.
Successful responses use { data }, lists add pagination where indicated.
Errors use { error: { message, details? } }; Zod details contain field paths.

## Authentication

External applications send Authorization: Bearer nf_<64 hex characters>.
Organization is derived from the key. Keys authorize notifications and statistics;
they never authorize organization, API-key, session or template administration.
No unauthenticated notification endpoints remain.

Dashboard requests use the HTTP-only notifyflow_session cookie. Login and all
cookie-authenticated mutations require Origin equal to APP_ORIGIN. Other mutations
also require X-CSRF-Token returned by login/GET session. Organization-scoped browser
requests send X-Organization-Id. This is a global local administrator, not a
per-organization membership system. GET session can restore the CSRF token after
reload. Logout deletes the persisted session. Sessions expire after eight hours.

No credentialed cross-origin CORS is configured: the React application uses Vite's
same-origin /api proxy. Authentication secrets must not be placed in query strings,
localStorage, frontend environment variables, source code or logs.

## Endpoints

| Method | Path                                         | Access                                  | Request / response                                                     |
| ------ | -------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------- |
| GET    | /health                                      | Public                                  | Original status/service health JSON                                    |
| POST   | /api/admin/login                             | Exact Origin                            | { password }; sets cookie, returns authenticated, csrfToken, expiresAt |
| GET    | /api/admin/session                           | Admin session                           | authenticated and csrfToken                                            |
| POST   | /api/admin/logout                            | Admin + CSRF                            | 204, clears cookie and deletes session                                 |
| GET    | /api/admin/organizations                     | Admin                                   | Organization array                                                     |
| POST   | /api/admin/organizations                     | Admin + CSRF                            | { name }; 201 organization                                             |
| GET    | /api/admin/organizations/:id                 | Admin                                   | Organization details                                                   |
| GET    | /api/admin/organizations/:id/api-keys        | Admin                                   | Metadata array, including revokedAt; no raw key or hash                |
| POST   | /api/admin/organizations/:id/api-keys        | Admin + CSRF                            | { name }; 201 metadata plus rawKey, displayed once                     |
| DELETE | /api/admin/organizations/:id/api-keys/:keyId | Admin + CSRF                            | 204; revocation is repeat-safe                                         |
| GET    | /api/v1/templates                            | Admin + organization                    | Template array                                                         |
| POST   | /api/v1/templates                            | Admin + organization + CSRF             | { name, subject, message }; 201 template                               |
| GET    | /api/v1/stats                                | Organization key or scoped admin        | total, sent, failed, pending, processing, unknown                      |
| POST   | /api/v1/notifications                        | Organization key or scoped admin + CSRF | Notification creation; optional Idempotency-Key                        |
| GET    | /api/v1/notifications                        | Organization key or scoped admin        | Filtered paginated array                                               |
| GET    | /api/v1/notifications/:id                    | Organization key or scoped admin        | Notification plus attempts, scoped 404 for another tenant              |

Notification creation accepts recipient, channel: EMAIL, subject and message.
Optional templateId can supply missing subject/message; explicit values override
template content. The template must belong to the authenticated organization.
Stored content is a snapshot. Notification IDs, timestamps, organizationId, status
and provider details are never accepted from callers.

Idempotency-Key is optional, 1..200 printable ASCII characters without spaces.
Scope is organization + key, retained with the notification. Only the insertion
winner creates an outbox event. Identical validated requests return the existing record with HTTP
200; changed payloads return 409. First creation returns HTTP 202 Accepted with PENDING after the notification
and outbox event commit atomically. No provider call is made in the HTTP handler. Replays may observe PENDING/PROCESSING and must
use GET to observe completion; they never trigger another delivery.

List query: page (default 1, max 1,000,000), limit (default 20, max 100), optional
status and channel. Unknown/repeated query parameters fail. Reserved channel enums
are readable filters for historical data, but only EMAIL can be created.
Pagination: { page, limit, total, totalPages }. Ordering: createdAt DESC, id DESC.

Attempts expose attemptNumber, status, provider, providerMessageId, sanitized
providerResponse, errorCode/errorMessage, startedAt, finishedAt and providerStartedAt. Provider bodies
are never persisted verbatim. UNKNOWN with PROVIDER_OUTCOME_UNKNOWN, PROVIDER_INVALID_RESPONSE, or
STALE_PROCESSING_UNKNOWN indicates uncertain external acceptance. It is terminal
for automatic processing; no automatic resend is attempted. Explicit 429/503
rejections schedule bounded retries; permanent failures are FAILED immediately.
SENT is provider acceptance only.
Notification statuses: PENDING, PROCESSING, SENT, FAILED, UNKNOWN.
The new processingStartedAt field records when a worker acquired the row.
The internal ownership token is never exposed in API responses.

Notification responses also include attemptCount, maxAttempts, nextRetryAt and
exhaustedAt. A new notification starts with attemptCount 0 and the configured
maximum (default 3 total attempts). PENDING with nextRetryAt means retry scheduled;
each failed attempt remains FAILED in history while its notification waits.
On exhausted confirmed failures, status is FAILED, exhaustedAt is set and a
dead-letter event is recorded atomically. API idempotency replays return the same
row/current schedule and do not create a retry. Retry settings and these fields
cannot be supplied in notification creation payloads. Pending statistics include
scheduled retries. See [delivery reliability](delivery-reliability.md).

## Errors

400 validation/invalid UUID; 401 missing/invalid/revoked/expired credentials;
403 administrative access/origin/CSRF rejection; 404 scoped missing resource;
409 mismatched idempotency payload; 413 oversized body; 415 unsupported content type
for notification creation; 429 sign-in throttling; 503 recognized DB unavailability;
500 safe unexpected server error. Never use a 500 as permission to submit a new
idempotency key: the original may already have sent.
