#!/usr/bin/env bash
# Installs and looks after GeoHub on a Linux server, with the released images and HTTPS in front
# (docker-compose.yml + docker-compose.prod.yml). See docs/DEPLOYMENT.md.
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
warn() { printf '  %scatat%s  %s\n' "$Y" "$N" "$*"; }
bad() {
  printf '  %sgagal%s  %s\n' "$R" "$N" "$*"
  PROBLEMS=$((PROBLEMS + 1))
}
die() {
  printf '\n%sBerhenti:%s %s\n' "$R" "$N" "$*" >&2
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
      read -r -p "$2${3:+ [$3]}: " answer || die "tidak ada jawaban. Jalankan di terminal, atau pakai --yes."
      answer="${answer:-$3}"
    fi
    if "$4" "$answer"; then
      # shellcheck disable=SC2034 # a reference to the caller's variable
      answer_ref="$answer"
      return
    fi
    [ "$YES" = 0 ] || die "jawaban untuk \"$2\" kosong atau tidak sah."
  done
}

confirm() { # question, default y or n
  local answer hint='y/T'
  [ "$2" = y ] && hint='Y/t'
  [ "$YES" = 0 ] || return 0
  read -r -p "$1 [$hint] " answer || die "tidak ada jawaban. Jalankan di terminal, atau pakai --yes."
  [[ "${answer:-$2}" =~ ^[Yy] ]]
}

is_host() { [[ "$1" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$ ]] || { say "  Tulis nama domain huruf kecil tanpa https://, misalnya gis.example.com"; false; }; }
is_email() { [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+$ ]] || { say "  Tulis alamat email yang lengkap."; false; }; }
is_username() { [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{2,49}$ ]] || { say "  3-50 karakter: huruf kecil, angka, titik, - atau _"; false; }; }
is_name() { [[ "$1" =~ [A-Za-z0-9] && ! "$1" =~ [\'\"\\\$] ]] || { say "  Isi namanya, tanpa tanda kutip, \\ atau \$. Nama bisa diganti nanti di aplikasi."; false; }; }
is_tls_choice() { [[ "$1" =~ ^[12]$ ]] || { say "  Pilih 1 atau 2."; false; }; }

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
  repo fetch --quiet --tags origin </dev/null || die "daftar versi tidak bisa diambil dari $(repo remote get-url origin). Periksa jaringan server."
}

# The compose files belong to a version, so they move with it. Versions before this script stay on the
# files that are here: their tag would remove the script itself.
use_files_of() {
  repo cat-file -e "v$1:deploy/geohub.sh" 2>/dev/null || return 0
  [ "$(repo rev-parse HEAD)" != "$(repo rev-parse "v$1^{commit}")" ] || return 0
  [ -z "$(repo status --porcelain --untracked-files=no)" ] ||
    die "ada file GeoHub yang diubah di $ROOT (lihat: git status). Simpan atau batalkan perubahan itu dulu."
  repo checkout --quiet "v$1"
}
back_to_files() { [ "$(repo rev-parse HEAD)" = "$1" ] || repo checkout --quiet "$1"; }

# A released image never changes, so one that is here is not looked up again: starting works without the registry.
compose() {
  GEOHUB_PULL_POLICY=missing docker compose --project-directory "$ROOT" --env-file "$ENV_FILE" \
    -f "$ROOT/docker-compose.yml" -f "$ROOT/docker-compose.prod.yml" "$@"
}
project() {
  local name
  name="$(env_get COMPOSE_PROJECT_NAME)"
  printf '%s' "${name:-geohub}"
}
in_db() { compose exec -T db "$@"; } # reads stdin: give it </dev/null when it needs none
is_running() { [ -n "$(compose ps --status running --quiet api 2>/dev/null)" ]; }
need_install() { [ -f "$ENV_FILE" ] || die "GeoHub belum dipasang di sini. Jalankan: $0 install"; }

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
  title "Memeriksa server"
  local tool missing='' kb gb version
  [ "$(uname -s)" = Linux ] && ok "Sistem operasi Linux" || bad "Script ini untuk server Linux, bukan $(uname -s)."

  for tool in git curl openssl tar awk; do command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"; done
  [ -z "$missing" ] && ok "Alat yang diperlukan tersedia" || bad "Pasang dulu:$missing (Ubuntu/Debian: sudo apt-get install -y$missing)"

  kb="$(awk '/^MemTotal/ { print $2 }' /proc/meminfo 2>/dev/null || true)"
  gb=$(((${kb:-0} + 524288) / 1048576))
  if [ "$gb" -ge 4 ]; then ok "RAM $gb GB"
  elif [ "$gb" -ge 2 ]; then warn "RAM $gb GB. Disarankan 4 GB atau lebih; impor file besar bisa gagal."
  else bad "RAM $gb GB. Perlu sedikitnya 2 GB, disarankan 4 GB."; fi

  kb="$(df -Pk "$ROOT" | awk 'NR == 2 { print $4 }')"
  gb=$((kb / 1048576))
  if [ "$gb" -ge 20 ]; then ok "Sisa disk $gb GB"
  elif [ "$gb" -ge 5 ]; then warn "Sisa disk $gb GB. Disarankan 20 GB atau lebih untuk data dan backup."
  else bad "Sisa disk $gb GB. Perlu sedikitnya 5 GB."; fi

  case "$(docker_state)" in
    ok)
      version="$(docker compose version --short)"
      if version_ge "${version#v}" "$MIN_COMPOSE"; then ok "Docker berjalan, Compose ${version#v}"
      else bad "Docker Compose ${version#v} terlalu lama. Perlu $MIN_COMPOSE atau lebih baru."; fi
      ;;
    missing) bad "Docker belum terpasang: https://docs.docker.com/engine/install/" ;;
    denied) bad "Pengguna ini tidak boleh memakai Docker. Jalankan dengan sudo." ;;
    no-compose) bad "Docker Compose belum terpasang (paket docker-compose-plugin)." ;;
    *) bad "Docker tidak berjalan. Coba: sudo systemctl start docker" ;;
  esac
}

port_used() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

check_ports() {
  local port
  for port in "${PROXY_HTTP_PORT:-80}" "${PROXY_HTTPS_PORT:-443}"; do
    if port_used "$port"; then bad "Port $port sudah dipakai program lain. Matikan program itu dulu."; else ok "Port $port bebas"; fi
  done
}

resolve() { getent ahostsv4 "$1" 2>/dev/null | awk '{ print $1; exit }' || true; }

check_dns() {
  local host ip missing=0
  for host in "$@"; do
    ip="$(resolve "$host")"
    if [ -z "$ip" ]; then
      warn "$host belum mengarah ke alamat mana pun."
      missing=1
    elif [[ " $(hostname -I 2>/dev/null) 127.0.0.1 " == *" $ip "* ]]; then ok "$host mengarah ke server ini ($ip)"
    else warn "$host mengarah ke $ip. Pastikan itu alamat publik server ini."; fi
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

served_version() {
  fetch_https "$(env_get SITE_ADDRESS)" /api/health --fail 2>/dev/null |
    sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true
}

wait_for_version() { # version, seconds
  local end=$((SECONDS + $2))
  while [ "$SECONDS" -lt "$end" ]; do
    [ "$(served_version)" != "$1" ] || return 0
    sleep 3
  done
  return 1
}

check_app() {
  local service state version expected code newest
  title "Memeriksa GeoHub"
  for service in db storage api web proxy; do
    state="$(compose ps --all --format '{{.State}} {{.Health}}' "$service" 2>/dev/null || true)"
    case "$state" in
      "running healthy" | "running ") ok "$service berjalan" ;;
      '') bad "$service belum dibuat" ;;
      *) bad "$service: $state (lihat: docker logs $(project)-$service)" ;;
    esac
  done

  expected="$(env_get APP_VERSION)"
  version="$(served_version)"
  if [ "$version" = "$expected" ]; then ok "https://$(env_get SITE_ADDRESS) menjawab, versi $version"
  elif [ -n "$version" ]; then bad "Versi yang berjalan $version, sedangkan .env berisi $expected."
  else bad "https://$(env_get SITE_ADDRESS) tidak menjawab: $(fetch_https "$(env_get SITE_ADDRESS)" /api/health 2>&1 >/dev/null | head -n 1)"; fi

  if code="$(fetch_https "$(env_get S3_SITE_ADDRESS)" / --output /dev/null --write-out '%{http_code}' 2>/dev/null)" && [ "$code" -lt 500 ]; then
    ok "https://$(env_get S3_SITE_ADDRESS) menjawab (penyimpanan file)"
  else bad "https://$(env_get S3_SITE_ADDRESS) tidak menjawab. Unggah dan unduh file tidak akan jalan."; fi

  check_dns "$(env_get SITE_ADDRESS)" "$(env_get S3_SITE_ADDRESS)" || true
  [ -z "$(env_get GEOHUB_ADMIN_PASSWORD)" ] || warn "Kata sandi admin pertama masih ada di .env. Hapus isinya setelah Anda menyimpannya."

  newest="$(list_backups | tail -n 1)"
  if [ -z "$newest" ]; then warn "Belum ada backup di $BACKUP_DIR. Buat dengan: $0 backup"
  elif [ -n "$(find "$BACKUP_DIR/$newest" -maxdepth 0 -mtime +7)" ]; then warn "Backup terakhir lebih dari 7 hari lalu: $newest"
  else ok "Backup terakhir: $newest"; fi
}

cmd_check() {
  check_server
  if [ -f "$ENV_FILE" ] && [ "$(docker_state)" = ok ]; then check_app
  elif [ ! -f "$ENV_FILE" ]; then check_ports; fi
  say
  [ "$PROBLEMS" = 0 ] || die "$PROBLEMS hal di atas perlu diperbaiki."
  say "Semua baik."
}

# --- Install

install_docker() {
  [ "$(docker_state)" = missing ] || return 0
  say
  say "Docker belum terpasang. Pemasang resminya bisa diunduh dari https://get.docker.com dan dijalankan sekarang."
  confirm "Pasang Docker?" y || return 0
  [ "$(id -u)" = 0 ] || die "memasang Docker perlu hak root. Jalankan lagi: sudo $0 install"
  local script
  script="$(mktemp)"
  curl -fsSL https://get.docker.com -o "$script" || die "pemasang Docker tidak bisa diunduh."
  sh "$script" </dev/null || die "Docker gagal dipasang (lihat pesan di atas)."
  rm -f "$script"
  if command -v systemctl >/dev/null 2>&1; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
}

write_env() {
  local site s3 tls choice org username email slug tmp name
  title "Pengaturan"
  say "Tekan Enter untuk memakai nilai di dalam kurung siku."
  ask site "Domain aplikasi, misalnya gis.example.com" "${SITE_ADDRESS:-}" is_host
  ask s3 "Domain penyimpanan file" "${S3_SITE_ADDRESS:-s3.$site}" is_host
  while [ "$s3" = "$site" ]; do
    [ "$YES" = 0 ] || die "kedua domain harus berbeda."
    say "  Kedua domain harus berbeda."
    ask s3 "Domain penyimpanan file" "s3.$site" is_host
  done
  say "Sertifikat HTTPS:"
  say "  1) Let's Encrypt: otomatis. Domain harus publik, port 80 dan 443 terbuka dari internet"
  say "  2) CA internal: untuk jaringan lokal. Sertifikatnya perlu dipasang di setiap perangkat"
  choice=1
  [ "${PROXY_TLS:-}" != internal ] || choice=2
  ask choice "Pilihan" "$choice" is_tls_choice
  if [ "$choice" = 2 ]; then tls=internal
  else
    tls="${PROXY_TLS:-}"
    [ "$tls" != internal ] || tls=''
    ask tls "Email untuk Let's Encrypt" "$tls" is_email
  fi
  ask org "Nama organisasi" "${GEOHUB_ORG_NAME:-}" is_name
  ask username "Username admin" "${GEOHUB_ADMIN_USERNAME:-admin}" is_username
  if [[ "$tls" != internal ]]; then email="${GEOHUB_ADMIN_EMAIL:-$tls}"; else email="${GEOHUB_ADMIN_EMAIL:-}"; fi
  ask email "Email admin" "$email" is_email

  title "Memeriksa domain"
  while ! check_dns "$site" "$s3"; do
    say "Buat record DNS (A) untuk domain di atas ke alamat server ini."
    [ "$tls" != internal ] || say "Di jaringan lokal bisa juga lewat file hosts setiap perangkat."
    [ "$YES" = 0 ] || break
    confirm "Periksa lagi? (t = lanjut tanpa menunggu)" y || break
  done

  title "Ringkasan"
  say "  Versi          : $VERSION"
  say "  Aplikasi       : https://$site"
  say "  Penyimpanan    : https://$s3"
  if [ "$tls" = internal ]; then say "  Sertifikat     : CA internal"; else say "  Sertifikat     : Let's Encrypt ($tls)"; fi
  say "  Organisasi     : $org"
  say "  Admin          : $username ($email)"
  confirm "Lanjutkan?" n || die "dibatalkan. Belum ada yang dipasang."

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
  mv "$tmp" "$ENV_FILE"
  ok ".env ditulis dengan rahasia acak, hanya bisa dibaca pemiliknya"
}

pull_images() { # version: before anything is stopped or changed
  title "Mengunduh image versi $1"
  APP_VERSION="$1" compose pull --quiet </dev/null
}

save_root_ca() {
  [ "$(env_get PROXY_TLS)" = internal ] || return 0
  compose cp proxy:/data/caddy/pki/authorities/local/root.crt "$ROOT/geohub-root-ca.crt" >/dev/null 2>&1 || return 0
  say "Sertifikat CA internal ada di $ROOT/geohub-root-ca.crt."
  say "Pasang di setiap perangkat yang membuka GeoHub, kalau tidak browser menampilkan peringatan."
}

cmd_install() {
  local project_name password
  VERSION="${1:-}"
  if [ -f "$ENV_FILE" ] && [ "$(docker_state)" = ok ] && is_running && [ -z "$(env_get GEOHUB_ADMIN_PASSWORD)" ]; then
    say "GeoHub sudah terpasang di sini, versi $(env_get APP_VERSION). Pakai: $0 update"
    return
  fi
  install_docker
  check_server
  if [ ! -f "$ENV_FILE" ]; then
    # The database keeps the password it was made with, so new secrets would lock GeoHub out of old data.
    project_name="${COMPOSE_PROJECT_NAME:-geohub}"
    ! docker volume inspect "${project_name}_pgdata" >/dev/null 2>&1 ||
      die "ada data GeoHub lama (volume ${project_name}_pgdata) tanpa .env. Kembalikan dulu .env lamanya ke $ENV_FILE."
    check_ports
  fi
  [ "$PROBLEMS" = 0 ] || die "$PROBLEMS hal di atas perlu diperbaiki. Belum ada yang diubah."

  if [ -f "$ENV_FILE" ]; then
    VERSION="$(env_get APP_VERSION)"
    is_version "$VERSION" || die "APP_VERSION di .env kosong atau tidak sah. Isi dengan versi rilis, misalnya $(latest_version)."
    say
    say "Memakai .env yang sudah ada (versi $VERSION); isinya tidak diubah."
  else
    fetch_versions
    VERSION="${VERSION:-$(latest_version)}"
    is_version "$VERSION" || die "versi harus berbentuk X.Y.Z."
    repo rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null || die "versi $VERSION tidak ada."
    use_files_of "$VERSION" # .env.example belongs to the version too
    write_env
  fi

  use_files_of "$VERSION"
  pull_images "$VERSION" || die "image tidak bisa diunduh. Periksa jaringan, lalu jalankan lagi: $0 install"
  title "Menjalankan GeoHub"
  compose up -d --no-build --wait </dev/null || {
    compose logs --tail 20 api >&2 || true
    die "GeoHub tidak bisa dijalankan. Setelah diperbaiki, jalankan lagi: $0 install"
  }
  say "Menunggu https://$(env_get SITE_ADDRESS) menjawab (sampai 5 menit saat sertifikat dibuat)..."
  if ! wait_for_version "$VERSION" 300; then
    check_app
    die "GeoHub berjalan, tetapi HTTPS belum menjawab. Biasanya karena DNS atau port 80/443 belum terbuka. Setelah diperbaiki, jalankan lagi: $0 install"
  fi

  title "GeoHub siap: https://$(env_get SITE_ADDRESS)"
  save_root_ca
  password="$(env_get GEOHUB_ADMIN_PASSWORD)"
  if [ -n "$password" ]; then
    say
    say "  Username   : $(env_get GEOHUB_ADMIN_USERNAME)"
    say "  Kata sandi : $password"
    say
    say "Simpan sekarang: kata sandi ini hanya ditampilkan sekali. Ganti setelah masuk pertama kali."
    if [ "$YES" = 0 ]; then read -r -p "Tekan Enter setelah disimpan... " _ || true; fi
    env_set GEOHUB_ADMIN_PASSWORD ''
    compose up -d --no-build --wait api </dev/null >/dev/null 2>&1 || die "api tidak berjalan lagi. Periksa dengan: $0 check"
    ok "Kata sandi admin sudah dihapus dari .env"
  fi
  say "Simpan salinan .env di tempat aman di luar server. Backup rutin: $0 backup"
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
  [ -z "$UNFINISHED" ] || say "Pembaruan belum selesai. Untuk kembali ke keadaan sebelumnya: $0 restore $UNFINISHED"
  [ "$PAUSED" = 1 ] || return 0
  compose up -d --no-build --no-recreate --wait storage api </dev/null >/dev/null 2>&1 || warn "GeoHub belum berjalan lagi. Periksa dengan: $0 check"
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
  [ "$free" -gt "$need" ] || die "disk tidak cukup untuk backup: perlu sekitar $((need / 1048576 + 1)) GB, sisa $((free / 1048576)) GB di $BACKUP_DIR."

  name="$(date +%Y%m%d-%H%M%S)"
  part="$BACKUP_DIR/$name.partial"
  (umask 077 && mkdir "$part")
  say "GeoHub berhenti sebentar supaya database dan file sama waktunya..."
  # Browsers upload straight to the storage, so it stops as well.
  PAUSED=1
  compose stop api storage </dev/null >/dev/null 2>&1 || die "GeoHub tidak bisa dihentikan untuk backup."
  (
    umask 077
    in_db pg_dump -U "$user" -Fc "$db" </dev/null >"$part/db.dump" &&
      helper :ro tar -C /data -cf - . </dev/null >"$part/objects.tar" &&
      cp "$ENV_FILE" "$part/env"
  ) || die "backup gagal. Sisa file yang belum lengkap: $part"
  check_backup "$part" || die "backup tidak bisa dibaca kembali: $part"
  (umask 077 && printf 'version=%s\ncreated=%s\n' "$(env_get APP_VERSION)" "$(date -Iseconds)" >"$part/info")
  BACKUP="$BACKUP_DIR/$name"
  mv "$part" "$BACKUP"
  ok "Backup $BACKUP ($(du -sh "$BACKUP" | awk '{ print $1 }'))"
}

check_backup() {
  [ -s "$1/db.dump" ] && [ -s "$1/env" ] && tar -tf "$1/objects.tar" >/dev/null 2>&1 || return 1
  docker run --rm --interactive --network none --entrypoint pg_restore "$(db_image)" --list <"$1/db.dump" >/dev/null 2>&1
}
db_image() { compose config --images db | sed -n 1p; }

cmd_backup() {
  need_install
  is_running || die "GeoHub tidak berjalan. Periksa dengan: $0 check"
  title "Backup"
  make_backup
  resume
  say "Folder ini berisi semua data dan rahasia. Salin ke tempat aman di luar server ini."
}

# Puts a backup back and runs its version. The new database is filled beside the old one and only then
# takes its place, so a broken dump leaves the old one as it was.
restore_from() {
  local from="$1" version user db
  version="$(env_get version "$from/info")"
  is_version "$version" || die "backup $from tidak punya versi yang sah."
  check_backup "$from" || die "backup $from rusak atau tidak lengkap. Data sekarang tidak diubah."
  use_files_of "$version"
  APP_VERSION="$version" compose pull --quiet --policy missing </dev/null || die "image versi $version tidak bisa diunduh. Data sekarang tidak diubah."

  PAUSED=0 # from here on, only a finished restore may start the API again
  APP_VERSION="$version" compose stop api storage </dev/null >/dev/null 2>&1 || true
  env_set APP_VERSION "$version"
  # Stored credentials are sealed with this key.
  env_set GEOHUB_SECRETS_KEY "$(env_get GEOHUB_SECRETS_KEY "$from/env")"
  compose up -d --no-build --wait db </dev/null >/dev/null 2>&1 || die "database tidak bisa dijalankan. Lihat: docker logs $(project)-db"
  user="$(env_get POSTGRES_USER)"
  db="$(env_get POSTGRES_DB)"
  say "Mengembalikan database..."
  in_db dropdb -U "$user" --if-exists --force "${db}_restore" </dev/null >/dev/null 2>&1
  in_db createdb -U "$user" -T template0 "${db}_restore" </dev/null
  in_db pg_restore -U "$user" -d "${db}_restore" --no-owner --exit-on-error <"$from/db.dump" ||
    die "database backup tidak bisa dikembalikan. Database sekarang belum diganti. GeoHub berhenti; jalankan restore lagi."
  in_db dropdb -U "$user" --if-exists --force "$db" </dev/null
  in_db psql -U "$user" -d postgres -qc "ALTER DATABASE \"${db}_restore\" RENAME TO \"$db\"" </dev/null
  say "Mengembalikan file..."
  compose up --no-start --no-build storage </dev/null >/dev/null 2>&1 # makes the volume on a new server
  helper '' sh -c 'find /data -mindepth 1 -delete && tar -C /data -xf -' <"$from/objects.tar" ||
    die "file tidak bisa dikembalikan. GeoHub berhenti; jalankan restore lagi dengan folder yang sama."
  compose up -d --no-build --wait </dev/null || die "GeoHub versi $version tidak bisa dijalankan. Lihat: docker logs $(project)-api"
  wait_for_version "$version" 300 || die "data sudah kembali, tetapi HTTPS belum menjawab. Periksa dengan: $0 check"
  ok "GeoHub berjalan lagi dengan versi $version dan data dari $from"
}

cmd_restore() {
  local from="${1:-}" names answer site new=0
  if [ -z "$from" ]; then
    [ "$YES" = 0 ] || die "sebutkan folder backupnya: $0 restore <folder>"
    mapfile -t names < <(list_backups)
    [ "${#names[@]}" -gt 0 ] || die "tidak ada backup di $BACKUP_DIR."
    title "Backup yang tersedia"
    select from in "${names[@]}"; do [ -z "$from" ] || break; done
    [ -n "$from" ] || die "dibatalkan."
  fi
  [ -d "$from" ] || from="$BACKUP_DIR/$from"
  [ -f "$from/info" ] || die "backup tidak ditemukan: $from"
  from="$(cd "$from" && pwd)"
  check_server
  [ "$PROBLEMS" = 0 ] || die "$PROBLEMS hal di atas perlu diperbaiki. Belum ada yang diubah."

  if [ ! -f "$ENV_FILE" ]; then
    new=1
    site="$(env_get COMPOSE_PROJECT_NAME "$from/env")"
    ! docker volume inspect "${site:-geohub}_pgdata" >/dev/null 2>&1 || die "ada data GeoHub di server ini, tetapi tidak ada .env. Kembalikan .env itu dulu supaya data tidak tertimpa tanpa sengaja."
  fi
  site="$(env_get SITE_ADDRESS "$from/env")"
  [ "$new" = 1 ] || site="$(env_get SITE_ADDRESS)"
  title "Mengembalikan backup"
  say "  Backup : $from"
  say "  Versi  : $(env_get version "$from/info"), dibuat $(env_get created "$from/info")"
  if [ "$new" = 1 ]; then say "  Server ini belum punya GeoHub: pengaturannya diambil dari backup."
  else say "  Semua data https://$site sekarang DIGANTI dengan isi backup."; fi
  if [ "$YES" = 0 ]; then
    read -r -p "Ketik $site untuk melanjutkan: " answer || true
    [ "${answer:-}" = "$site" ] || die "dibatalkan. Tidak ada yang diubah."
  fi
  if [ "$new" = 1 ]; then (umask 077 && cp "$from/env" "$ENV_FILE")
  elif is_running && confirm "Backup data yang sekarang dulu?" y; then
    check_backup "$from" || die "backup $from rusak atau tidak lengkap. Tidak ada yang diubah." # before stopping anything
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
  [ "$(docker_state)" = ok ] || die "Docker tidak bisa dipakai. Periksa dengan: $0 check"
  is_running || die "GeoHub tidak berjalan. Periksa dengan: $0 check"
  from="$(env_get APP_VERSION)"
  is_version "$from" || die "APP_VERSION di .env tidak sah: $from"
  fetch_versions
  to="${to:-$(latest_version)}"
  is_version "$to" || die "versi harus berbentuk X.Y.Z."
  repo rev-parse -q --verify "refs/tags/v$to" >/dev/null || die "versi $to tidak ada."
  if [ "$to" = "$from" ]; then
    say "GeoHub sudah memakai versi $from."
    return
  fi
  version_ge "$to" "$from" || die "$to lebih lama dari $from. Untuk kembali ke versi lama, pakai backupnya: $0 restore"

  title "Yang berubah dari $from ke $to"
  show_changes "$from" "$to"
  confirm "Backup, lalu perbarui dari $from ke $to? GeoHub berhenti beberapa menit." n || die "dibatalkan. Tidak ada yang diubah."

  old_ref="$(repo rev-parse HEAD)"
  use_files_of "$to"
  if ! pull_images "$to"; then
    back_to_files "$old_ref"
    die "image versi $to tidak bisa diunduh. GeoHub tetap berjalan dengan versi $from."
  fi
  title "Backup"
  # Stops and dumps the old version, with the settings in .env that still name it.
  make_backup
  PAUSED=0
  UNFINISHED="$BACKUP"

  title "Memperbarui ke $to"
  env_set APP_VERSION "$to"
  if compose up -d --no-build --wait </dev/null && wait_for_version "$to" 120; then
    UNFINISHED=''
    title "GeoHub sekarang versi $to"
    say "Backup sebelum pembaruan ada di $BACKUP. Hapus sendiri bila sudah tidak perlu."
    return
  fi

  say
  compose logs --no-log-prefix --tail 20 api >&2 || true
  title "Pembaruan ke $to gagal (pesan api di atas)"
  if confirm "Kembali ke versi $from dengan data sebelum pembaruan?" y; then
    back_to_files "$old_ref"
    restore_from "$BACKUP"
    UNFINISHED=''
    die "pembaruan ke $to dibatalkan. GeoHub berjalan lagi dengan versi $from."
  fi
  die "GeoHub dibiarkan di versi $to."
}

# --- Menu

menu() {
  local choice
  title "GeoHub"
  if [ -f "$ENV_FILE" ]; then say "https://$(env_get SITE_ADDRESS), versi $(env_get APP_VERSION)"; else say "Belum dipasang di server ini."; fi
  say
  say "  1) Pasang"
  say "  2) Perbarui"
  say "  3) Periksa"
  say "  4) Backup"
  say "  5) Kembalikan backup"
  say "  0) Keluar"
  read -r -p "Pilihan: " choice || exit 0
  case "$choice" in
    1) cmd_install ;;
    2) cmd_update ;;
    3) cmd_check ;;
    4) cmd_backup ;;
    5) cmd_restore ;;
    0 | '') ;;
    *) die "pilihan tidak dikenal: $choice" ;;
  esac
}

usage() { sed -n '2,/^set -/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'; }

main() {
  local args=() arg
  for arg in "$@"; do
    case "$arg" in
      --yes | -y) YES=1 ;;
      --help | -h) usage; return ;;
      -*) die "pilihan tidak dikenal: $arg (lihat --help)" ;;
      *) args+=("$arg") ;;
    esac
  done
  trap resume EXIT
  trap 'exit 130' INT TERM
  case "${args[0]:-}" in
    '') menu ;;
    install | update | check | backup | restore) "cmd_${args[0]}" "${args[@]:1}" ;;
    *) die "perintah tidak dikenal: ${args[0]} (lihat --help)" ;;
  esac
}

# On one line: an update replaces this file while bash still reads it. Sourced by the tests, it does nothing.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; exit; fi
