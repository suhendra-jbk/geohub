//! Analysis jobs. A job shares the import permits, so heavy work on the database stays bounded,
//! and keeps a heartbeat on its `analyses` row while queued or running. The result dataset and
//! the end of the job are written in one transaction: a failed job leaves nothing behind.

use geohub_policy::Principal;
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::task::JoinHandle;
use uuid::Uuid;

use super::{config, load_inputs, Tool};
use crate::audit::{self, Event};
use crate::auth::ReqMeta;
use crate::datasource::sync;
use crate::error::{AppError, Result};
use crate::fileimport::jobs::INTERRUPTED;
use crate::state::AppState;

/// Most analyses one user may have queued or running at once.
pub const MAX_ACTIVE: i64 = 3;

/// A queued analysis: the row is already `queued`.
pub struct Job {
    pub id: Uuid,
    pub tool: Tool,
    pub title: String,
    pub description: String,
    pub folder: Option<Uuid>,
    pub actor: Principal,
    pub meta: ReqMeta,
}

/// Runs `job` in the background.
pub fn spawn(state: &AppState, job: Job) {
    let state = state.clone();
    tokio::spawn(async move {
        let beat = heartbeat(&state, job.id);
        let res = run(&state, &job).await;
        beat.abort();
        finish(&state, &job, res).await;
    });
}

fn heartbeat(state: &AppState, id: Uuid) -> JoinHandle<()> {
    let db = state.db.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(sync::HEARTBEAT).await;
            sqlx::query("UPDATE analyses SET heartbeat_at = now() WHERE id = $1 AND status IN ('queued', 'running')")
                .bind(id)
                .execute(&db)
                .await
                .ok();
        }
    })
}

/// Fails queued or running analyses whose heartbeat stopped (all of them, or only `id`'s).
pub async fn reclaim_stale(db: &PgPool, id: Option<Uuid>) -> Result<()> {
    let n = sqlx::query(
        "UPDATE analyses SET status = 'error', message = $1, finished_at = now()
          WHERE status IN ('queued', 'running') AND heartbeat_at < now() - $2::interval AND ($3::uuid IS NULL OR id = $3)",
    )
    .bind(INTERRUPTED)
    .bind(sync::STALE_AFTER)
    .bind(id)
    .execute(db)
    .await?
    .rows_affected();
    if n > 0 {
        tracing::warn!(jobs = n, "analysis interrupted (no heartbeat)");
    }
    Ok(())
}

/// Hourly: fails stale analyses and forgets finished ones older than 24 hours.
pub async fn housekeeping(state: &AppState) -> Result<()> {
    reclaim_stale(&state.db, None).await?;
    sqlx::query("DELETE FROM analyses WHERE created_at < now() - interval '24 hours' AND status NOT IN ('queued', 'running')")
        .execute(&state.db)
        .await?;
    Ok(())
}

/// `Ok(None)` when the row left `queued` or `running` meanwhile (reclaimed or removed).
async fn run(state: &AppState, job: &Job) -> Result<Option<(Uuid, u64)>> {
    let _permit = state.ingest_permits.clone().acquire_owned().await.map_err(AppError::internal)?;
    let started = sqlx::query("UPDATE analyses SET status = 'running', heartbeat_at = now() WHERE id = $1 AND status = 'queued'")
        .bind(job.id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if started == 0 {
        return Ok(None);
    }
    // Access may have changed while the job waited.
    let inputs = load_inputs(state, &job.actor, &job.tool).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT set_config('statement_timeout', $1, true), set_config('geohub.actor_label', $2, true)")
        .bind(format!("{}s", state.config.import_timeout_secs))
        .bind(job.tool.label())
        .execute(&mut *tx)
        .await?;
    let (dataset,): (Uuid,) = sqlx::query_as(
        "INSERT INTO assets (org_id, owner_id, asset_type, title, description, tags, access, config, folder_id)
         VALUES ($1, $2, 'dataset', $3, $4, '{}', 'private', '{}', $5) RETURNING id",
    )
    .bind(job.actor.org_id)
    .bind(job.actor.user_id)
    .bind(&job.title)
    .bind(&job.description)
    .bind(job.folder)
    .fetch_one(&mut *tx)
    .await?;
    let (out, count) = super::tools::run(state, &mut tx, &job.actor, &job.tool, &inputs, dataset).await?;
    if count == 0 {
        return Err(AppError::bad("analisis tidak menghasilkan fitur"));
    }
    sqlx::query("UPDATE assets SET config = $2 WHERE id = $1").bind(dataset).bind(config(&job.tool, &out)).execute(&mut *tx).await?;
    crate::routes::features::refresh_extent(&mut tx, dataset).await?;
    let ended =
        sqlx::query("UPDATE analyses SET status = 'ok', result = $2, finished_at = clock_timestamp() WHERE id = $1 AND status = 'running'")
            .bind(job.id)
            .bind(json!({ "dataset_id": dataset, "count": count }))
            .execute(&mut *tx)
            .await?
            .rows_affected();
    if ended == 0 {
        return Ok(None);
    }
    tx.commit().await?;
    Ok(Some((dataset, count)))
}

async fn finish(state: &AppState, job: &Job, res: Result<Option<(Uuid, u64)>>) {
    let settings = serde_json::to_value(&job.tool).unwrap_or(Value::Null);
    let ev = match res {
        Ok(None) => return,
        Ok(Some((dataset, count))) => {
            Event::new("analysis.ok").target("asset", dataset, Some(&job.title)).details(json!({ "settings": settings, "count": count }))
        }
        Err(e) => {
            let message = sync::run_message(&e);
            let saved =
                sqlx::query("UPDATE analyses SET status = 'error', message = $2, finished_at = now() WHERE id = $1 AND status = 'running'")
                    .bind(job.id)
                    .bind(&message)
                    .execute(&state.db)
                    .await;
            if let Err(e) = saved {
                tracing::error!(error = %e, id = %job.id, "cannot record the end of an analysis");
            }
            Event::new("analysis.error")
                .target("analysis", job.id, Some(&job.title))
                .details(json!({ "settings": settings, "message": message }))
        }
    };
    audit::record(state, Some(&job.actor), Some(&job.meta), ev).await;
}
