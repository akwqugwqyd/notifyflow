# NotifyFlow

NotifyFlow is a notification delivery platform intended to give businesses one
API for email, in-app notifications, and webhooks. Its long-term goals are reliable
delivery, clear delivery status, and the ability to grow into asynchronous processing.

**Current scope: Issue #1, Project Foundation & Architecture.** The API serves
`GET /health`; notification delivery and persistence are not implemented.
The [requirements](docs/requirements.md) and [architecture](docs/architecture.md)
are initial proposals. Product scope and service-level targets require approval.

## Technology stack

| Stage                      | Technologies                                                   |
| -------------------------- | -------------------------------------------------------------- |
| Implemented                | Node.js 24 LTS, TypeScript (strict), Express 5, npm workspaces |
| Development and quality    | tsx, ESLint, Prettier, Vitest, Supertest                       |
| Next phase, not configured | PostgreSQL, Prisma                                             |
| Later, not implemented     | React + TypeScript, Kafka, Redis, Docker                       |

Express is the only direct runtime dependency. Node loads local environment files
without a separate dotenv package. Shared development tools live at the workspace
root; each application owns its runtime dependencies.

## Folder structure

```text
notifyflow/
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── app.ts                 # Express configuration, no listening socket
│   │   │   ├── server.ts              # Configuration, listening, shutdown
│   │   │   ├── config.ts              # Validated startup port
│   │   │   ├── routes/                # HTTP method and path mapping
│   │   │   ├── controllers/           # HTTP responses
│   │   │   ├── services/              # Reserved for future business logic
│   │   │   ├── repositories/          # Reserved for future data access
│   │   │   └── middleware/            # Logging, 404s, centralized errors
│   │   ├── tests/                     # HTTP behavior, errors, configuration
│   │   ├── package.json
│   │   ├── tsconfig.json              # Checks source, tests, test configuration
│   │   ├── tsconfig.build.json        # Emits application source only
│   │   ├── vitest.config.ts
│   │   └── .env.example
│   └── web/                          # Reserved; no frontend
├── docs/
│   ├── requirements.md
│   ├── architecture.md
│   └── decisions/001-initial-architecture.md
├── infra/                            # Reserved; no infrastructure configured
├── .github/workflows/ci.yml
├── package.json                      # Workspace commands and shared tooling
├── package-lock.json                 # Reproducible dependency resolution
├── eslint.config.js
├── .prettierrc.json
├── .prettierignore
├── .nvmrc
├── .gitignore
├── LICENSE
└── README.md
```

Empty reserved directories contain only `.gitkeep` because Git tracks files, not
empty directories. They contain no speculative implementations.

## Local setup

Install Node.js **24.x** and npm **11 or newer**, then run these commands from the
repository root (`notifyflow/`). `.nvmrc` records the supported Node major version;
if you use a version manager, select that version before installing dependencies.

```sh
node --version
npm ci
```

Optionally copy the environment template:

```sh
cp apps/api/.env.example apps/api/.env
```

In PowerShell, use `Copy-Item apps/api/.env.example apps/api/.env`. If PowerShell
blocks `npm.ps1`, use `npm.cmd` in place of `npm` for all commands.

| Variable   | Default                           | Purpose                                           |
| ---------- | --------------------------------- | ------------------------------------------------- |
| `PORT`     | `3000`                            | TCP port; must be an integer from 1 through 65535 |
| `NODE_ENV` | Express defaults to `development` | Set `production` in a deployed environment        |

Development and start scripts load `apps/api/.env` when it exists. Existing process
environment values take precedence. The file is optional and ignored by Git;
keep actual secrets out of source control. A copied template sets
`NODE_ENV=development`, so set `NODE_ENV=production` in the process environment for
a production run. No database, provider credentials, or other services are needed.

```sh
npm run dev
```

The default URL is `http://localhost:3000/health`:

```json
{
  "status": "ok",
  "service": "notifyflow-api"
}
```

Use a browser, `curl http://localhost:3000/health`, or PowerShell's
`Invoke-RestMethod http://localhost:3000/health` to check the response.

## Commands

Run from the repository root:

| Command                | Purpose                                            |
| ---------------------- | -------------------------------------------------- |
| `npm ci`               | Install the exact dependencies in the lockfile     |
| `npm run dev`          | Run TypeScript with tsx and restart on edits       |
| `npm run typecheck`    | Check source and tests without emitting JavaScript |
| `npm run build`        | Compile application source into `apps/api/dist/`   |
| `npm start`            | Run the compiled server; build first               |
| `npm run lint`         | Run ESLint; warnings fail the check                |
| `npm run format`       | Apply Prettier formatting                          |
| `npm run format:check` | Check formatting without changing files            |
| `npm test`             | Run Vitest once                                    |
| `npm run test:watch`   | Re-run tests as files change                       |

For a production build and local run:

```sh
npm run build
npm start
```

Set `NODE_ENV=production` in the deployment environment. On POSIX shells use
`NODE_ENV=production npm start`; in PowerShell first run
`$env:NODE_ENV = 'production'`, then `npm start`. Stop the server with Ctrl+C.
On SIGINT/SIGTERM it stops accepting connections and allows up to ten seconds for
active requests to finish.

## Development workflow

1. Work on a feature branch scoped to an issue; Issue #1 uses `feat/project-foundation`.
2. Keep HTTP concerns in routes/controllers, future business rules in services,
   and future persistence in repositories. Do not add layers a feature does not need.
3. Add tests for externally observable behavior and failure cases.
4. Run `npm run typecheck`, `npm run build`, `npm run lint`, `npm test`, and
   `npm run format:check` before proposing changes.
5. Review the diff and document meaningful decisions in `docs/decisions/`.
6. Open a pull request referencing the issue when ready. The CI workflow runs the
   same checks on Node 24 for pushes and pull requests; no deployment is configured.

Vitest imports `app.ts`. Supertest manages a temporary HTTP server for each request,
so tests do not start `server.ts`, reserve port 3000, load `.env`, or need PostgreSQL.
Tests verify the exact health JSON and status, unknown routes, malformed/oversized
JSON, request log metadata, unexpected asynchronous errors, and port configuration.

## Learn the design

Read the [request lifecycle and component responsibilities](docs/architecture.md)
and the [initial architecture decision](docs/decisions/001-initial-architecture.md).
These explain the app/server split, middleware order, modular monolith trade-offs,
and the conditions for introducing durable queues and separate workers.

This foundation does not yet deliver notifications, authenticate callers, store
data, provide readiness checks for dependencies, or establish delivery guarantees.
The unresolved product decisions are listed in [requirements](docs/requirements.md#open-questions-requiring-approval).

## Reference documentation

- [Express error handling](https://expressjs.com/en/guide/error-handling/)
- [Node environment file flags](https://nodejs.org/docs/latest-v24.x/api/cli.html)
- [TypeScript module options](https://www.typescriptlang.org/tsconfig/module.html)
- [Vitest getting started](https://vitest.dev/guide/)
- [ESLint flat configuration](https://eslint.org/docs/latest/use/configure/configuration-files)
