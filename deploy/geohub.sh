#!/usr/bin/env bash
# Installs and looks after GeoHub on a Linux server, with the released images and HTTPS in front
# (docker-compose.yml + docker-compose.prod.yml), or behind a web server that is already there
# (docker-compose.behind-proxy.yml). See docs/DEPLOYMENT.md.
#
#   ./deploy/geohub.sh                    menu
#   ./deploy/geohub.sh install [X.Y.Z]    check the server, ask, write .env, start
#   ./deploy/geohub.sh update [X.Y.Z]     back up, update, check; offers the way back when it fails
#   ./deploy/geohub.sh check              look at the server and GeoHub, change nothing
#   ./deploy/geohub.sh backup             database, files and .env from one moment
#   ./deploy/geohub.sh restore [folder]   put a backup back
#
# --yes answers every question with its default. The defaults of `install` can be given as environment
# variables: SITE_ADDRESS, S3_SITE_ADDRESS, PROXY_TLS, GEOHUB_ORG_NAME, GEOHUB_ADMIN_USERNAME,
# GEOHUB_ADMIN_EMAIL, and also COMPOSE_PROJECT_NAME, PROXY_HTTP_PORT, PROXY_HTTPS_PORT, GEOHUB_REGISTRY.
# GEOHUB_BACKUP_DIR sets where backups go (default: backups/ beside docker-compose.yml).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"
BACKUP_DIR="${GEOHUB_BACKUP_DIR:-$ROOT/backups}"
HELPER_IMAGE=caddy:2.10-alpine # already on the server for `proxy`; only its tar is used
MIN_COMPOSE=2.24.0
YES=0
PROBLEMS=0
BACKUP=''
UNFINISHED='' # the backup to go back to while an update runs
PAUSED=0 # 1 while api and storage are stopped for a backup

# --- Output and questions

if [ -t 1 ]; then R=$'\e[31m' G=$'\e[32m' Y=$'\e[33m' B=$'\e[1m' N=$'\e[0m'; else R='' G='' Y='' B='' N=''; fi
say() { printf '%s\n' "$*"; }
title() { printf '\n%s%s%s\n' "$B" "$*" "$N"; }
ok() { printf '  %sok%s     %s\n' "$G" "$N" "$*"; }
warn() { printf '  %snote%s   %s\n' "$Y" "$N" "$*"; }
bad() {
  printf '  %sfail%s   %s\n' "$R" "$N" "$*"
  PROBLEMS=$((PROBLEMS + 1))
}
die() {
  printf '\n%sStopped:%s %s\n' "$R" "$N" "$*" >&2
  exit 1
}

# ask VARIABLE "question" default check-function
ask() {
  local -n answer_ref="$1"
  local answer
  while true; do
    if [ "$YES" = 1 ]; then
      answer="$3"
    else
      read -r -p "$2${3:+ [$3]}: " answer || die "no answer. Run this in a terminal, or use --yes."
      answer="${answer:-$3}"
    fi
    if "$4" "$answer"; then
      # shellcheck disable=SC2034 # a reference to the caller's variable
      answer_ref="$answer"
      return
    fi
    [ "$YES" = 0 ] || die "the answer to \"$2\" is empty or not valid."
  done
}

confirm() { # question, default y or n
  local answer hint='y/N'
  [ "$2" = y ] && hint='Y/n'
  [ "$YES" = 0 ] || return 0
  read -r -p "$1 [$hint] " answer || die "no answer. Run this in a terminal, or use --yes."
  [[ "${answer:-$2}" =~ ^[Yy] ]]
}

is_host() { [[ "$1" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$ ]] || { say "  Enter a domain name in lower case without https://, e.g. gis.example.com"; false; }; }
is_email() { [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+$ ]] || { say "  Enter a complete email address."; false; }; }
is_username() { [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{2,49}$ ]] || { say "  3 to 50 characters: lower case letters, digits, dots, - or _"; false; }; }
is_name() { [[ "$1" =~ [A-Za-z0-9] && ! "$1" =~ [\'\"\\\$] ]] || { say "  Enter a name without quotes, \\ or \$. It can be changed later in the app."; false; }; }
is_tls_choice() {
  [[ "$1" =~ ^[123]$ ]] || { say "  Choose 1, 2 or 3."; return 1; }
  [ "$1" = 3 ] || ! web_ports_used || { say "  Port 80 or 443 is used by another program. Stop it first, or choose 3."; return 1; }
}
is_free_port() {
  [[ "$1" =~ ^[0-9]{4,5}$ ]] && [ "$1" -ge 1024 ] && [ "$1" -le 65535 ] || { say "  Enter a number from 1024 to 65535."; return 1; }
  ! port_used "$1" || { say "  Port $1 is used by another program."; return 1; }
}

# --- .env, versions, compose

env_get() { sed -n "s/^$1=//p" "${2:-$ENV_FILE}" | tail -n 1 | sed "s/^'\(.*\)'\$/\1/"; }

env_set() { # name, value, file: replaces the line in place, or adds it
  local file="${3:-$ENV_FILE}" value="$2" tmp
  [[ "$value" =~ ^[A-Za-z0-9._:/@+=-]*$ ]] || value="'$value'"
  tmp="$(mktemp "$file.XXXXXX")" # mode 600
  KEY="$1" VALUE="$value" awk '
    index($0, ENVIRON["KEY"] "=") == 1 { if (!done) print ENVIRON["KEY"] "=" ENVIRON["VALUE"]; done = 1; next }
    { print }
    END { if (!done) print ENVIRON["KEY"] "=" ENVIRON["VALUE"] }' "$file" >"$tmp"
  mv "$tmp" "$file"
}

secret() { openssl rand -hex "$1"; }
version_ge() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }
is_version() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; }
repo() { git -c safe.directory="$ROOT" -c advice.detachedHead=false -C "$ROOT" "$@"; }

latest_version() {
  repo tag -l 'v*' | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' | sort -V | tail -n 1
}

fetch_versions() {
  local url https
  repo fetch --quiet --tags origin </dev/null && return 0
  url="$(repo remote get-url origin)"
  # git@host:owner/repo.git and ssh://git@host/owner/repo.git
  https="$(printf '%s' "$url" | sed -nE 's#^(ssh://)?[^@/]+@([^:/]+)(:[0-9]+/|[:/])(.+)$#https://\2/\4#p')"
  [ -n "$https" ] || die "cannot get the list of versions from $url (see the message above). Check the network of the server."
  say
  say "GeoHub was cloned over SSH, which needs a key of the user that runs this script: $(id -un)."
  say "With sudo that is root, not you. A public repository needs no key over HTTPS. To switch:"
  say
  say "  git -C $ROOT remote set-url origin $https"
  die "cannot get the list of versions from $url. Nothing was changed."
}

# The compose files belong to a version, so they move with it. Versions before this script stay on the
# files that are here: their tag would remove the script itself.
use_files_of() {
  repo cat-file -e "v$1:deploy/geohub.sh" 2>/dev/null || return 0
  [ "$(repo rev-parse HEAD)" != "$(repo rev-parse "v$1^{commit}")" ] || return 0
  [ -z "$(repo status --porcelain --untracked-files=no)" ] ||
    die "files of GeoHub were changed in $ROOT (see: git status). Keep or undo those changes first."
  repo checkout --quiet "v$1"
}
back_to_files() { [ "$(repo rev-parse HEAD)" = "$1" ] || repo checkout --quiet "$1"; }

# A released image never changes, so one that is here is not looked up again: starting works without the registry.
compose() {
  local files=(-f "$ROOT/docker-compose.yml" -f "$ROOT/docker-compose.prod.yml")
  ! is_behind_proxy || files+=(-f "$ROOT/docker-compose.behind-proxy.yml")
  GEOHUB_PULL_POLICY=missing docker compose --project-directory "$ROOT" --env-file "$ENV_FILE" "${files[@]}" "$@"
}
is_behind_proxy() { [ "$(env_get PROXY_TLS)" = external ]; }
project() {
  local name
  name="$(env_get COMPOSE_PROJECT_NAME)"
  printf '%s' "${name:-geohub}"
}
in_db() { compose exec -T db "$@"; } # reads stdin: give it </dev/null when it needs none
is_running() { [ -n "$(compose ps --status running --quiet api 2>/dev/null)" ]; }
need_install() { [ -f "$ENV_FILE" ] || die "GeoHub is not installed here. Run: $0 install"; }

# --- Checks

docker_state() {
  command -v docker >/dev/null 2>&1 || { echo missing; return; }
  local out
  if ! out="$(docker info 2>&1)"; then
    case "$out" in *"permission denied"*) echo denied ;; *) echo stopped ;; esac
    return
  fi
  docker compose version >/dev/null 2>&1 && echo ok || echo no-compose
}

check_server() {
  title "Checking the server"
  local tool missing='' kb gb version
  [ "$(uname -s)" = Linux ] && ok "Operating system: Linux" || bad "This script is for a Linux server, not $(uname -s)."

  for tool in git curl openssl tar awk; do command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"; done
  [ -z "$missing" ] && ok "The tools it needs are here" || bad "Install these first:$missing (Ubuntu/Debian: sudo apt-get install -y$missing)"

  kb="$(awk '/^MemTotal/ { print $2 }' /proc/meminfo 2>/dev/null || true)"
  gb=$(((${kb:-0} + 524288) / 1048576))
  if [ "$gb" -ge 4 ]; then ok "Memory: $gb GB"
  elif [ "$gb" -ge 2 ]; then warn "Memory: $gb GB. 4 GB or more is recommended; large file imports may fail."
  else bad "Memory: $gb GB. At least 2 GB is needed, 4 GB recommended."; fi

  kb="$(df -Pk "$ROOT" | awk 'NR == 2 { print $4 }')"
  gb=$((kb / 1048576))
  if [ "$gb" -ge 20 ]; then ok "Free disk: $gb GB"
  elif [ "$gb" -ge 5 ]; then warn "Free disk: $gb GB. 20 GB or more is recommended for data and backups."
  else bad "Free disk: $gb GB. At least 5 GB is needed."; fi

  case "$(docker_state)" in
    ok)
      version="$(docker compose version --short)"
      if version_ge "${version#v}" "$MIN_COMPOSE"; then ok "Docker is running, Compose ${version#v}"
      else bad "Docker Compose ${version#v} is too old. $MIN_COMPOSE or newer is needed."; fi
      ;;
    missing) bad "Docker is not installed: https://docs.docker.com/engine/install/" ;;
    denied) bad "This user may not use Docker. Run it with sudo." ;;
    no-compose) bad "Docker Compose is not installed (package docker-compose-plugin)." ;;
    *) bad "Docker is not running. Try: sudo systemctl start docker" ;;
  esac
}

port_used() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

web_ports() {
  if [ "${PROXY_TLS:-}" = external ]; then echo 80 443; else echo "${PROXY_HTTP_PORT:-80}" "${PROXY_HTTPS_PORT:-443}"; fi
}
web_ports_used() {
  local port
  for port in $(web_ports); do ! port_used "$port" || return 0; done
  return 1
}
check_ports() {
  local port
  for port in $(web_ports); do
    if port_used "$port"; then warn "Port $port is used by another program. If that is a web server, GeoHub can run behind it."; else ok "Port $port is free"; fi
  done
}

resolve() { getent ahostsv4 "$1" 2>/dev/null | awk '{ print $1; exit }' || true; }

check_dns() {
  local host ip missing=0
  for host in "$@"; do
    ip="$(resolve "$host")"
    if [ -z "$ip" ]; then
      warn "$host does not point to any address yet."
      missing=1
    elif [[ " $(hostname -I 2>/dev/null) 127.0.0.1 " == *" $ip "* ]]; then ok "$host points to this server ($ip)"
    else warn "$host points to $ip. Make sure that is the public address of this server."; fi
  done
  return "$missing"
}

# Asks the proxy on this machine, so it works before DNS and behind NAT. A certificate of Caddy's own CA
# is not known to curl; one of Let's Encrypt has to be valid.
fetch_https() {
  local host="$1" path="$2" port options=(--silent --show-error --max-time 15)
  port="$(env_get PROXY_HTTPS_PORT)"
  port="${port:-443}"
  [ "$(env_get PROXY_TLS)" != internal ] || options+=(--insecure)
  curl "${options[@]}" --noproxy '*' --resolve "$host:$port:127.0.0.1" "${@:3}" "https://$host:$port$path"
}

# GeoHub itself, without the web server in front when there is one.
fetch_geohub() {
  if is_behind_proxy; then
    curl --silent --show-error --max-time 15 --noproxy '*' --header "Host: $1" "${@:3}" "http://127.0.0.1:$(env_get PROXY_HTTP_PORT)$2"
  else fetch_https "$@"; fi
}

served_version() { # fetch_geohub or fetch_https
  "${1:-fetch_geohub}" "$(env_get SITE_ADDRESS)" /api/health --fail 2>/dev/null |
    sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true
}

wait_for_version() { # version, seconds, fetch_geohub or fetch_https
  local end=$((SECONDS + $2))
  while [ "$SECONDS" -lt "$end" ]; do
    [ "$(served_version "${3:-fetch_geohub}")" != "$1" ] || return 0
    sleep 3
  done
  return 1
}

check_app() {
  local service state version expected code newest
  title "Checking GeoHub"
  for service in db storage api web proxy; do
    state="$(compose ps --all --format '{{.State}} {{.Health}}' "$service" 2>/dev/null || true)"
    case "$state" in
      "running healthy" | "running ") ok "$service is running" ;;
      '') bad "$service does not exist" ;;
      *) bad "$service: $state (see: docker logs $(project)-$service)" ;;
    esac
  done

  expected="$(env_get APP_VERSION)"
  if is_behind_proxy; then
    if [ -n "$(served_version)" ]; then ok "GeoHub answers on 127.0.0.1:$(env_get PROXY_HTTP_PORT), for the web server in front"
    else bad "GeoHub does not answer on 127.0.0.1:$(env_get PROXY_HTTP_PORT)."; fi
  fi
  version="$(served_version fetch_https)"
  if [ "$version" = "$expected" ]; then ok "https://$(env_get SITE_ADDRESS) answers, version $version"
  elif [ -n "$version" ]; then bad "Version $version is running, but .env says $expected."
  else bad "https://$(env_get SITE_ADDRESS) does not answer: $(fetch_https "$(env_get SITE_ADDRESS)" /api/health 2>&1 >/dev/null | head -n 1)"; fi

  if code="$(fetch_https "$(env_get S3_SITE_ADDRESS)" / --output /dev/null --write-out '%{http_code}' 2>/dev/null)" && [ "$code" -lt 500 ]; then
    ok "https://$(env_get S3_SITE_ADDRESS) answers (file storage)"
  else bad "https://$(env_get S3_SITE_ADDRESS) does not answer. Uploads and downloads will not work."; fi

  check_dns "$(env_get SITE_ADDRESS)" "$(env_get S3_SITE_ADDRESS)" || true
  [ -z "$(env_get GEOHUB_ADMIN_PASSWORD)" ] || warn "The first admin password is still in .env. Clear it once you have stored it."

  newest="$(list_backups | tail -n 1)"
  if [ -z "$newest" ]; then warn "There is no backup in $BACKUP_DIR yet. Make one with: $0 backup"
  elif [ -n "$(find "$BACKUP_DIR/$newest" -maxdepth 0 -mtime +7)" ]; then warn "The last backup is more than 7 days old: $newest"
  else ok "Last backup: $newest"; fi
}

cmd_check() {
  check_server
  if [ -f "$ENV_FILE" ] && [ "$(docker_state)" = ok ]; then check_app
  elif [ ! -f "$ENV_FILE" ]; then check_ports; fi
  say
  [ "$PROBLEMS" = 0 ] || die "problems to fix, listed above: $PROBLEMS."
  say "All good."
}

# --- Install

install_docker() {
  [ "$(docker_state)" = missing ] || return 0
  say
  say "Docker is not installed. Its official installer can be downloaded from https://get.docker.com and run now."
  confirm "Install Docker?" y || return 0
  [ "$(id -u)" = 0 ] || die "installing Docker needs root. Run again: sudo $0 install"
  local script
  script="$(mktemp)"
  curl -fsSL https://get.docker.com -o "$script" || die "the Docker installer cannot be downloaded."
  sh "$script" </dev/null || die "Docker could not be installed (see the messages above)."
  rm -f "$script"
  if command -v systemctl >/dev/null 2>&1; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
}

write_env() {
  local site s3 tls choice port org username email slug tmp name
  title "Settings"
  say "Press Enter to take the value in brackets."
  ask site "Domain of the app, e.g. gis.example.com" "${SITE_ADDRESS:-}" is_host
  ask s3 "Domain of the file storage" "${S3_SITE_ADDRESS:-s3.$site}" is_host
  while [ "$s3" = "$site" ]; do
    [ "$YES" = 0 ] || die "the two domains must differ."
    say "  The two domains must differ."
    ask s3 "Domain of the file storage" "s3.$site" is_host
  done
  say "HTTPS certificate:"
  say "  1) Let's Encrypt: automatic. Needs a public domain, and ports 80 and 443 open to the internet"
  say "  2) Internal CA: for a local network. Its certificate has to be installed on every device"
  say "  3) A web server that already runs here (Caddy, nginx) does HTTPS, and passes both domains on to GeoHub"
  choice=1
  ! web_ports_used || choice=3
  case "${PROXY_TLS:-}" in internal) choice=2 ;; external) choice=3 ;; ?*) choice=1 ;; esac
  ask choice "Choice" "$choice" is_tls_choice
  case "$choice" in
    1)
      tls="${PROXY_TLS:-}"
      [[ "$tls" == *@* ]] || tls=''
      ask tls "Email for Let's Encrypt" "$tls" is_email
      ;;
    2) tls=internal ;;
    3)
      tls=external
      port="${PROXY_HTTP_PORT:-8088}"
      while [ -z "${PROXY_HTTP_PORT:-}" ] && port_used "$port"; do port=$((port + 1)); done
      ask port "Port for GeoHub, reachable on this server only" "$port" is_free_port
      ;;
  esac
  ask org "Name of the organization" "${GEOHUB_ORG_NAME:-}" is_name
  ask username "Admin user name" "${GEOHUB_ADMIN_USERNAME:-admin}" is_username
  email="${GEOHUB_ADMIN_EMAIL:-}"
  [[ "$tls" != *@* ]] || email="${email:-$tls}"
  ask email "Admin email" "$email" is_email

  title "Checking the domains"
  while ! check_dns "$site" "$s3"; do
    say "Create a DNS record (A) for these domains with the address of this server."
    [ "$tls" != internal ] || say "On a local network, the hosts file of each device works too."
    [ "$YES" = 0 ] || break
    confirm "Check again? (n = go on without waiting)" y || break
  done

  title "Summary"
  say "  Version       : $VERSION"
  say "  App           : https://$site"
  say "  File storage  : https://$s3"
  case "$tls" in
    internal) say "  Certificate   : internal CA" ;;
    external) say "  Certificate   : from the web server in front, which reaches GeoHub on 127.0.0.1:$port" ;;
    *) say "  Certificate   : Let's Encrypt ($tls)" ;;
  esac
  say "  Organization  : $org"
  say "  Admin         : $username ($email)"
  confirm "Continue?" n || die "cancelled. Nothing was installed."

  slug="$(printf '%s' "$org" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-40)"
  [ "${#slug}" -ge 2 ] || slug=geohub
  tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  cat "$ROOT/.env.example" >"$tmp"
  env_set APP_ENV production "$tmp"
  env_set APP_VERSION "$VERSION" "$tmp"
  env_set COMPOSE_PROJECT_NAME "${COMPOSE_PROJECT_NAME:-geohub}" "$tmp"
  env_set POSTGRES_PASSWORD "$(secret 24)" "$tmp"
  env_set JWT_SECRET "$(secret 48)" "$tmp"
  env_set GEOHUB_SECRETS_KEY "$(openssl rand -base64 32)" "$tmp"
  env_set S3_ACCESS_KEY "geohub$(secret 6)" "$tmp"
  env_set S3_SECRET_KEY "$(secret 24)" "$tmp"
  env_set SITE_ADDRESS "$site" "$tmp"
  env_set S3_SITE_ADDRESS "$s3" "$tmp"
  env_set PROXY_TLS "$tls" "$tmp"
  env_set GEOHUB_PUBLIC_URL "https://$site" "$tmp"
  env_set S3_PUBLIC_ENDPOINT "https://$s3" "$tmp"
  env_set CORS_ALLOWED_ORIGINS "https://$site" "$tmp"
  env_set GEOHUB_ORG_SLUG "$slug" "$tmp"
  env_set GEOHUB_ORG_NAME "$org" "$tmp"
  env_set GEOHUB_ADMIN_USERNAME "$username" "$tmp"
  env_set GEOHUB_ADMIN_EMAIL "$email" "$tmp"
  env_set GEOHUB_ADMIN_PASSWORD "$(secret 10)" "$tmp"
  for name in PROXY_HTTP_PORT PROXY_HTTPS_PORT GEOHUB_REGISTRY; do
    [ -z "${!name:-}" ] || env_set "$name" "${!name}" "$tmp"
  done
  [ "$tls" != external ] || env_set PROXY_HTTP_PORT "$port" "$tmp"
  mv "$tmp" "$ENV_FILE"
  ok ".env written with random secrets, readable by its owner only"
}

pull_images() { # version: before anything is stopped or changed
  title "Downloading the images of version $1"
  APP_VERSION="$1" compose pull --quiet </dev/null
}

save_root_ca() {
  [ "$(env_get PROXY_TLS)" = internal ] || return 0
  compose cp proxy:/data/caddy/pki/authorities/local/root.crt "$ROOT/geohub-root-ca.crt" >/dev/null 2>&1 || return 0
  say "The certificate of the internal CA is in $ROOT/geohub-root-ca.crt."
  say "Install it on every device that opens GeoHub, or the browser shows a warning."
}

# The web server in front serves other sites too, so its settings are left to its owner.
connect_web_server() { # version
  is_behind_proxy || return 0
  title "Connect the web server"
  say "GeoHub is running on 127.0.0.1:$(env_get PROXY_HTTP_PORT). With Caddy, add this to /etc/caddy/Caddyfile:"
  say
  say "$(env_get SITE_ADDRESS), $(env_get S3_SITE_ADDRESS) {"
  say "	reverse_proxy 127.0.0.1:$(env_get PROXY_HTTP_PORT)"
  say "}"
  say
  say "Then check and load it:"
  say "  sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy"
  say "For nginx, see docs/DEPLOYMENT.md."
  say
  while [ "$YES" = 0 ] && confirm "Added? Check https://$(env_get SITE_ADDRESS) now? (n = do it later)" y; do
    say "Waiting for an answer (up to 1 minute while the certificate is made)..."
    if wait_for_version "$1" 60 fetch_https; then
      ok "https://$(env_get SITE_ADDRESS) answers"
      return 0
    fi
    warn "No answer yet: $(fetch_https "$(env_get SITE_ADDRESS)" /api/health 2>&1 | head -c 200 | tr '\n' ' ')"
  done
  say "Once the web server is set up, check it with: $0 check"
}

cmd_install() {
  local project_name password
  VERSION="${1:-}"
  if [ -f "$ENV_FILE" ] && [ "$(docker_state)" = ok ] && is_running && [ -z "$(env_get GEOHUB_ADMIN_PASSWORD)" ]; then
    say "GeoHub is already installed here, version $(env_get APP_VERSION). Use: $0 update"
    return
  fi
  install_docker
  check_server
  if [ ! -f "$ENV_FILE" ]; then
    # The database keeps the password it was made with, so new secrets would lock GeoHub out of old data.
    project_name="${COMPOSE_PROJECT_NAME:-geohub}"
    ! docker volume inspect "${project_name}_pgdata" >/dev/null 2>&1 ||
      die "there is GeoHub data (volume ${project_name}_pgdata) without its .env. Put the old .env back at $ENV_FILE first."
    check_ports
  fi
  [ "$PROBLEMS" = 0 ] || die "problems to fix, listed above: $PROBLEMS. Nothing was changed."

  if [ -f "$ENV_FILE" ]; then
    VERSION="$(env_get APP_VERSION)"
    is_version "$VERSION" || die "APP_VERSION in .env is empty or not valid. Set it to a released version, e.g. $(latest_version)."
    say
    say "Using the existing .env (version $VERSION) as it is."
  else
    fetch_versions
    VERSION="${VERSION:-$(latest_version)}"
    is_version "$VERSION" || die "the version must look like X.Y.Z."
    repo rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null || die "there is no version $VERSION."
    use_files_of "$VERSION" # .env.example belongs to the version too
    write_env
  fi

  use_files_of "$VERSION"
  pull_images "$VERSION" || die "the images cannot be downloaded. Check the network and run again: $0 install"
  title "Starting GeoHub"
  compose up -d --no-build --wait </dev/null || {
    compose logs --tail 20 api >&2 || true
    die "GeoHub could not be started. Fix the cause and run again: $0 install"
  }
  if is_behind_proxy; then say "Waiting for GeoHub to answer..."
  else say "Waiting for https://$(env_get SITE_ADDRESS) to answer (up to 5 minutes while the certificate is made)..."; fi
  if ! wait_for_version "$VERSION" 300; then
    check_app
    ! is_behind_proxy || die "GeoHub does not answer. See: docker logs $(project)-proxy"
    die "GeoHub is running, but HTTPS does not answer yet. The usual cause is DNS, or ports 80 and 443 that are closed. Fix that and run again: $0 install"
  fi

  connect_web_server "$VERSION"
  title "GeoHub is ready: https://$(env_get SITE_ADDRESS)"
  save_root_ca
  password="$(env_get GEOHUB_ADMIN_PASSWORD)"
  if [ -n "$password" ]; then
    say
    say "  User name : $(env_get GEOHUB_ADMIN_USERNAME)"
    say "  Password  : $password"
    say
    say "Store it now: this password is shown only once. Change it after the first sign-in."
    if [ "$YES" = 0 ]; then read -r -p "Press Enter once it is stored... " _ || true; fi
    env_set GEOHUB_ADMIN_PASSWORD ''
    compose up -d --no-build --wait api </dev/null >/dev/null 2>&1 || die "the API did not start again. Check with: $0 check"
    ok "The admin password is removed from .env"
  fi
  say "Keep a copy of .env in a safe place off this server. Back up regularly: $0 backup"
}

# --- Backup and restore

list_backups() { # finished backups, oldest first
  [ -d "$BACKUP_DIR" ] || return 0
  find "$BACKUP_DIR" -mindepth 2 -maxdepth 2 -name info -printf '%h\n' | sed 's|.*/||' | sort
}

helper() { # tar or sh on the files of the object storage
  local volume_mode="$1" entry="$2"
  shift 2
  docker run --rm --interactive --network none --volume "$(project)_objects:/data$volume_mode" --entrypoint "$entry" "$HELPER_IMAGE" "$@"
}

resume() {
  [ -z "$UNFINISHED" ] || say "The update is not finished. To go back to how it was: $0 restore $UNFINISHED"
  [ "$PAUSED" = 1 ] || return 0
  compose up -d --no-build --no-recreate --wait storage api </dev/null >/dev/null 2>&1 || warn "GeoHub is not running again yet. Check with: $0 check"
  PAUSED=0
}

make_backup() { # sets BACKUP; leaves api and storage stopped (PAUSED=1)
  local name part db user need free
  user="$(env_get POSTGRES_USER)"
  db="$(env_get POSTGRES_DB)"
  need="$(helper :ro du -sk /data </dev/null | awk '{ print $1 }')"
  need=$((need + $(in_db psql -U "$user" -d "$db" -Atc 'SELECT pg_database_size(current_database()) / 1024' </dev/null) + 1048576))
  (umask 077 && mkdir -p "$BACKUP_DIR")
  free="$(df -Pk "$BACKUP_DIR" | awk 'NR == 2 { print $4 }')"
  [ "$free" -gt "$need" ] || die "not enough disk for a backup: it needs about $((need / 1048576 + 1)) GB, and $((free / 1048576)) GB is free in $BACKUP_DIR."

  name="$(date +%Y%m%d-%H%M%S)"
  part="$BACKUP_DIR/$name.partial"
  (umask 077 && mkdir "$part")
  say "GeoHub stops for a moment, so that the database and the files match..."
  # Browsers upload straight to the storage, so it stops as well.
  PAUSED=1
  compose stop api storage </dev/null >/dev/null 2>&1 || die "GeoHub could not be stopped for the backup."
  (
    umask 077
    in_db pg_dump -U "$user" -Fc "$db" </dev/null >"$part/db.dump" &&
      helper :ro tar -C /data -cf - . </dev/null >"$part/objects.tar" &&
      cp "$ENV_FILE" "$part/env" &&
      cd "$part" && sha256sum db.dump objects.tar env >SHA256SUMS
  ) || die "the backup failed. Its incomplete files are in $part"
  check_backup "$part" || die "the backup cannot be read back: $part"
  (umask 077 && printf 'version=%s\ncreated=%s\n' "$(env_get APP_VERSION)" "$(date -Iseconds)" >"$part/info")
  BACKUP="$BACKUP_DIR/$name"
  mv "$part" "$BACKUP"
  ok "Backup $BACKUP ($(du -sh "$BACKUP" | awk '{ print $1 }'))"
}

# The checksums find a cut-off or damaged copy: tar does not always notice that the end is missing.
check_backup() {
  [ -s "$1/SHA256SUMS" ] && (cd "$1" && sha256sum --check --status SHA256SUMS) 2>/dev/null && tar -tf "$1/objects.tar" >/dev/null 2>&1 || return 1
  docker run --rm --interactive --network none --entrypoint pg_restore "$(db_image)" --list <"$1/db.dump" >/dev/null 2>&1
}
db_image() { compose config --images db | sed -n 1p; }

cmd_backup() {
  need_install
  is_running || die "GeoHub is not running. Check with: $0 check"
  title "Backup"
  make_backup
  resume
  say "This folder holds all data and secrets. Copy it to a safe place off this server."
}

# Puts a backup back and runs its version. The new database is filled beside the old one and only then
# takes its place, so a broken dump leaves the old one as it was.
restore_from() {
  local from="$1" version user db
  version="$(env_get version "$from/info")"
  is_version "$version" || die "the backup $from has no valid version."
  check_backup "$from" || die "the backup $from is damaged or incomplete. The current data was not changed."
  use_files_of "$version"
  APP_VERSION="$version" compose pull --quiet --policy missing </dev/null || die "the images of version $version cannot be downloaded. The current data was not changed."

  PAUSED=0 # from here on, only a finished restore may start the API again
  APP_VERSION="$version" compose stop api storage </dev/null >/dev/null 2>&1 || true
  env_set APP_VERSION "$version"
  # Stored credentials are sealed with this key.
  env_set GEOHUB_SECRETS_KEY "$(env_get GEOHUB_SECRETS_KEY "$from/env")"
  compose up -d --no-build --wait db </dev/null >/dev/null 2>&1 || die "the database could not be started. See: docker logs $(project)-db"
  user="$(env_get POSTGRES_USER)"
  db="$(env_get POSTGRES_DB)"
  say "Restoring the database..."
  in_db dropdb -U "$user" --if-exists --force "${db}_restore" </dev/null >/dev/null 2>&1
  in_db createdb -U "$user" -T template0 "${db}_restore" </dev/null
  in_db pg_restore -U "$user" -d "${db}_restore" --no-owner --exit-on-error <"$from/db.dump" ||
    die "the database of the backup could not be restored. The current database was not replaced. GeoHub is stopped; run restore again."
  in_db dropdb -U "$user" --if-exists --force "$db" </dev/null
  in_db psql -U "$user" -d postgres -qc "ALTER DATABASE \"${db}_restore\" RENAME TO \"$db\"" </dev/null
  say "Restoring the files..."
  compose up --no-start --no-build storage </dev/null >/dev/null 2>&1 # makes the volume on a new server
  helper '' sh -c 'find /data -mindepth 1 -delete && tar -C /data -xf -' <"$from/objects.tar" ||
    die "the files could not be restored. GeoHub is stopped; run restore again with the same folder."
  compose up -d --no-build --wait </dev/null || die "GeoHub $version could not be started. See: docker logs $(project)-api"
  wait_for_version "$version" 300 || die "the data is restored, but GeoHub does not answer yet. Check with: $0 check"
  ok "GeoHub is running again with version $version and the data from $from"
}

cmd_restore() {
  local from="${1:-}" names answer site new=0
  if [ -z "$from" ]; then
    [ "$YES" = 0 ] || die "name the folder of the backup: $0 restore <folder>"
    mapfile -t names < <(list_backups)
    [ "${#names[@]}" -gt 0 ] || die "there is no backup in $BACKUP_DIR."
    title "Available backups"
    select from in "${names[@]}"; do [ -z "$from" ] || break; done
    [ -n "$from" ] || die "cancelled."
  fi
  [ -d "$from" ] || from="$BACKUP_DIR/$from"
  [ -f "$from/info" ] || die "backup not found: $from"
  from="$(cd "$from" && pwd)"
  check_server
  [ "$PROBLEMS" = 0 ] || die "problems to fix, listed above: $PROBLEMS. Nothing was changed."

  if [ ! -f "$ENV_FILE" ]; then
    new=1
    site="$(env_get COMPOSE_PROJECT_NAME "$from/env")"
    ! docker volume inspect "${site:-geohub}_pgdata" >/dev/null 2>&1 || die "there is GeoHub data on this server, but no .env. Put that .env back first, so that the data is not overwritten by accident."
  fi
  site="$(env_get SITE_ADDRESS "$from/env")"
  [ "$new" = 1 ] || site="$(env_get SITE_ADDRESS)"
  title "Restoring a backup"
  say "  Backup  : $from"
  say "  Version : $(env_get version "$from/info"), made $(env_get created "$from/info")"
  if [ "$new" = 1 ]; then say "  This server has no GeoHub yet: the settings come from the backup."
  else say "  All current data of https://$site is REPLACED by the backup."; fi
  if [ "$YES" = 0 ]; then
    read -r -p "Type $site to continue: " answer || true
    [ "${answer:-}" = "$site" ] || die "cancelled. Nothing was changed."
  fi
  if [ "$new" = 1 ]; then (umask 077 && cp "$from/env" "$ENV_FILE")
  elif is_running && confirm "Back up the current data first?" y; then
    check_backup "$from" || die "the backup $from is damaged or incomplete. Nothing was changed." # before stopping anything
    make_backup
  fi
  restore_from "$from"
  save_root_ca
}

# --- Update

show_changes() { # from (not included), to (included)
  repo show "v$2:CHANGELOG.md" | awk -v from="$1" -v to="$2" '
    /^\[[^]]+\]: / { exit }
    /^## \[/ { v = $2; gsub(/[][]/, "", v); if (v == from) exit; if (v == to) on = 1 }
    on { print }'
}

cmd_update() {
  local from to="${1:-}" old_ref
  need_install
  [ "$(docker_state)" = ok ] || die "Docker cannot be used. Check with: $0 check"
  is_running || die "GeoHub is not running. Check with: $0 check"
  from="$(env_get APP_VERSION)"
  is_version "$from" || die "APP_VERSION in .env is not valid: $from"
  fetch_versions
  to="${to:-$(latest_version)}"
  is_version "$to" || die "the version must look like X.Y.Z."
  repo rev-parse -q --verify "refs/tags/v$to" >/dev/null || die "there is no version $to."
  if [ "$to" = "$from" ]; then
    say "GeoHub already runs version $from."
    return
  fi
  version_ge "$to" "$from" || die "$to is older than $from. To go back to an old version, use its backup: $0 restore"

  title "Changes from $from to $to"
  show_changes "$from" "$to"
  confirm "Back up, then update from $from to $to? GeoHub stops for a few minutes." n || die "cancelled. Nothing was changed."

  old_ref="$(repo rev-parse HEAD)"
  use_files_of "$to"
  if ! pull_images "$to"; then
    back_to_files "$old_ref"
    die "the images of version $to cannot be downloaded. GeoHub keeps running with version $from."
  fi
  title "Backup"
  # Stops and dumps the old version, with the settings in .env that still name it.
  make_backup
  PAUSED=0
  UNFINISHED="$BACKUP"

  title "Updating to $to"
  env_set APP_VERSION "$to"
  if compose up -d --no-build --wait </dev/null && wait_for_version "$to" 120; then
    UNFINISHED=''
    title "GeoHub is now version $to"
    say "The backup from before the update is in $BACKUP. Delete it yourself when you no longer need it."
    return
  fi

  say
  compose logs --no-log-prefix --tail 20 api >&2 || true
  title "The update to $to failed (messages of the API above)"
  if confirm "Go back to version $from with the data from before the update?" y; then
    back_to_files "$old_ref"
    restore_from "$BACKUP"
    UNFINISHED=''
    die "the update to $to was undone. GeoHub is running again with version $from."
  fi
  die "GeoHub is left at version $to."
}

# --- Menu

menu() {
  local choice
  title "GeoHub"
  if [ -f "$ENV_FILE" ]; then say "https://$(env_get SITE_ADDRESS), version $(env_get APP_VERSION)"; else say "Not installed on this server."; fi
  say
  say "  1) Install"
  say "  2) Update"
  say "  3) Check"
  say "  4) Back up"
  say "  5) Restore a backup"
  say "  0) Quit"
  read -r -p "Choice: " choice || exit 0
  case "$choice" in
    1) cmd_install ;;
    2) cmd_update ;;
    3) cmd_check ;;
    4) cmd_backup ;;
    5) cmd_restore ;;
    0 | '') ;;
    *) die "unknown choice: $choice" ;;
  esac
}

usage() { sed -n '2,/^set -/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'; }

main() {
  local args=() arg
  for arg in "$@"; do
    case "$arg" in
      --yes | -y) YES=1 ;;
      --help | -h) usage; return ;;
      -*) die "unknown option: $arg (see --help)" ;;
      *) args+=("$arg") ;;
    esac
  done
  trap resume EXIT
  trap 'exit 130' INT TERM
  case "${args[0]:-}" in
    '') menu ;;
    install | update | check | backup | restore) "cmd_${args[0]}" "${args[@]:1}" ;;
    *) die "unknown command: ${args[0]} (see --help)" ;;
  esac
}

# On one line: an update replaces this file while bash still reads it. Sourced by the tests, it does nothing.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; exit; fi
