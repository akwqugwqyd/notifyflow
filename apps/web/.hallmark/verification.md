# NotifyFlow incremental redesign verification

All implementation changes are confined to `apps/web`. No commit, push or deployment was performed.

Changed source: `src/App.tsx`, `src/components.tsx`, `src/pages/notifications.tsx`, `src/pages/management.tsx`, `src/styles.css`, `src/use-remote.ts`, `vite.config.ts`.
New source: `src/tokens.css`, `src/base.css`.
Tests: updated `tests/dashboard.test.tsx`; added `tests/use-remote.test.tsx`, `tests/audit-fixtures.mjs`, `tests/visual-audit.mjs`.
Design records: `design.md`, `.hallmark/preflight.json`, `.hallmark/log.json`, `.hallmark/compare.html`, this report and artifact ignore rules.

The API client, context, icons, bootstrap, server, routes and backend files retain their original content. Request tests cover same-origin credentials, CSRF, organization scope, creation payloads and idempotency reuse after failure. Polling tests cover repeated unchanged queued responses and stopping after delivery. New tests cover tenant/query isolation, late responses, failed refresh recovery, filtered empty states, UNKNOWN diagnosis and returning to the same history filters/page.

## Checks

- Frontend tests: 23 passed across 3 files.
- Frontend typecheck: passed.
- Repository ESLint (`npm.cmd run lint`): passed with zero warnings.
- Frontend production build: passed (client and frontend server).
- Prettier check for changed source/tests/config: passed.
- `git diff --check`: passed.
- Hallmark static app-scope verification: 0 Floor failures, 0 Reflex findings, 0 open warnings. F4 answered: the management danger treatment and disabled active-organization treatment do not compete with the primary action.
- Browser verification: 88 screen/width combinations at 320, 375, 414, 768, 1024, 1280, 1440 and 1920 pixels. No document/record overflow, undersized measured controls, normal-text contrast below 4.5:1, enabled field-edge contrast below 3:1, or browser script errors.
- Browser interactions: menu Enter/Escape and destination selection; returning from details to selected filters; form submission from its header action; password visibility and keyboard focus. Captures use reduced motion.
- Extra captures: loading, empty, error, long strings, no organization, filled composer, accepted request, mobile menu and keyboard focus.

## Visual review

Finish review performed in-thread using the installed Hallmark review instructions. Four findings resolved: inherited heavy metric notes; unbounded long record strings; inconsistent UNKNOWN diagnosis colors; a stranded decorative helper icon. Final screenshots were recaptured after fixes. The outcome-first operations direction is present on all screens.

Inspected captures include all five requested screens at desktop and mobile widths, the 1920px overview, 320px history/composer/login, pending and UNKNOWN details, management screens, and loading/error/long-content states. Before/after comparison is in `compare.html`; screenshots and measurements are in `screenshots/`.

The old details screen placed message content sooner. The requested operational hierarchy now places diagnosis and delivery history first; message content and metadata remain available in full. No route or component file was deleted. The distribution chart and promotional decoration were removed as requested; every metric, including provider acceptance percentage, remains.

## Limits

The local API was unavailable. Browser captures use synthetic responses intercepted by the test harness; no real notifications were sent. These are actual React screens, not image mockups. The unchanged API client and request contracts were exercised through regression tests, but a live backend end-to-end check was not performed.

Hallmark's `--render --url` step was attempted and timed out during Chrome startup. Its static checks completed; Chromium screenshot, geometry, contrast and interaction verification used the existing Playwright dependency instead. No claim of a Hallmark renderer pass is made.

No image replacement slots or external assets are required.


## Typography, landing and sidebar follow-up ? 2026-11-01

Replaced Segoe UI with bundled variable Manrope, raised secondary text to 15px and small metadata to 14px, increased body weight and darkened secondary foregrounds. The font and its SIL Open Font License are included in `public/fonts`; `src/fonts.ts` loads the family named by the tokens without external font requests.

Added a public landing page at `/welcome`, also shown on an initial signed-out visit to `/`. `/login` retains the administrator form; authenticated `/` remains the overview. Public imagery captures the actual updated React console with explicitly labeled synthetic data. The desktop sidebar now scrolls in document flow and has a keyboard-accessible collapse/expand control. Destination names and titles remain available in the collapsed rail, and mobile keeps its Menu disclosure.

Additional changed files: `src/fonts.ts`, `src/pages/landing.tsx`, `src/landing.css`, `src/main.tsx`, `src/icons.tsx`, `src/App.tsx`, `src/base.css`, `src/tokens.css`, `src/styles.css`, `index.html`, `design.md`, `tests/dashboard.test.tsx` and `tests/visual-audit.mjs`, plus font/license and product preview assets under `public/`.

Validation: 25 frontend tests pass; frontend typecheck, repository lint, production build and whitespace check pass. The expanded browser matrix passes 104 screen/width combinations at 320?1920px with loaded-font, text/field contrast, touch-target and overflow assertions. Added coverage verifies the public-page-to-login handoff, signed-in overview routing, collapse/expand across navigation, and that scrolling moves the desktop sidebar.

Inspected the final landing at 1280px and 375px, the expanded and collapsed console at 1280px, the 375px overview, and the actual public preview images. A CSS layer-order issue found by contrast checks was fixed, and preview images were recaptured after that correction.

Live API, publisher and worker readiness and the frontend page all returned HTTP 200. Backend code and request contracts are unchanged. Hallmark verification details are in `latest-verification.json`; screenshot QA continues to use Playwright because the Hallmark renderer cannot launch Chrome here.
