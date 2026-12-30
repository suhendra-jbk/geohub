//! 3D models: an uploaded 3D Tiles archive that the map reads file by file, without unpacking it.
//!
//! The upload is the asset file flow (`/upload`, `/upload/complete`). `POST /model` then lists the
//! files of the archive in `model_files` in the background, under the shared ingest permits, and
//! `config.model` records the outcome. `GET /model/{path}` checks the asset's access on every
//! request and fetches only the bytes of that file from storage.

use std::time::Duration;

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use futures_util::{stream, StreamExt};
use geohub_policy::{Permission, Principal};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::acl;
use crate::audit::{self, Event};
use crate::auth::{Auth, MaybeAuth, ReqMeta};
use crate::datasource::sync;
use crate::error::{AppError, Result};
use crate::fileimport::{jobs, Workdir};
use crate::state::AppState;
use crate::tiles3d::{self, Archive};

/// A `processing` state older than this is a crashed run; `POST /model` may start over.
const STALE_AFTER_SECS: i64 = 3600;
/// Rows per INSERT into `model_files`.
const BATCH: usize = 5_000;

/// Starts reading the asset's uploaded archive.
pub async fn process(
    State(state): State<AppState>,
    Auth(p): Auth,
    meta: ReqMeta,
    Path(id): Path<Uuid>,
) -> Result<(StatusCode, Json<Value>)> {
    let (head, _) = acl::require_permission(&state, Some(&p), id, Permission::Edit).await?;
    if head.asset_type != "model" {
        return Err(AppError::bad("only a 3D model asset can be processed"));
    }
    let key = head.storage_key.clone().ok_or_else(|| AppError::bad("unggah arsip model dulu"))?;
    // One run at a time: only an idle or stale asset moves to `processing`.
    let started = sqlx::query(
        "UPDATE assets SET config = jsonb_set(config - 'model', '{model}', jsonb_build_object('status', 'processing', 'started_at', now()))
          WHERE id = $1 AND (config #>> '{model,status}' IS DISTINCT FROM 'processing'
                             OR (config #>> '{model,started_at}')::timestamptz < now() - make_interval(secs => $2))",
    )
    .bind(id)
    .bind(STALE_AFTER_SECS as f64)
    .execute(&state.db)
    .await?
    .rows_affected();
    if started == 0 {
        return Err(AppError::Conflict("model sedang diproses".into()));
    }
    let title = head.title.clone();
    tokio::spawn(async move {
        let res = run(&state, id, &key).await;
        finish(&state, &p, &meta, id, &title, res).await;
    });
    Ok((StatusCode::ACCEPTED, Json(json!({ "status": "processing" }))))
}

async fn run(state: &AppState, id: Uuid, key: &str) -> Result<usize> {
    let _permit = state.ingest_permits.clone().acquire_owned().await.map_err(AppError::internal)?;
    let timeout = Duration::from_secs(state.config.import_timeout_secs).saturating_mul(2);
    tokio::time::timeout(timeout, execute(state, id, key))
        .await
        .unwrap_or_else(|_| Err(AppError::bad("pemrosesan model melebihi batas waktu")))
}

async fn execute(state: &AppState, id: Uuid, key: &str) -> Result<usize> {
    let work = Workdir::new(&state.config, Uuid::new_v4())?;
    let file = work.dir.join("model.zip");
    jobs::download(state, key, &file).await?;
    let archive = tokio::task::spawn_blocking(move || tiles3d::read(&file)).await.map_err(AppError::internal)??;
    save(state, id, key, &archive).await?;
    Ok(archive.entries.len())
}

async fn save(state: &AppState, id: Uuid, key: &str, a: &Archive) -> Result<()> {
    let mut tx = state.db.begin().await?;
    let current: Option<(Option<String>,)> =
        sqlx::query_as("SELECT storage_key FROM assets WHERE id = $1 FOR UPDATE").bind(id).fetch_optional(&mut *tx).await?;
    if current.and_then(|c| c.0).as_deref() != Some(key) {
        return Err(AppError::Conflict("berkas diganti saat diproses; proses ulang".into()));
    }
    sqlx::query("DELETE FROM model_files WHERE asset_id = $1").bind(id).execute(&mut *tx).await?;
    for rows in a.entries.chunks(BATCH) {
        sqlx::query(
            "INSERT INTO model_files (asset_id, path, byte_offset, stored_size, size, crc32, encoding)
             SELECT $1, * FROM UNNEST($2::text[], $3::bigint[], $4::bigint[], $5::bigint[], $6::bigint[], $7::text[])",
        )
        .bind(id)
        .bind(rows.iter().map(|e| e.path.as_str()).collect::<Vec<_>>())
        .bind(rows.iter().map(|e| e.offset as i64).collect::<Vec<_>>())
        .bind(rows.iter().map(|e| e.stored_size as i64).collect::<Vec<_>>())
        .bind(rows.iter().map(|e| e.size as i64).collect::<Vec<_>>())
        .bind(rows.iter().map(|e| i64::from(e.crc32)).collect::<Vec<_>>())
        .bind(rows.iter().map(|e| e.encoding.as_str()).collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
    }
    let [w, s, e, n] = a.place.bounds;
    sqlx::query(
        "UPDATE assets SET extent = ST_MakeEnvelope($2, $3, $4, $5, 4326),
                config = jsonb_set(config, '{model}', $6::jsonb) WHERE id = $1",
    )
    .bind(id)
    .bind(w)
    .bind(s)
    .bind(e)
    .bind(n)
    .bind(json!({
        "status": "ready", "version": a.version, "files": a.entries.len(),
        "bounds": a.place.bounds, "heights": a.place.heights
    }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn finish(state: &AppState, p: &Principal, meta: &ReqMeta, id: Uuid, title: &str, res: Result<usize>) {
    let event = match res {
        Ok(files) => Event::new("model.processed").target("asset", id, Some(title)).details(json!({ "files": files })),
        Err(e) => {
            let message = sync::run_message(&e);
            let saved = sqlx::query(
                "UPDATE assets SET config = jsonb_set(config - 'model', '{model}', jsonb_build_object('status', 'error', 'message', $2::text))
                  WHERE id = $1 AND config #>> '{model,status}' = 'processing'",
            )
            .bind(id)
            .bind(&message)
            .execute(&state.db)
            .await;
            if let Err(e) = saved {
                tracing::error!(error = %e, %id, "cannot record the end of a model run");
            }
            Event::new("model.error").target("asset", id, Some(title)).details(json!({ "message": message }))
        }
    };
    audit::record(state, Some(p), Some(meta), event).await;
}

/// One file of the model. Its path is relative to `tileset.json`, as the tiles refer to each other.
pub async fn file(
    State(state): State<AppState>,
    MaybeAuth(p): MaybeAuth,
    headers: HeaderMap,
    Path((id, path)): Path<(Uuid, String)>,
) -> Result<Response> {
    let s = state.storage.as_ref().ok_or(AppError::Unavailable("object storage is not configured"))?;
    acl::asset_with_permission(&state, p.as_ref(), id).await?;
    // The key and the offsets in one query: a new upload removes the rows of the old one.
    let (key, offset, stored, size, crc, encoding): (String, i64, i64, i64, i64, String) = sqlx::query_as(
        "SELECT a.storage_key, f.byte_offset, f.stored_size, f.size, f.crc32, f.encoding
           FROM model_files f JOIN assets a ON a.id = f.asset_id
          WHERE f.asset_id = $1 AND f.path = $2 AND a.storage_key IS NOT NULL",
    )
    .bind(id)
    .bind(&path)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    // Weak: the same file may be sent compressed or not.
    let etag = format!("W/\"{crc:08x}-{size:x}\"");
    let mut res = Response::builder()
        .header(header::ETAG, &etag)
        .header(header::CACHE_CONTROL, "private, max-age=300")
        .header(header::VARY, "authorization, cookie")
        .header(header::CONTENT_TYPE, content_type(&path));
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim() == etag)) {
        return res.status(StatusCode::NOT_MODIFIED).body(Body::empty()).map_err(AppError::internal);
    }
    if stored == 0 {
        return Ok(res.body(Body::empty()).map_err(AppError::internal)?.into_response());
    }

    let up = state
        .http
        .get(s.presign_get_internal(&key))
        .header(header::RANGE, format!("bytes={offset}-{}", offset + stored - 1))
        .send()
        .await
        .map_err(|e| AppError::BadGateway(format!("storage: {e}")))?;
    // A 200 would be the whole archive.
    if up.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(AppError::BadGateway(format!("storage GET {}", up.status())));
    }
    let body = match encoding.as_str() {
        "deflate" => {
            let (head, tail) = gzip_frame(crc as u32, size as u64);
            res = res.header(header::CONTENT_ENCODING, "gzip").header(header::CONTENT_LENGTH, stored as usize + head.len() + tail.len());
            let part = |b: Vec<u8>| stream::iter([Ok::<_, reqwest::Error>(Bytes::from(b))]);
            Body::from_stream(part(head.to_vec()).chain(up.bytes_stream()).chain(part(tail.to_vec())))
        }
        encoding => {
            if encoding == "gzip" {
                res = res.header(header::CONTENT_ENCODING, "gzip");
            }
            res = res.header(header::CONTENT_LENGTH, stored);
            Body::from_stream(up.bytes_stream())
        }
    };
    res.body(body).map_err(AppError::internal)
}

/// What turns the deflate data of a zip entry into a gzip file: the browser decompresses it.
fn gzip_frame(crc32: u32, size: u64) -> ([u8; 10], [u8; 8]) {
    let mut tail = [0; 8];
    tail[..4].copy_from_slice(&crc32.to_le_bytes());
    // Modulo 2^32, as the format says.
    tail[4..].copy_from_slice(&(size as u32).to_le_bytes());
    ([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255], tail)
}

/// Nothing a browser would run: an archive can hold any file.
fn content_type(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref() {
        Some("json") => "application/json",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ktx2") => "image/ktx2",
        _ => "application/octet-stream",
    }
}
