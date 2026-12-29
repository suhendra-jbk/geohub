# GeoHub

A self-hosted, open-source web GIS platform, inspired by ArcGIS Online: manage
and share spatial data, make maps, build apps and forms, and collect data in the
field, also offline.

| Component | Technology |
|---|---|
| API | Rust · axum · sqlx ([`apps/api`](apps/api)) |
| Access policy engine | Pure Rust, no I/O ([`crates/policy`](crates/policy)) |
| Web + PWA | React · Vite · MapLibre GL ([`apps/web`](apps/web)) |
| Database | PostgreSQL + PostGIS |
| Object storage | S3-compatible (default: RustFS) |

It runs on your own server with Docker Compose. Vector tiles are built directly by
PostGIS through the API, so no separate tile server is needed.

## Features

- **Access control**: roles, sharing with expiry, deny-by-default row and column policies, API keys, audit log
- **Catalogue and datasets**: one model for all content, hosted vector data, tiles, files
- **Map Studio**: layer styling, pop-ups, labels, expressions, editing, hosted rasters
- **Form Builder**: forms over a dataset, with conditions, required questions, photos and signatures
- **GeoHub Field**: offline PWA to collect data on a map or with forms alone, with GPS capture, photos and conflict detection
- **App Builder**: no-code apps and dashboards
- **Data in and out**: file import and export, scheduled imports from databases and services, OGC and QGIS
- **Sign-in and branding**: single sign-on, two-step verification, themes

What is there and what is not yet: [feature checklist](docs/FEATURES.md).

Details for each module are in the [documentation index](docs/README.md).
Terms used in GeoHub and their ArcGIS Online equivalents are in
[docs/NOMENCLATURE.md](docs/NOMENCLATURE.md).

## Quick start

```sh
git clone <geohub-url> geohub
cd geohub
cp .env.example .env.local   # set APP_ENV=development, change every secret, set GEOHUB_ADMIN_PASSWORD (≥12 characters)
npm run dev                  # builds and starts everything in Docker; the first build takes several minutes
```

- Web: <http://localhost:5173> (log in with `GEOHUB_ADMIN_USERNAME` / `GEOHUB_ADMIN_PASSWORD`)
- Field app: <http://localhost:5173/field> → "Install app" in the phone browser

The first admin and organization are created automatically **only** when the
database has no users yet. There are no built-in credentials in the image. Remove
`GEOHUB_ADMIN_PASSWORD` from `.env.local` after the first start.

To run everything in containers behind HTTPS (staging, production) see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md); for local development, testing and the
repository layout see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

[Index](docs/README.md) · [Features](docs/FEATURES.md) · [Architecture](docs/ARCHITECTURE.md) ·
[Development](docs/DEVELOPMENT.md) · [Nomenclature](docs/NOMENCLATURE.md) ·
[Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Versioning](docs/VERSIONING.md)
