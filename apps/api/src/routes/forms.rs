//! Forms: assets of type `form`, with a draft and published versions (tables `forms` and
//! `form_versions`; the rules of the questions are in `crate::forms`).
//!
//! Answers are features of the form's dataset and arrive through the sync protocol, so a form gives
//! no access and stores no data. Only managers and editors read the draft; everybody else sees the
//! published version.

use std::collections::HashMap;

use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use geohub_policy::{Permission, Principal, Privilege};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{types::Json as Jsonb, Postgres, Transaction};
use uuid::Uuid;

use crate::acl::{self, VISIBLE_SQL};
use crate::audit::{self, Event};
use crate::auth::{self, Auth, ReqMeta};
use crate::error::{AppError, Result};
use crate::forms::{self, Definition, Kind, Retired, Target};
use crate::routes::schema::{self, FieldDef, SchemaIn};
use crate::routes::{assets, folders, relations};
use crate::state::AppState;

/// One message for a dataset that is not there, not visible, not editable or not a dataset.
const BAD_DATASET: &str = "dataset_id must be a dataset you can edit";
const DATASET_GONE: &str = "the dataset of this form was deleted";
const STALE_DRAFT: &str = "the draft was changed in the meantime; load it again";
/// Location questions of a form that creates its own dataset.
const NEW_GEOMETRIES: &[&str] = &["Point", "LineString", "Polygon"];

#[derive(sqlx::FromRow)]
struct FormRow {
    dataset_id: Option<Uuid>,
    draft: Jsonb<Definition>,
    revision: i32,
    published_version: Option<i32>,
    published_revision: Option<i32>,
    retired: Jsonb<Retired>,
}

const FORM_COLUMNS: &str =
    "SELECT dataset_id, draft, revision, published_version, published_revision, retired FROM forms WHERE asset_id = $1";

async fn load(db: impl sqlx::PgExecutor<'_>, id: Uuid) -> Result<FormRow> {
    sqlx::query_as(FORM_COLUMNS).bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)
}

async fn require_form(state: &AppState, p: &Principal, id: Uuid, min: Permission) -> Result<(acl::AssetHead, Permission)> {
    let (head, perm) = acl::require_permission(state, Some(p), id, min).await?;
    if head.asset_type != "form" {
        return Err(AppError::bad("asset is not a form"));
    }
    Ok((head, perm))
}

/// Whether the caller may send features to this dataset, so a form of theirs can use it.
/// Imported and live datasets are read-only.
pub(crate) async fn can_collect(state: &AppState, p: &Principal, dataset: Uuid) -> Result<bool> {
    match acl::dataset_access(state, Some(p), dataset).await {
        Ok((head, access)) => Ok(!head.imported && access.permission >= Permission::Edit && access.can_write()),
        Err(AppError::NotFound | AppError::Forbidden(_) | AppError::BadRequest(_)) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Whether `form` is published, visible to the caller, and belongs to `dataset`.
pub(crate) async fn is_published_for(state: &AppState, p: &Principal, form: Uuid, dataset: Uuid) -> Result<bool> {
    match acl::asset_with_permission(state, Some(p), form).await {
        Ok((head, _)) if head.asset_type == "form" => {}
        Ok(_) | Err(AppError::NotFound) => return Ok(false),
        Err(e) => return Err(e),
    }
    Ok(sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM forms WHERE asset_id = $1 AND dataset_id = $2 AND published_version IS NOT NULL)")
        .bind(form)
        .bind(dataset)
        .fetch_one(&state.db)
        .await?)
}

// ------------------------------------------------------------------ create, read, save

#[derive(Deserialize)]
pub struct CreateIn {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    folder: Option<Uuid>,
    /// A form for a dataset that exists already. Without it, publishing creates the dataset.
    #[serde(default)]
    dataset_id: Option<Uuid>,
    #[serde(default)]
    questions: Vec<forms::Question>,
}

/// `POST /api/forms`
pub async fn create(State(state): State<AppState>, Auth(p): Auth, meta: ReqMeta, Json(b): Json<CreateIn>) -> Result<Json<Value>> {
    auth::require(&p, Privilege::ContentCreate)?;
    let title = assets::valid_title(&b.title)?;
    if b.description.len() > 10_000 {
        return Err(AppError::bad("description too long (max 10000)"));
    }
    let draft = Definition { questions: b.questions };
    forms::check_draft(&draft, &Retired::new())?;
    if let Some(f) = b.folder {
        folders::owned_folder(&state, p.user_id, f).await?;
    }
    if let Some(d) = b.dataset_id {
        if !can_collect(&state, &p, d).await? {
            return Err(AppError::bad(BAD_DATASET));
        }
    }
    let mut tx = state.db.begin().await?;
    let id = insert_asset(&mut tx, &p, "form", title, &b.description, &json!({}), b.folder).await?;
    sqlx::query("INSERT INTO forms (asset_id, dataset_id, draft) VALUES ($1, $2, $3)")
        .bind(id)
        .bind(b.dataset_id)
        .bind(Jsonb(&draft))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    audit::record(
        &state,
        Some(&p),
        Some(&meta),
        Event::new("asset.created").target("asset", id, Some(title)).details(json!({ "type": "form", "dataset": b.dataset_id })),
    )
    .await;
    describe(&state, &p, id, Permission::Manage).await
}

async fn insert_asset(
    tx: &mut Transaction<'_, Postgres>,
    p: &Principal,
    kind: &str,
    title: &str,
    description: &str,
    config: &Value,
    folder: Option<Uuid>,
) -> Result<Uuid> {
    Ok(sqlx::query_scalar(
        "INSERT INTO assets (org_id, owner_id, asset_type, title, description, access, config, folder_id)
         VALUES ($1, $2, $3, $4, $5, 'private', $6, $7) RETURNING id",
    )
    .bind(p.org_id)
    .bind(p.user_id)
    .bind(kind)
    .bind(title)
    .bind(description)
    .bind(config)
    .bind(folder)
    .fetch_one(&mut **tx)
    .await?)
}

/// `GET /api/assets/{id}/form`
pub async fn get(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    let (_, perm) = require_form(&state, &p, id, Permission::View).await?;
    describe(&state, &p, id, perm).await
}

async fn describe(state: &AppState, p: &Principal, id: Uuid, perm: Permission) -> Result<Json<Value>> {
    #[derive(sqlx::FromRow)]
    struct Version {
        version: i32,
        definition: Value,
        published_at: DateTime<Utc>,
    }
    let f = load(&state.db, id).await?;
    let published: Option<Version> =
        sqlx::query_as("SELECT version, definition, published_at FROM form_versions WHERE form_id = $1 AND version = $2")
            .bind(id)
            .bind(f.published_version)
            .fetch_optional(&state.db)
            .await?;
    // The dataset is named only to people who can see it.
    let (state_name, title) = match f.dataset_id {
        None if f.published_version.is_some() => ("deleted", None),
        None => ("none", None),
        Some(d) => match acl::asset_with_permission(state, Some(p), d).await {
            Ok((head, _)) => ("ok", Some(head.title)),
            Err(AppError::NotFound) => ("no_access", None),
            Err(e) => return Err(e),
        },
    };
    let mut out = json!({
        "id": id,
        "dataset_id": f.dataset_id,
        "dataset_title": title,
        "dataset_state": state_name,
        "published": published.map(|v| json!({ "version": v.version, "definition": v.definition, "published_at": v.published_at })),
    });
    if perm >= Permission::Edit {
        out["draft"] = json!(f.draft.0);
        out["revision"] = json!(f.revision);
        out["changed"] = json!(f.published_revision != Some(f.revision));
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct DraftIn {
    /// The revision the changes were made on.
    revision: i32,
    questions: Vec<forms::Question>,
}

/// `PUT /api/assets/{id}/form/draft`
pub async fn save_draft(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>, Json(b): Json<DraftIn>) -> Result<Json<Value>> {
    require_form(&state, &p, id, Permission::Edit).await?;
    let draft = Definition { questions: b.questions };
    forms::check_draft(&draft, &load(&state.db, id).await?.retired)?;
    let revision: Option<i32> =
        sqlx::query_scalar("UPDATE forms SET draft = $2, revision = revision + 1 WHERE asset_id = $1 AND revision = $3 RETURNING revision")
            .bind(id)
            .bind(Jsonb(&draft))
            .bind(b.revision)
            .fetch_optional(&state.db)
            .await?;
    let Some(revision) = revision else { return Err(AppError::Conflict(STALE_DRAFT.into())) };
    sqlx::query("UPDATE assets SET updated_at = now() WHERE id = $1").bind(id).execute(&state.db).await?;
    Ok(Json(json!({ "revision": revision })))
}

/// `GET /api/assets/{id}/forms`: the published forms of a dataset the caller can see.
pub async fn of_dataset(State(state): State<AppState>, Auth(p): Auth, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    acl::require_permission(&state, Some(&p), id, Permission::View).await?;
    let (uid, org, admin, teams) = acl::visible_binds(Some(&p));
    let sql = format!(
        "SELECT a.id, a.title, f.published_version FROM forms f JOIN assets a ON a.id = f.asset_id
          WHERE f.dataset_id = $5 AND f.published_version IS NOT NULL AND {VISIBLE_SQL} ORDER BY a.title, a.id"
    );
    let rows: Vec<(Uuid, String, i32)> =
        sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(uid).bind(org).bind(admin).bind(&teams).bind(id).fetch_all(&state.db).await?;
    Ok(Json(rows.into_iter().map(|(id, title, version)| json!({ "id": id, "title": title, "version": version })).collect()))
}

// ------------------------------------------------------------------ publish

#[derive(Deserialize)]
pub struct NewDataset {
    title: String,
    #[serde(default)]
    folder: Option<Uuid>,
}

#[derive(Deserialize)]
pub struct PublishIn {
    /// The draft to publish. Sending the same one again returns the version it became.
    revision: i32,
    /// The first time, for a form without a dataset.
    #[serde(default)]
    dataset: Option<NewDataset>,
}

/// `POST /api/assets/{id}/form/publish`: the dataset (created or extended), the link to it and the
/// version are one transaction, so a failure leaves nothing behind.
pub async fn publish(
    State(state): State<AppState>,
    Auth(p): Auth,
    meta: ReqMeta,
    Path(id): Path<Uuid>,
    Json(b): Json<PublishIn>,
) -> Result<Json<Value>> {
    let (head, perm) = require_form(&state, &p, id, Permission::Edit).await?;
    let known = load(&state.db, id).await?.dataset_id;

    let mut tx = state.db.begin().await?;
    // The dataset first, like the schema editor, which goes on to the forms of the dataset it changes.
    let config: Option<Value> = match known {
        Some(d) => Some(schema::lock(&mut tx, d).await?),
        None => None,
    };
    let f: FormRow = sqlx::query_as(sqlx::AssertSqlSafe(format!("{FORM_COLUMNS} FOR UPDATE")))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
    if f.published_revision == Some(b.revision) && f.revision == b.revision {
        drop(tx);
        return describe(&state, &p, id, perm).await; // sent twice, or the first answer was lost
    }
    if f.revision != b.revision || f.dataset_id != known {
        return Err(AppError::Conflict(STALE_DRAFT.into()));
    }
    if known.is_none() && f.published_version.is_some() {
        return Err(AppError::Conflict(DATASET_GONE.into()));
    }
    let before: Option<Jsonb<Definition>> = sqlx::query_scalar("SELECT definition FROM form_versions WHERE form_id = $1 AND version = $2")
        .bind(id)
        .bind(f.published_version)
        .fetch_optional(&mut *tx)
        .await?;
    let before = before.map(|b| b.0);

    let (dataset, changes) = match (known, &config) {
        (Some(d), Some(config)) => {
            if !can_collect(&state, &p, d).await? {
                return Err(AppError::Forbidden("edit permission on the dataset required"));
            }
            (d, extend_dataset(&state, &mut tx, &p, d, config, &f, before.as_ref()).await?)
        }
        _ => {
            if perm < Permission::Manage {
                return Err(AppError::Forbidden("manage permission required"));
            }
            auth::require(&p, Privilege::ContentCreate)?;
            let new = b.dataset.as_ref().ok_or_else(|| AppError::bad("dataset.title is required to create the dataset of the form"))?;
            (create_dataset(&state, &mut tx, &p, new, &f).await?, None)
        }
    };

    let next = forms::published(&f.draft);
    let version = f.published_version.unwrap_or(0) + 1;
    sqlx::query("INSERT INTO form_versions (form_id, version, definition, published_by) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(version)
        .bind(Jsonb(&next))
        .bind(p.user_id)
        .execute(&mut *tx)
        .await?;
    // The settings that moved to the dataset leave the draft too, so its schema stays the only copy.
    sqlx::query(
        "UPDATE forms SET dataset_id = $2, draft = $3, published_version = $4, published_revision = revision, retired = $5 WHERE asset_id = $1",
    )
    .bind(id)
    .bind(dataset)
    .bind(Jsonb(&next))
    .bind(version)
    .bind(Jsonb(forms::retire(&f.retired, before.as_ref(), &next)))
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE assets SET updated_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;

    if known.is_none() {
        let title = b.dataset.as_ref().map(|d| d.title.trim());
        let ev = Event::new("asset.created").target("asset", dataset, title);
        audit::record(&state, Some(&p), Some(&meta), ev.details(json!({ "type": "dataset", "access": "private", "form": id }))).await;
    }
    if let Some(changes) = changes {
        schema::record_change(&state, &p, &meta, dataset, changes).await;
    }
    audit::record(
        &state,
        Some(&p),
        Some(&meta),
        Event::new("form.published").target("asset", id, Some(&head.title)).details(json!({ "version": version, "dataset": dataset })),
    )
    .await;
    describe(&state, &p, id, perm).await
}

async fn create_dataset(
    state: &AppState,
    tx: &mut Transaction<'_, Postgres>,
    p: &Principal,
    new: &NewDataset,
    f: &FormRow,
) -> Result<Uuid> {
    let title = assets::valid_title(&new.title)?;
    if let Some(folder) = new.folder {
        folders::owned_folder(state, p.user_id, folder).await?;
    }
    let fields = forms::plan(&f.draft, None, None, &f.retired)?;
    schema::check_fields(&fields)?;
    let geometry = match f.draft.questions.iter().find(|q| q.kind == Kind::Location) {
        None => "none",
        Some(q) => {
            let g = q.geometry.as_deref().unwrap_or("Point");
            if !NEW_GEOMETRIES.contains(&g) {
                return Err(AppError::bad(format!("geometry of the location question: use {}", NEW_GEOMETRIES.join(", "))));
            }
            g
        }
    };
    let config = json!({ "kind": if geometry == "none" { "table" } else { "vector" }, "geometry_type": geometry, "schema": fields });
    insert_asset(tx, p, "dataset", title, "", &config, new.folder).await
}

/// Adds the columns and settings the draft asks for. Needs manage on the dataset, but only then.
async fn extend_dataset(
    state: &AppState,
    tx: &mut Transaction<'_, Postgres>,
    p: &Principal,
    dataset: Uuid,
    config: &Value,
    f: &FormRow,
    before: Option<&Definition>,
) -> Result<Option<Value>> {
    let current: Vec<FieldDef> = schema::read_schema(config);
    let geometry = config.get("geometry_type").and_then(Value::as_str).unwrap_or("Point");
    let target = Target { fields: &current, geometry: (!relations::is_table(config)).then_some(geometry) };
    let fields = forms::plan(&f.draft, Some(&target), before, &f.retired)?;
    if serde_json::to_value(&fields).ok() == serde_json::to_value(&current).ok() {
        return Ok(None);
    }
    acl::require_permission(state, Some(p), dataset, Permission::Manage).await.map_err(|e| match e {
        AppError::Forbidden(_) => AppError::Forbidden("manage permission on the dataset is required to change its columns"),
        e => e,
    })?;
    schema::apply(tx, p, dataset, config, SchemaIn::fields_only(fields)).await.map(Some)
}

/// Follows columns renamed by the schema editor in the drafts and the published versions of a
/// dataset's forms. An open draft gets a new revision, so saving over it with the old names fails.
pub(crate) async fn rename_columns(tx: &mut Transaction<'_, Postgres>, dataset: Uuid, renames: &HashMap<String, String>) -> Result<()> {
    #[derive(sqlx::FromRow)]
    struct Row {
        asset_id: Uuid,
        draft: Jsonb<Definition>,
        version: Option<i32>,
        definition: Option<Jsonb<Definition>>,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT f.asset_id, f.draft, v.version, v.definition FROM forms f
           LEFT JOIN form_versions v ON v.form_id = f.asset_id AND v.version = f.published_version
          WHERE f.dataset_id = $1 ORDER BY f.asset_id FOR UPDATE OF f",
    )
    .bind(dataset)
    .fetch_all(&mut **tx)
    .await?;
    for mut r in rows {
        if forms::rename_columns(&mut r.draft, renames) {
            sqlx::query(
                "UPDATE forms SET draft = $2, revision = revision + 1,
                        published_revision = CASE WHEN published_revision = revision THEN revision + 1 ELSE published_revision END
                  WHERE asset_id = $1",
            )
            .bind(r.asset_id)
            .bind(&r.draft)
            .execute(&mut **tx)
            .await?;
        }
        if let Some(mut d) = r.definition {
            if forms::rename_columns(&mut d, renames) {
                sqlx::query("UPDATE form_versions SET definition = $3 WHERE form_id = $1 AND version = $2")
                    .bind(r.asset_id)
                    .bind(r.version)
                    .bind(&d)
                    .execute(&mut **tx)
                    .await?;
            }
        }
    }
    Ok(())
}
