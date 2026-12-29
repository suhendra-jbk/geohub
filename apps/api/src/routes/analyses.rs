//! Spatial analysis: a job on one or two datasets that writes a new, private dataset. Only the
//! person who started a job sees it (anyone else gets 404).

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use geohub_policy::Privilege;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::analysis::jobs::{self, Job, MAX_ACTIVE};
use crate::analysis::{load_inputs, Tool};
use crate::auth::{self, Auth, ReqMeta};
use crate::error::{AppError, Result};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct AnalysisIn {
    #[serde(flatten)]
    tool: Tool,
    title: String,
    description: Option<String>,
    folder: Option<Uuid>,
}

/// `POST /api/analyses`
pub async fn create(
    State(state): State<AppState>,
    Auth(p): Auth,
    meta: ReqMeta,
    Json(b): Json<AnalysisIn>,
) -> Result<(StatusCode, Json<Value>)> {
    auth::require(&p, Privilege::ContentCreate)?;
    let title = b.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("title must be 1-200 characters"));
    }
    let description = b.description.unwrap_or_default();
    if description.len() > 10_000 {
        return Err(AppError::bad("description too long (max 10000)"));
    }
    if let Some(f) = b.folder {
        crate::routes::folders::owned_folder(&state, p.user_id, f).await?;
    }
    load_inputs(&state, &p, &b.tool).await?;
    // The limit is checked in the same statement as the insert.
    let row: Option<(Uuid,)> = sqlx::query_as(
        "INSERT INTO analyses (org_id, user_id, tool)
         SELECT $1, $2, $3
          WHERE (SELECT count(*) FROM analyses WHERE user_id = $2 AND status IN ('queued', 'running')) < $4
         RETURNING id",
    )
    .bind(p.org_id)
    .bind(p.user_id)
    .bind(b.tool.name())
    .bind(MAX_ACTIVE)
    .fetch_optional(&state.db)
    .await?;
    let (id,) = row.ok_or_else(|| AppError::Conflict("tunggu analisis sebelumnya selesai".into()))?;
    jobs::spawn(&state, Job { id, tool: b.tool, title, description, folder: b.folder, actor: p, meta });
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))))
}

/// `GET /api/analyses/{id}`
pub async fn get(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    jobs::reclaim_stale(&state.db, Some(id)).await?;
    let (tool, status, message, result): (String, String, Option<String>, Option<Value>) =
        sqlx::query_as("SELECT tool, status, message, result FROM analyses WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(p.user_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "id": id, "tool": tool, "status": status, "message": message, "result": result })))
}
