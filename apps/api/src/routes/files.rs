//! Asset files and feature attachments in object storage via presigned URLs.

use axum::{
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use geohub_policy::Permission;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::acl::{self, bind_all_as, row_predicate};
use crate::audit::{self, Event};
use crate::auth::{Auth, MaybeAuth, ReqMeta};
use crate::error::{AppError, Result};
use crate::forms::valid_question_id;
use crate::state::AppState;
use crate::storage::{allowed_content_type, Storage};

fn storage(state: &AppState) -> Result<&Storage> {
    state.storage.as_ref().ok_or(AppError::Unavailable("object storage is not configured"))
}

#[derive(Deserialize)]
pub struct UploadReq {
    filename: String,
    content_type: String,
    size: i64,
}

#[derive(Deserialize)]
pub struct AttachReq {
    #[serde(flatten)]
    file: UploadReq,
    /// Chosen by the client. Sending the same id again continues that upload instead of adding a
    /// second attachment, when the answer to the first request was lost.
    #[serde(default)]
    id: Option<Uuid>,
    /// The question of a form that the file answers.
    #[serde(default)]
    question_id: Option<String>,
}

fn check_upload(state: &AppState, b: &UploadReq) -> Result<&'static str> {
    let ext =
        allowed_content_type(&b.content_type).ok_or_else(|| AppError::bad(format!("content type not allowed: {}", b.content_type)))?;
    if b.filename.trim().is_empty() || b.filename.len() > 255 {
        return Err(AppError::bad("filename must be 1-255 characters"));
    }
    if b.size <= 0 || b.size as u64 > state.config.max_upload_bytes {
        return Err(AppError::PayloadTooLarge(format!("file must be 1..{} bytes", state.config.max_upload_bytes)));
    }
    Ok(ext)
}

pub(crate) async fn check_quota(state: &AppState, org_id: Uuid, extra: i64) -> Result<()> {
    let (used, quota): (i64, i64) = sqlx::query_as("SELECT storage_used_bytes, storage_quota_bytes FROM organizations WHERE id = $1")
        .bind(org_id)
        .fetch_one(&state.db)
        .await?;
    if used + extra > quota {
        return Err(AppError::PayloadTooLarge("organization storage quota exceeded".into()));
    }
    Ok(())
}

fn no_store(mut res: Response) -> Response {
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

// ------------------------------------------------------------------ asset file

/// Step 1: request a presigned PUT URL for the asset's file.
pub async fn upload_url(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>, Json(b): Json<UploadReq>) -> Result<Response> {
    let s = storage(&state)?;
    let ext = check_upload(&state, &b)?;
    let (head, _) = acl::require_permission(&state, Some(&p), id, Permission::Edit).await?;
    check_quota(&state, head.org_id, b.size).await?;
    let key = format!("org/{}/assets/{}/{}.{}", head.org_id, id, Uuid::new_v4(), ext);
    let url = s.presign_put(&key, &b.content_type);
    Ok(no_store(Json(json!({ "upload_url": url, "method": "PUT", "key": key, "headers": { "content-type": b.content_type }, "expires_in": crate::storage::UPLOAD_URL_TTL.as_secs() })).into_response()))
}

#[derive(Deserialize)]
pub struct CompleteReq {
    key: String,
    content_type: String,
    filename: Option<String>,
}

/// Step 2: confirm the upload; the API verifies the object and records it.
pub async fn upload_complete(
    State(state): State<AppState>,
    Auth(p): Auth,
    meta: ReqMeta,
    Path(id): Path<Uuid>,
    Json(b): Json<CompleteReq>,
) -> Result<Json<Value>> {
    let s = storage(&state)?;
    let (head, _) = acl::require_permission(&state, Some(&p), id, Permission::Edit).await?;
    // The key must be one we issued for *this* asset.
    let prefix = format!("org/{}/assets/{}/", head.org_id, id);
    if !b.key.starts_with(&prefix) || b.key.contains("..") || allowed_content_type(&b.content_type).is_none() {
        return Err(AppError::bad("invalid upload key"));
    }
    let size = s.head(&state.http, &b.key).await?.ok_or_else(|| AppError::bad("object not found; upload first"))? as i64;
    if size as u64 > state.config.max_upload_bytes {
        s.delete(&state.http, &b.key).await.ok();
        return Err(AppError::PayloadTooLarge("uploaded file too large".into()));
    }
    let mut tx = state.db.begin().await?;
    let old: (Option<String>, i64) =
        sqlx::query_as("SELECT storage_key, size_bytes FROM assets WHERE id = $1 FOR UPDATE").bind(id).fetch_one(&mut *tx).await?;
    sqlx::query(
        "UPDATE assets SET storage_key = $2, size_bytes = $3, content_type = $4,
                config = (config - 'raster' - 'model') || jsonb_build_object('filename', $5::text) WHERE id = $1",
    )
    .bind(id)
    .bind(&b.key)
    .bind(size)
    .bind(&b.content_type)
    .bind(b.filename.as_deref().unwrap_or("file"))
    .execute(&mut *tx)
    .await?;
    // The places of the files in the archive of a 3D model go with the old object.
    sqlx::query("DELETE FROM model_files WHERE asset_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("UPDATE organizations SET storage_used_bytes = GREATEST(storage_used_bytes + $2 - $3, 0) WHERE id = $1")
        .bind(head.org_id)
        .bind(size)
        .bind(if old.0.is_some() { old.1 } else { 0 })
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if let Some(old_key) = old.0.filter(|k| *k != b.key) {
        s.delete(&state.http, &old_key).await.ok();
    }
    audit::record(
        &state,
        Some(&p),
        Some(&meta),
        Event::new("asset.file_uploaded")
            .target("asset", id, Some(&head.title))
            .details(json!({ "size": size, "content_type": b.content_type })),
    )
    .await;
    Ok(Json(json!({ "ok": true, "size_bytes": size })))
}

/// Redirect to a short-lived presigned download URL.
pub async fn download(State(state): State<AppState>, MaybeAuth(p): MaybeAuth, meta: ReqMeta, Path(id): Path<Uuid>) -> Result<Response> {
    let s = storage(&state)?;
    let (head, _) = acl::asset_with_permission(&state, p.as_ref(), id).await?;
    let key = head.storage_key.clone().ok_or(AppError::NotFound)?;
    let (filename,): (Option<String>,) =
        sqlx::query_as("SELECT config ->> 'filename' FROM assets WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let url = s.presign_get(&key, Some(filename.as_deref().unwrap_or(&head.title)));
    audit::record(&state, p.as_ref(), Some(&meta), Event::new("asset.downloaded").target("asset", id, Some(&head.title))).await;
    let mut res = StatusCode::FOUND.into_response();
    res.headers_mut().insert(header::LOCATION, HeaderValue::from_str(&url).map_err(AppError::internal)?);
    Ok(no_store(res))
}

// ------------------------------------------------------------------ attachments

#[derive(Serialize, sqlx::FromRow)]
pub struct AttachmentOut {
    id: Uuid,
    feature_id: Option<Uuid>,
    filename: String,
    content_type: String,
    size_bytes: i64,
    status: String,
    question_id: Option<String>,
    created_at: DateTime<Utc>,
}

const ATTACHMENT_COLUMNS: &str = "id, feature_id, filename, content_type, size_bytes, status, question_id, created_at";

/// Is the feature inside the caller's readable (or writable) rows?
async fn feature_in_scope(state: &AppState, p: Option<&geohub_policy::Principal>, asset_id: Uuid, fid: Uuid, write: bool) -> Result<()> {
    let (_, access) = acl::dataset_access(state, p, asset_id).await?;
    let scope = if write { &access.write_rows } else { &access.read_rows };
    let pred = row_predicate(scope, p, "f.props", "f.geom", 3);
    let sql = format!("SELECT {} FROM features f WHERE f.id = $1 AND f.asset_id = $2 AND NOT f.deleted", pred.sql);
    let q = sqlx::query_as::<_, (bool,)>(sqlx::AssertSqlSafe(sql)).bind(fid).bind(asset_id);
    match bind_all_as(q, &pred.binds).fetch_optional(&state.db).await? {
        Some((true,)) => Ok(()),
        Some((false,)) if write => Err(AppError::Forbidden("feature is outside your editable rows")),
        _ => Err(AppError::NotFound),
    }
}

pub async fn list_attachments(
    State(state): State<AppState>,
    MaybeAuth(p): MaybeAuth,
    Path((id, fid)): Path<(Uuid, Uuid)>,
) -> Result<Json<Vec<AttachmentOut>>> {
    if acl::asset_with_permission(&state, p.as_ref(), id).await?.0.live {
        return Ok(Json(Vec::new())); // view-only from the start: nothing was ever attached
    }
    feature_in_scope(&state, p.as_ref(), id, fid, false).await?;
    let rows = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {ATTACHMENT_COLUMNS} FROM attachments
          WHERE asset_id = $1 AND feature_id = $2 AND status = 'ready' ORDER BY created_at"
    )))
    .bind(id)
    .bind(fid)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

pub async fn create_attachment(
    State(state): State<AppState>,
    Auth(p): Auth,
    Path((id, fid)): Path<(Uuid, Uuid)>,
    Json(AttachReq { file: b, id: wanted, question_id }): Json<AttachReq>,
) -> Result<Response> {
    acl::ensure_writable(&acl::asset_with_permission(&state, Some(&p), id).await?.0)?;
    let s = storage(&state)?;
    let ext = check_upload(&state, &b)?;
    feature_in_scope(&state, Some(&p), id, fid, true).await?;
    let (head, _) = acl::asset_with_permission(&state, Some(&p), id).await?;
    if question_id.as_deref().is_some_and(|q| !valid_question_id(q)) {
        return Err(AppError::bad("invalid question_id"));
    }
    let known = match wanted {
        Some(aid) => started(&state, &p, id, fid, aid).await?,
        None => None,
    };
    if let Some(k) = known {
        if k.ready {
            return Ok(no_store(Json(json!({ "id": k.id, "status": "ready" })).into_response()));
        }
        return Ok(ticket(s, k.id, &k.key, &k.content_type));
    }
    check_quota(&state, head.org_id, b.size).await?;
    let aid = wanted.unwrap_or_else(Uuid::new_v4);
    let key = format!("org/{}/attachments/{}/{}.{}", head.org_id, id, aid, ext);
    sqlx::query("INSERT INTO attachments (id, asset_id, feature_id, storage_key, filename, content_type, size_bytes, created_by, question_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(aid)
        .bind(id)
        .bind(fid)
        .bind(&key)
        .bind(b.filename.trim())
        .bind(&b.content_type)
        .bind(b.size)
        .bind(p.user_id)
        .bind(question_id)
        .execute(&state.db)
        .await?;
    Ok(ticket(s, aid, &key, &b.content_type))
}

fn ticket(s: &Storage, aid: Uuid, key: &str, content_type: &str) -> Response {
    let url = s.presign_put(key, content_type);
    no_store(
        Json(json!({ "id": aid, "status": "pending", "upload_url": url, "method": "PUT", "headers": { "content-type": content_type } }))
            .into_response(),
    )
}

struct Started {
    id: Uuid,
    key: String,
    content_type: String,
    ready: bool,
}

/// The attachment of this feature that was started before under this id; the id of any other is refused.
/// The caller may edit the feature. An unfinished upload becomes theirs: on a shared device, the
/// next person to sign in sends what the last one left.
async fn started(state: &AppState, p: &geohub_policy::Principal, asset_id: Uuid, fid: Uuid, id: Uuid) -> Result<Option<Started>> {
    let row: Option<(bool, String, String, bool)> = sqlx::query_as(
        "SELECT asset_id = $2 AND feature_id IS NOT DISTINCT FROM $3, storage_key, content_type, status = 'ready' FROM attachments WHERE id = $1",
    )
    .bind(id)
    .bind(asset_id)
    .bind(fid)
    .fetch_optional(&state.db)
    .await?;
    match row {
        None => Ok(None),
        Some((true, key, content_type, ready)) => {
            sqlx::query("UPDATE attachments SET created_by = $2 WHERE id = $1 AND status = 'pending'")
                .bind(id)
                .bind(p.user_id)
                .execute(&state.db)
                .await?;
            Ok(Some(Started { id, key, content_type, ready }))
        }
        Some(_) => Err(AppError::Conflict("already exists".into())),
    }
}

pub async fn complete_attachment(State(state): State<AppState>, Auth(p): Auth, Path(aid): Path<Uuid>) -> Result<Json<AttachmentOut>> {
    let s = storage(&state)?;
    let (asset_id, key, created_by, status): (Uuid, String, Option<Uuid>, String) =
        sqlx::query_as("SELECT asset_id, storage_key, created_by, status FROM attachments WHERE id = $1")
            .bind(aid)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;
    if created_by != Some(p.user_id) {
        return Err(AppError::NotFound);
    }
    let select = format!("SELECT {ATTACHMENT_COLUMNS} FROM attachments WHERE id = $1");
    let stored = || sqlx::query_as::<_, AttachmentOut>(sqlx::AssertSqlSafe(select.clone())).bind(aid).fetch_one(&state.db);
    if status == "ready" {
        return Ok(Json(stored().await?)); // sent again: the first answer was lost
    }
    let size = s.head(&state.http, &key).await?.ok_or_else(|| AppError::bad("object not found; upload first"))? as i64;
    let (head, _) = acl::asset_with_permission(&state, Some(&p), asset_id).await?;
    let mut tx = state.db.begin().await?;
    let row: Option<AttachmentOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "UPDATE attachments SET status = 'ready', size_bytes = $2 WHERE id = $1 AND status = 'pending' RETURNING {ATTACHMENT_COLUMNS}"
    )))
    .bind(aid)
    .bind(size)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        drop(tx);
        return Ok(Json(stored().await?)); // another request completed it just now, and counted its size
    };
    sqlx::query("UPDATE organizations SET storage_used_bytes = storage_used_bytes + $2 WHERE id = $1")
        .bind(head.org_id)
        .bind(size)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(row))
}

pub async fn get_attachment(State(state): State<AppState>, MaybeAuth(p): MaybeAuth, Path(aid): Path<Uuid>) -> Result<Response> {
    let s = storage(&state)?;
    let (asset_id, fid, key, filename): (Uuid, Option<Uuid>, String, String) =
        sqlx::query_as("SELECT asset_id, feature_id, storage_key, filename FROM attachments WHERE id = $1 AND status = 'ready'")
            .bind(aid)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;
    match fid {
        Some(fid) => feature_in_scope(&state, p.as_ref(), asset_id, fid, false).await?,
        None => {
            acl::asset_with_permission(&state, p.as_ref(), asset_id).await?;
        }
    }
    let url = s.presign_get(&key, Some(&filename));
    let mut res = StatusCode::FOUND.into_response();
    res.headers_mut().insert(header::LOCATION, HeaderValue::from_str(&url).map_err(AppError::internal)?);
    Ok(no_store(res))
}

pub async fn delete_attachment(State(state): State<AppState>, Auth(p): Auth, Path(aid): Path<Uuid>) -> Result<Json<Value>> {
    let (asset_id, fid, key, size): (Uuid, Option<Uuid>, String, i64) = sqlx::query_as(
        "SELECT asset_id, feature_id, storage_key, CASE WHEN status = 'ready' THEN size_bytes ELSE 0 END FROM attachments WHERE id = $1",
    )
    .bind(aid)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    match fid {
        Some(fid) => feature_in_scope(&state, Some(&p), asset_id, fid, true).await?,
        None => {
            acl::require_permission(&state, Some(&p), asset_id, Permission::Edit).await?;
        }
    }
    let (head, _) = acl::asset_with_permission(&state, Some(&p), asset_id).await?;
    sqlx::query("DELETE FROM attachments WHERE id = $1").bind(aid).execute(&state.db).await?;
    sqlx::query("UPDATE organizations SET storage_used_bytes = GREATEST(storage_used_bytes - $2, 0) WHERE id = $1")
        .bind(head.org_id)
        .bind(size)
        .execute(&state.db)
        .await?;
    if let Some(s) = &state.storage {
        s.delete(&state.http, &key).await.ok();
    }
    Ok(Json(json!({ "ok": true })))
}
