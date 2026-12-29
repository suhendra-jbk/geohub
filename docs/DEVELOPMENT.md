# Development

## Local development

Two env files, both from `.env.example` and both ignored by git: **`.env.local`** for development on your machine, **`.env`** for the containers of staging and production (what `docker compose` reads on its own).

Everything runs in containers, so Docker is the only thing you need:

```sh
cp .env.example .env.local   # first time: APP_ENV=development, every secret, GEOHUB_ADMIN_PASSWORD
npm run dev                  # build and start; the same command again after API changes
npm run dev:watch            # hot reload for the web app; keep it running while you edit
npm run dev:logs             # follow the API and web logs
npm run dev:stop             # stop; the data stays in the volumes
```

Without npm: `docker compose --env-file .env.local up -d --build --wait`. Always pass `--env-file .env.local`, or compose reads `.env`, which is staging's or production's.

| Service | Container | Address | Port setting | Starts after |
|---|---|---|---|---|
| `db` | `<name>-db` | `localhost:5432` | `DB_PORT` | |
| `storage` | `<name>-storage` | <http://localhost:9000> | `STORAGE_PORT` | |
| `api` | `<name>-api` | <http://localhost:8080> | `API_PORT` | `db` and `storage` are healthy |
| `web` | `<name>-web` | <http://localhost:5173> | `WEB_PORT` | `api` is healthy: migrations are done |

- `web` is the Vite dev server. It passes `/api`, `/ogc` and `/health` on to `api`, so the browser needs one address only. Staging and production run the built app on Caddy instead, close these ports and put the HTTPS `proxy` in front, see [DEPLOYMENT.md](DEPLOYMENT.md).
- When `api` does not become healthy, `web` is not started: read `npm run dev:logs`.
- The first build of the API takes several minutes. `CARGO_PROFILE=ci` in `.env.local` builds faster and runs slower.
- Inside a container, `localhost` is the container itself. A data source in the development database uses the host `db`, one on your machine `host.docker.internal`.

**Hot reload for the web app:** keep `npm run dev:watch` running in a terminal. It copies every change in `apps/web` into the container, where Vite reloads it in the browser, and it rebuilds the container when `package-lock.json` changes. Without it, the container keeps the sources of the last `npm run dev`. The API has no hot reload: run `npm run dev` after changing Rust code.

**Trying the built app:** development has no service worker and no security headers (CSP), because Vite serves the sources. Offline use, installing the PWA and the CSP need the image that staging and production run: `docker build -t geohub-web-built apps/web`, or a [staging stack](DEPLOYMENT.md).

The compose project name (`COMPOSE_PROJECT_NAME`, default `geohub`) is the `<name>` of the containers and the volumes (`<name>_pgdata`, ...). To run two stacks on one machine, give each its own `COMPOSE_PROJECT_NAME`, ports and secrets (for example `geohub-dev` and `geohub-stg`, each with its own env file). Changing the name of an existing stack makes compose use new, empty volumes, so copy the data over first. For the end-to-end tests against a stack with another name, set `GEOHUB_E2E_API_CONTAINER` to its API container.

The images built here are `geohub/api:dev` and `geohub/web:dev`, and the app shows `dev` as its version: a version number always means a release. The root `package.json` only holds shortcuts (no dependencies, no version); the API is Rust and `apps/web` is the only JavaScript package, so there is no workspace tooling (pnpm, Turborepo) to configure. `npm run infra:up` starts `db` and `storage` only.

`APP_ENV=development` opens private hosts and plain http for trying external services; production stays closed, see [runtime modes](modules/runtime-modes.md).

## Testing

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace                                 # unit tests (policy, auth, SSRF, rate limit)

# end-to-end against a running stack
GEOHUB_E2E_URL=http://127.0.0.1:8080 GEOHUB_E2E_PASSWORD=... cargo test -p geohub-api --test e2e
# optional: also run the checks that need direct database access
GEOHUB_E2E_DB_URL=postgres://geohub:...@127.0.0.1:5432/geohub

cd apps/web && npm run typecheck && npm test && npm run build   # npm test: Vitest, mostly logic (sync, snapping, geometry), and the forms of GeoHub Field
cd apps/web && npm run format                          # Prettier, write; config in apps/web/.prettierrc
```

CI (`.github/workflows/ci.yml`) runs the Rust checks, the web tests and build, and the end-to-end tests on every pull request that changes more than Markdown or `docs/`. The **Changelog** check runs on every pull request.

Clippy rules live in `[workspace.lints]` in `Cargo.toml`, so `cargo clippy` in an editor uses the same rules as CI; format rules live in `rustfmt.toml` (rustfmt reads no other file).

The E2E tests verify: login/refresh/logout, sharing to teams, row+column policies
(REST **and** vector tile content), offline sync (create/update/conflict/denial),
feature history (per-snapshot policies, `as_of`, restore, stored conflicts),
anonymous access, read-only API keys, presigned upload/download to object storage,
the SSRF guard, and the audit log.

### Test data

Delete test data as soon as a test is done, so it does not fill the database and the object storage. This covers everything a test created: datasets, maps, apps, rasters, files, data sources, teams, users, API keys and unfinished uploads.

The one exception is the use-case data: the real, public OpenStreetMap datasets and what is built on them stay.

The E2E tests leave their users, teams and assets behind. Run them against a throwaway stack and remove it with its volumes afterwards, not against the development or staging stack:

```sh
export API_PORT=38080 DB_PORT=35432 STORAGE_PORT=39000   # free ports, next to the other stacks
export S3_PUBLIC_ENDPOINT=http://localhost:39000          # else the tests upload to the storage named in .env.local
docker compose --env-file .env.local -p geohub-e2e up -d --build --wait db storage api
GEOHUB_E2E_URL=http://127.0.0.1:38080 GEOHUB_E2E_PASSWORD=... cargo test -p geohub-api --test e2e
docker compose --env-file .env.local -p geohub-e2e down -v                     # removes only the geohub-e2e containers and volumes
```

For manual testing, delete what you created from the app (Catalogue, then members and teams) when you finish.

## Pull requests

A pull request adds an entry under `## [Unreleased]` in [CHANGELOG.md](../CHANGELOG.md), grouped as Added, Changed, Fixed or Removed, written for the people who use GeoHub. The **Changelog** check fails without one. A change that needs no entry (tooling, a refactor, tests, a docs-only edit) takes the `no-changelog` label instead; add the label and the check passes again. The release notes are built from the CHANGELOG, so an entry that is missing is a line missing from the release.

## Public URL

**Production must set `GEOHUB_PUBLIC_URL`** (e.g. `https://gis.example.com`). Without it the OGC API
(`/ogc`, including the OpenAPI `servers` URL) builds its links from the request's
`Host` and `X-Forwarded-Proto` headers, which a client controls; those responses
are sent `Cache-Control: private, no-cache` so they are never shared, but the
links are only trustworthy with a fixed public URL.

## Repository layout

```
apps/api        Rust API (axum) + SQL migrations + E2E tests
apps/ingest     File import reader (terrio, pure Rust): inspects and reads uploaded vector files
apps/web        React + Vite + PWA (Map Studio, Catalogue, Field, App Builder, Admin)
crates/policy   Pure authorization model (roles, sharing, row/column policies → parameterized SQL)
docs/           Architecture, modules, milestones, versioning, deployment
infra/          Placeholder CA bundle for image builds (EXTRA_CA_FILE overrides it)
scripts/        Maintenance scripts (version bump)
.github/        CI, Changelog check and Release workflows
```

## QGIS plugin

The QGIS plugin lives in its own repository, [`geohub-qgis`](https://github.com/suhendra0812/geohub-qgis), with its own version and release cycle (see its `docs/VERSIONING.md`). It talks to this API only: OGC API Features for reading, `/sync` for clone, edit and push, `/api/tiles` for large datasets, and the items API for publishing layers. It is released there as a zip (*Plugins > Manage and Install Plugins > Install from ZIP*); this repository does not build or serve it.

A change to one of those endpoints can break the plugin, so check its stated compatibility range before changing them, and note the change in the CHANGELOG. How the plugin is tested and what it supports is in [modules/ogc-qgis.md](modules/ogc-qgis.md).
