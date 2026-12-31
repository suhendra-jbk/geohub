# Deployment

How GeoHub moves from a laptop to a server. For local work see [DEVELOPMENT.md](DEVELOPMENT.md); for what `APP_ENV` changes see [runtime modes](modules/runtime-modes.md).

## Environments

| | Development | Staging | Production |
|---|---|---|---|
| Where | a developer's machine | a separate host | the live host |
| `APP_ENV` | `development` | `production` | `production` |
| `GEOHUB_ENV_LABEL` (shown beside the logo) | empty: shows `DEV` | `STAGING` | empty: shows nothing |
| Images | built from source | released images | released images |
| Data | seed or throwaway | test data, or an anonymised copy | real |
| Updated by | the developer | a release candidate tag | a final release tag |

Staging runs in production mode on purpose: the network rules and the `Secure` cookie only apply there, so a feature that works only in development is caught before a release.

## Released images

Pushing a tag `vX.Y.Z` runs the Release workflow. After the GitHub Release is created it builds the API and web images and publishes them to GHCR:

```
ghcr.io/<owner>/geohub-api:X.Y.Z   (and :latest)
ghcr.io/<owner>/geohub-web:X.Y.Z   (and :latest)
```

Both carry the `org.opencontainers.image.version` label. GHCR packages start private: after the first publish, set each package to **Public** in its GitHub package settings (once), or log in on the server with a token that has `read:packages`. Public packages cost nothing.

Always pin a version on a server. Do not run `latest` in production.

## The front door

Staging and production run the containers with the same shape: `proxy` (Caddy) is the only service reachable from outside, `web` serves the static app and is internal, the API and the database publish no port.

```text
browser ──▶ proxy ──┬─ /api /ogc /health ─▶ api ─▶ db
 (80/443)           └─ everything else  ─▶ web (static files)
browser ──▶ proxy ──── s3 host ───────────▶ storage   (presigned uploads and downloads)
```

- `docker-compose.yml` alone is the development stack: it publishes every service on this machine, and `web` passes the API paths on to `api`.
- `docker-compose.prod.yml` closes those ports and adds `proxy`, which serves HTTPS on 80/443 for two hostnames, one for the app (`SITE_ADDRESS`) and one for the storage (`S3_SITE_ADDRESS`), because presigned URLs are signed for a host. Set `GEOHUB_PUBLIC_URL`, `S3_PUBLIC_ENDPOINT` and `CORS_ALLOWED_ORIGINS` to the matching `https://` URLs. Port 80 redirects to HTTPS. The storage host answers CORS (preflight, `PUT`, `GET`, `HEAD`) for the app origin only, because the bucket has no CORS rules of its own and the browser uploads from the app origin to the storage host.

Staging and production use the same two compose files and differ only in their env file:

| | Staging | Production |
|---|---|---|
| `SITE_ADDRESS` / `S3_SITE_ADDRESS` | `geohub.test` / `s3.geohub.test` | your domain / `s3.` + your domain |
| `PROXY_TLS` | `internal` (Caddy's own CA) | an email address: Let's Encrypt, automatic |
| `GEOHUB_EMBED_ORIGINS` | empty: any site may [embed](modules/embed.md) public maps and apps | the sites that may, separated by spaces, or `'none'` |
| Images | pulled, or built with `GEOHUB_PULL_POLICY=build` | pulled, pinned `APP_VERSION` |

**Staging on one machine (`*.test`).** `.test` names do not resolve and no public CA issues for them. Add `127.0.0.1 geohub.test s3.geohub.test` to the hosts file, and trust the root certificate that Caddy created: `docker cp <project>-proxy:/data/caddy/pki/authorities/local/root.crt .`, then import it into the system store (Firefox keeps its own). Keep the `proxy-data` volume: it holds that CA, and deleting it makes a new one.

**Behind a web server that is already there.** When another web server has ports 80 and 443 and serves other sites, GeoHub runs behind it. Set `PROXY_TLS=external` and `PROXY_HTTP_PORT` to a free port such as 8088, and add `-f docker-compose.behind-proxy.yml` to every `docker compose` command (the [script](#the-deployment-script) does so by itself). `proxy` then serves plain HTTP on `127.0.0.1` only, and the web server in front does HTTPS for both hostnames. With Caddy:

```text
gis.example.com, s3.gis.example.com {
	reverse_proxy 127.0.0.1:8088
}
```

Any other web server has to:

- pass the original `Host` on, because both sites share the port and presigned URLs are signed for the host;
- set `X-Forwarded-For` to the address of the visitor and drop what the visitor sent (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`). The sign-in limit and the audit log use it;
- set `X-Forwarded-Proto` to `https`;
- allow large uploads on the storage host (nginx: `client_max_body_size 0; proxy_request_buffering off;`).

**Production.** Point DNS for both names at the host, open 80 and 443, set `PROXY_TLS` to a contact email, and Caddy obtains and renews the certificates. There is nothing to run for renewal.

## The deployment script

On a Linux server (tested on Ubuntu 24.04), `deploy/geohub.sh` does what the sections below describe by hand. Without a command it shows a menu.

```sh
git clone https://github.com/suhendra-jbk/geohub.git /opt/geohub && cd /opt/geohub
sudo ./deploy/geohub.sh
```

| Command | What it does |
|---|---|
| `install [X.Y.Z]` | Checks memory, disk, Docker and ports, and offers to install Docker. Asks for the two hostnames, the certificate (Let's Encrypt, an internal CA, or a web server that is already there), the organization and the admin. Writes `.env` with random secrets, starts the newest release and waits until HTTPS answers. Shows the admin password once and removes it from `.env`. |
| `update [X.Y.Z]` | Shows the changes, pulls the images, makes a backup and starts the new version. When it does not come up, offers the old version with the data from the backup. |
| `check` | Looks at the server, the containers, both hostnames and the age of the last backup. Changes nothing. The exit code is 1 when something is wrong. |
| `backup` | Stops the API and the storage for a moment and saves the database, the files and `.env` in `backups/<date>-<time>/`. |
| `restore [folder]` | Replaces all data with a backup and runs the version of that backup. On a new server without `.env` it takes the settings from the backup too. |

- **Running it again is safe.** `install` keeps an existing `.env` and goes on where it stopped. It stops when there is a database but no `.env`, because new secrets would not open the old data.
- **Backups hold every secret.** Only their owner can read them. `restore` compares them with their checksums before it changes anything. Copy them off the host, and delete old ones yourself: the script never does.
- **Unattended:** `--yes` takes the default of every question, for example `backup --yes` in cron. `install --yes` takes its answers from environment variables, which the head of the script lists. `GEOHUB_BACKUP_DIR` sets another folder for backups.
- **The compose files follow the version.** The script checks out the tag of the version it runs, so do not edit tracked files on the server. Settings belong in `.env`.

## First install by hand

```sh
git clone <geohub-url> geohub && cd geohub
cp .env.example .env     # set every secret, APP_VERSION, SITE_ADDRESS, S3_SITE_ADDRESS, PROXY_TLS and the https URLs
```

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build
```

`docker-compose.prod.yml` needs Docker Compose 2.24 or newer. It replaces the two built images with the released ones and refuses to start when `APP_VERSION`, `SITE_ADDRESS`, `S3_SITE_ADDRESS` or `PROXY_TLS` is empty. Set `GEOHUB_REGISTRY` in `.env` to pull from a mirror instead of `ghcr.io/suhendra-jbk`, or from `ghcr.io/suhendra0812`, where 0.21.0 and older are. On a machine where no release has published images yet (a local staging), set `GEOHUB_PULL_POLICY=build` and run `up -d --build`.

## Updating

1. Read the version's section in [CHANGELOG.md](../CHANGELOG.md), especially anything about migrations.
2. Back up the database and the object storage (below).
3. Change `APP_VERSION` in `.env`, then run the same `pull` and `up -d --no-build` commands.
4. Check `GET /api/health` reports the new version and the sign-in works.

Migrations run when the API starts and are never edited after release, so an update moves the schema forward.

## Rolling back

Set `APP_VERSION` back to the previous version and run `up -d --no-build`. This is safe when the new version added no migration. A migration is not undone by an older image: restore the database backup taken before the update instead.

## Backups

Back up two things, and test a restore once before going live:

- **Database** (`pgdata` volume; the container is `<COMPOSE_PROJECT_NAME>-db`, `geohub-db` by default): `docker exec geohub-db pg_dump -U <user> -Fc <db> > geohub-$(date +%F).dump`
- **Object storage** (`objects` volume, the files, rasters and attachments): copy the volume or sync the bucket.

Keep copies off the host. Restoring the database alone leaves files out of step with it, so restore both from the same moment.

## Checklist before go-live

- `APP_ENV=production` and `GEOHUB_PUBLIC_URL` is `https://…`
- `JWT_SECRET` and `GEOHUB_SECRETS_KEY` are long random values, kept outside git
- `GEOHUB_ADMIN_PASSWORD` removed from `.env` after the first start
- Only `proxy` (80 and 443) publishes ports; the API, the database and the storage do not
- A backup exists and a restore was tried
