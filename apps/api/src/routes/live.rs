//! Live datasets: create one from a data source, and what its source says now.

use axum::{
    extract::{Path, State},
    Json,
};
use geohub_policy::{Permission, Privilege};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::acl;
use crate::audit::{self, Event};
use crate::auth::{self, Auth, ReqMeta};
use crate::datasource::derive::{self, GeometryFrom};
use crate::datasource::live::{self, LiveConfig};
use crate::datasource::{self, sync, ConnectorCtx};
use crate::error::{AppError, Result};
use crate::routes::relations::GEOMETRY_TYPES;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct LiveIn {
    title: String,
    resource: String,
    geometry_field: Option<String>,
    geometry_from: Option<GeometryFrom>,
    folder: Option<Uuid>,
}

/// `POST /api/assets/{source}/datasource/live`: a view-only dataset that reads
/// the resource from its source each time. Without a geometry it is a table.
pub async fn create(
    State(state): State<AppState>,
    Auth(p): Auth,
    meta: ReqMeta,
    Path(source): Path<Uuid>,
    Json(b): Json<LiveIn>,
) -> Result<Json<Value>> {
    auth::require(&p, Privilege::ContentCreate)?;
    let (head, _) = acl::require_permission(&state, Some(&p), source, Permission::Manage).await?;
    if head.asset_type != "datasource" {
        return Err(AppError::bad("asset is not a data source"));
    }
    let title = b.title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("title must be 1-200 characters"));
    }
    if let Some(f) = b.folder {
        crate::routes::folders::owned_folder(&state, p.user_id, f).await?;
    }
    if !state.datasource_limiter.check(&p.user_id.to_string()) {
        return Err(AppError::RateLimited);
    }
    let (kind, settings, secrets) = datasource::load(&state, source).await?;
    let conn = datasource::build(&kind, &settings, &secrets, &ConnectorCtx::from_state(&state)?)?;
    let info = conn.describe(&b.resource).await?;
    if b.geometry_field.is_some() && b.geometry_field.as_ref() != info.geometry.as_ref().map(|g| &g.field) {
        return Err(AppError::bad("geometry_field is not the resource's geometry"));
    }
    if let Some(g) = &b.geometry_from {
        if b.geometry_field.is_some() {
            return Err(AppError::bad("use geometry_field or geometry_from, not both"));
        }
        if let Some(bad) = g.names().into_iter().find(|n| !info.fields.iter().any(|f| f.name == *n)) {
            return Err(AppError::bad(format!("{bad:?} is not a field of the resource")));
        }
        let known: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM spatial_ref_sys WHERE srid = $1)").bind(g.srid).fetch_one(&state.db).await?;
        if !known {
            return Err(AppError::bad(format!("EPSG:{} is not a known coordinate system", g.srid)));
        }
    }
    let cfg = LiveConfig {
        source_id: source,
        resource: b.resource.clone(),
        geometry_field: b.geometry_field,
        geometry_from: b.geometry_from,
        configured_by: p.user_id,
    };
    // Read once now: it proves that the source answers, and gives the geometry type and the extent.
    let set = live::read_source(&state.db, conn.as_ref(), &info, &cfg, &Default::default(), Uuid::nil()).await?;
    let native = info.geometry.as_ref().filter(|g| cfg.geometry_field.is_some() && GEOMETRY_TYPES.contains(&g.geometry_type.as_str()));
    let geometry_type = if let Some(g) = native {
        g.geometry_type.clone()
    } else if cfg.geometry_field.is_some() || cfg.geometry_from.is_some() {
        derive::dataset_type(set.types.iter().map(String::as_str)).ok_or_else(|| {
            AppError::bad("no geometry could be read from the chosen columns; check the columns and the coordinate system")
        })?
    } else {
        "none".into()
    };
    let mut schema = sync::schema_fields(&info, None);
    if let Some(c) = cfg.geometry_from.as_ref().and_then(GeometryFrom::consumed) {
        schema.retain(|f| f["name"] != c);
    }
    let config = json!({
        "kind": if geometry_type == "none" { "table" } else { "vector" },
        "geometry_type": geometry_type,
        "schema": schema,
        "live": cfg,
    });
    let e = set.extent();
    let (id,): (Uuid,) = sqlx::query_as(
        "INSERT INTO assets (org_id, owner_id, asset_type, title, description, tags, access, config, folder_id, extent)
         VALUES ($1, $2, 'dataset', $3, '', '{}', 'private', $4, $5,
                 CASE WHEN $6::float8 IS NOT NULL THEN ST_MakeEnvelope($6, $7, $8, $9, 4326) END) RETURNING id",
    )
    .bind(p.org_id)
    .bind(p.user_id)
    .bind(title)
    .bind(&config)
    .bind(b.folder)
    .bind(e.map(|e| e[0]))
    .bind(e.map(|e| e[1]))
    .bind(e.map(|e| e[2]))
    .bind(e.map(|e| e[3]))
    .fetch_one(&state.db)
    .await?;
    audit::record(
        &state,
        Some(&p),
        Some(&meta),
        Event::new("datasource.live").target("asset", id, Some(title)).details(json!({ "source": source, "kind": kind })),
    )
    .await;
    Ok(Json(json!({ "dataset_id": id })))
}

/// `GET /api/assets/{id}/live`: the source of a live dataset and how reading it goes, for its managers.
pub async fn status(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    let (head, _) = acl::require_permission(&state, Some(&p), id, Permission::Manage).await?;
    if !head.live {
        return Err(AppError::bad("this dataset is not read from a data source"));
    }
    let (config,): (Value,) = sqlx::query_as("SELECT config FROM assets WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let cfg = LiveConfig::of(&config).ok_or_else(|| AppError::internal("invalid config.live"))?;
    // The source is named only to people who can see it.
    let source = match acl::asset_with_permission(&state, Some(&p), cfg.source_id).await {
        Ok((h, _)) => json!({ "id": h.id, "title": h.title }),
        Err(_) => Value::Null,
    };
    Ok(Json(match live::read(&state, id).await {
        Ok(s) => json!({
            "source": source, "error": null, "rows": s.len(), "truncated": s.truncated,
            "unreadable": s.unreadable, "read_at": s.read_at,
        }),
        Err(e) => json!({ "source": source, "error": e }),
    }))
}
