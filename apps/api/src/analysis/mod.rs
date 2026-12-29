//! Spatial analysis: tools that read one or two datasets in PostGIS and write a new dataset.
//!
//! A tool reads its inputs like every other reader: only the rows and fields the caller may see
//! take part. The result is an ordinary, private dataset of the caller; it is a copy and does not
//! follow later changes of its inputs.

pub mod jobs;

use std::collections::HashSet;

use geohub_policy::{DataAccess, FieldScope, Principal};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::acl::{self, bind_all_as, row_predicate, AssetHead};
use crate::datasource::live::{self, FeatureRows, Want};
use crate::error::{AppError, Result};
use crate::fileimport::jobs::Family;
use crate::routes::features::masked_props;
use crate::routes::schema::{read_schema, FieldDef, MAX_FIELDS};
use crate::state::AppState;

pub const MAX_DISTANCE_M: f64 = 100_000.0;
pub const MAX_STATS: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StatOp {
    Sum,
    Avg,
    Min,
    Max,
}

impl StatOp {
    fn sql(self) -> &'static str {
        match self {
            StatOp::Sum => "sum",
            StatOp::Avg => "avg",
            StatOp::Min => "min",
            StatOp::Max => "max",
        }
    }

    /// The prefix of the result's field name, and the start of its label.
    fn label(self) -> (&'static str, &'static str) {
        match self {
            StatOp::Sum => ("total", "Total"),
            StatOp::Avg => ("rata", "Rata-rata"),
            StatOp::Min => ("min", "Minimum"),
            StatOp::Max => ("maks", "Maksimum"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stat {
    pub field: String,
    pub op: StatOp,
}

/// A tool and its settings, as the request sends them and `config.analysis` keeps them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "tool", rename_all = "lowercase")]
pub enum Tool {
    /// The area within `distance_m` of each feature.
    Buffer {
        input: Uuid,
        distance_m: f64,
        /// Merge areas that overlap into one feature.
        #[serde(default)]
        dissolve: bool,
    },
    /// What lies in each polygon of `areas`: the number of `features`, their length or area
    /// inside it, and statistics of their number fields.
    Summarize {
        areas: Uuid,
        features: Uuid,
        #[serde(default)]
        stats: Vec<Stat>,
    },
}

impl Tool {
    pub fn name(&self) -> &'static str {
        match self {
            Tool::Buffer { .. } => "buffer",
            Tool::Summarize { .. } => "summarize",
        }
    }

    /// What the feature history shows as the author.
    fn label(&self) -> &'static str {
        match self {
            Tool::Buffer { .. } => "Analisis: buffer",
            Tool::Summarize { .. } => "Analisis: ringkasan per area",
        }
    }

    pub fn inputs(&self) -> Vec<Uuid> {
        match self {
            Tool::Buffer { input, .. } => vec![*input],
            Tool::Summarize { areas, features, .. } => vec![*areas, *features],
        }
    }

    /// Checks that need no database.
    pub fn check(&self) -> Result<()> {
        match self {
            Tool::Buffer { distance_m, .. } => {
                if !distance_m.is_finite() || *distance_m <= 0.0 || *distance_m > MAX_DISTANCE_M {
                    return Err(AppError::bad("jarak harus lebih dari 0 dan paling jauh 100 km"));
                }
            }
            Tool::Summarize { stats, .. } => {
                if stats.len() > MAX_STATS {
                    return Err(AppError::bad(format!("paling banyak {MAX_STATS} statistik")));
                }
                if stats.iter().enumerate().any(|(i, s)| stats[..i].contains(s)) {
                    return Err(AppError::bad("statistik yang sama dipilih dua kali"));
                }
            }
        }
        Ok(())
    }
}

/// An input dataset as the caller may read it.
pub struct Input {
    head: AssetHead,
    access: DataAccess,
    fields: Vec<FieldDef>,
    table: bool,
}

impl Input {
    /// 404 for a dataset the caller cannot read, whatever the reason.
    pub async fn load(state: &AppState, p: &Principal, id: Uuid) -> Result<Input> {
        let (head, access) = match acl::dataset_access(state, Some(p), id).await {
            Err(AppError::Forbidden(_)) => return Err(AppError::NotFound),
            other => other?,
        };
        if !access.can_read() {
            return Err(AppError::NotFound);
        }
        let (config,): (Value,) = sqlx::query_as("SELECT config FROM assets WHERE id = $1").bind(id).fetch_one(&state.db).await?;
        let fields = read_schema(&config).into_iter().filter(|f| access.fields.allows(&f.name)).collect();
        Ok(Input { head, access, fields, table: config["kind"] == "table" || config["geometry_type"] == "none" })
    }

    /// The fields to copy: those of the schema the caller may read. A dataset without a schema
    /// gives all of its values that the caller may read (`None`: no limit).
    fn copied(&self) -> Option<Vec<String>> {
        if self.fields.is_empty() && self.access.fields == FieldScope::All {
            return None;
        }
        if self.fields.is_empty() {
            return self.access.fields.as_list();
        }
        Some(self.fields.iter().map(|f| f.name.clone()).collect())
    }

    /// The copied fields as fields of a new dataset, free of rules that belong to the source.
    fn new_fields(&self) -> Vec<FieldDef> {
        self.fields.iter().map(|f| FieldDef { nullable: true, default_value: None, relation: None, ..f.clone() }).collect()
    }
}

/// Checks a request against its inputs. The job does it again when it runs.
pub async fn load_inputs(state: &AppState, p: &Principal, tool: &Tool) -> Result<Vec<Input>> {
    tool.check()?;
    let mut out = Vec::new();
    for id in tool.inputs() {
        out.push(Input::load(state, p, id).await?);
    }
    if let Some(t) = out.iter().find(|i| i.table) {
        return Err(AppError::bad(format!("'{}' adalah tabel tanpa geometri", t.head.title)));
    }
    if let Tool::Summarize { stats, .. } = tool {
        for s in stats {
            let f = out[1].fields.iter().find(|f| f.name == s.field);
            // One message for a hidden and an unknown field.
            let f = f.ok_or_else(|| AppError::bad(format!("kolom '{}' tidak ditemukan", s.field)))?;
            if !matches!(f.data_type.as_str(), "integer" | "decimal") {
                return Err(AppError::bad(format!("kolom '{}' bukan kolom angka", s.field)));
            }
        }
        if out[0].fields.len() + stats.len() + 2 > MAX_FIELDS {
            return Err(AppError::bad(format!("hasil akan melebihi {MAX_FIELDS} kolom")));
        }
    }
    Ok(out)
}

/// The number of features with a geometry the caller sees, and their one geometry family.
async fn family(tx: &mut Transaction<'_, Postgres>, input: &Input, rows: &FeatureRows, p: &Principal, max: u64) -> Result<Family> {
    let pred = row_predicate(&input.access.read_rows, Some(p), "f.props", "f.geom", 2);
    let sql = format!(
        "SELECT count(*), COALESCE(array_agg(DISTINCT ST_Dimension(f.geom)), '{{}}')
           FROM {table} f WHERE f.asset_id = $1 AND NOT f.deleted AND f.geom IS NOT NULL AND {pred}",
        table = rows.table(2 + pred.binds.len()),
        pred = pred.sql
    );
    let q = sqlx::query_as::<_, (i64, Vec<i32>)>(sqlx::AssertSqlSafe(sql)).bind(input.head.id);
    let (n, dims) = rows.bind(bind_all_as(q, &pred.binds)).fetch_one(&mut **tx).await?;
    let title = &input.head.title;
    if n as u64 > max {
        return Err(AppError::bad(format!("'{title}' melebihi batas {max} fitur")));
    }
    match dims[..] {
        [] => Err(AppError::bad(format!("'{title}' tidak berisi fitur dengan geometri"))),
        [0] => Ok(Family::Point),
        [1] => Ok(Family::Line),
        [2] => Ok(Family::Polygon),
        _ => Err(AppError::bad(format!("'{title}' berisi campuran jenis geometri"))),
    }
}

/// The field that holds a result, with a name that is not taken yet.
fn add_field(fields: &mut Vec<FieldDef>, taken: &mut HashSet<String>, name: &str, alias: String, ty: &str) -> String {
    let base: String = name.chars().take(50).collect();
    let mut name = base.clone();
    let mut n = 2;
    while !taken.insert(name.to_lowercase()) {
        name = format!("{base}_{n}");
        n += 1;
    }
    fields.push(FieldDef {
        name: name.clone(),
        alias,
        data_type: ty.into(),
        nullable: true,
        description: String::new(),
        default_value: None,
        domain: None,
        relation: None,
    });
    name
}

/// A geometry PostGIS can overlay: an invalid one (a crossing outline) is repaired first.
fn valid(geom: &str) -> String {
    format!("CASE WHEN ST_IsValid({geom}) THEN {geom} ELSE ST_MakeValid({geom}) END")
}

/// The result of a tool, before it is written.
struct Output {
    geometry_type: &'static str,
    fields: Vec<FieldDef>,
}

/// Runs `tool` in `tx`: inserts the result as the features of `dataset` (an asset that exists
/// already) and returns its fields and the number of features.
async fn run(
    state: &AppState,
    tx: &mut Transaction<'_, Postgres>,
    p: &Principal,
    tool: &Tool,
    inputs: &[Input],
    dataset: Uuid,
) -> Result<(Output, u64)> {
    let max = state.config.import_max_rows;
    match tool {
        Tool::Buffer { distance_m, dissolve, .. } => {
            let input = &inputs[0];
            let rows = live::rows(state, &input.head, Want::All).await?;
            family(tx, input, &rows, p, max).await?;
            let mut fields = if *dissolve { vec![] } else { input.new_fields() };
            let count = dissolve.then(|| add_field(&mut fields, &mut HashSet::new(), "jumlah", "Jumlah fitur".into(), "integer"));
            // $1 dataset, $2 user, $3 source, $4 fields, $5 distance, $6 count field, then policy binds.
            let pred = row_predicate(&input.access.read_rows, Some(p), "f.props", "f.geom", 7);
            let buffers = format!(
                "SELECT ST_Buffer(f.geom::geography, $5)::geometry AS g, {props} AS p
                   FROM {table} f
                  WHERE f.asset_id = $3 AND NOT f.deleted AND f.geom IS NOT NULL AND {pred}",
                props = masked_props(4),
                table = rows.table(7 + pred.binds.len()),
                pred = pred.sql
            );
            let select = if *dissolve {
                // A cluster is a set of areas that touch: one feature each, with how many went in.
                format!(
                    "SELECT ST_Union(c.g) AS g, jsonb_build_object($6::text, count(*)) AS p
                       FROM (SELECT b.g, ST_ClusterDBSCAN(b.g, 0, 1) OVER () AS k FROM ({buffers}) b) c GROUP BY c.k"
                )
            } else {
                format!("SELECT b.g, b.p FROM ({buffers}) b WHERE $6::text IS NULL")
            };
            let sql = insert(&select);
            let q = sqlx::query_as::<_, (i64,)>(sqlx::AssertSqlSafe(sql))
                .bind(dataset)
                .bind(p.user_id)
                .bind(input.head.id)
                .bind(input.copied())
                .bind(distance_m)
                .bind(count);
            let (n,) = rows.bind(bind_all_as(q, &pred.binds)).fetch_one(&mut **tx).await.map_err(tool_error)?;
            Ok((Output { geometry_type: "MultiPolygon", fields }, n as u64))
        }
        Tool::Summarize { stats, .. } => {
            let (areas, items) = (&inputs[0], &inputs[1]);
            let area_rows = live::rows(state, &areas.head, Want::All).await?;
            let item_rows = live::rows(state, &items.head, Want::All).await?;
            if family(tx, areas, &area_rows, p, max).await? != Family::Polygon {
                return Err(AppError::bad(format!("'{}' harus berisi poligon", areas.head.title)));
            }
            let kind = family(tx, items, &item_rows, p, max).await?;

            let mut fields = areas.new_fields();
            let mut taken: HashSet<String> = fields.iter().map(|f| f.name.to_lowercase()).collect();
            let mut names = vec![add_field(&mut fields, &mut taken, "jumlah", "Jumlah fitur".into(), "integer")];
            let mut parts = vec!["($7::text[])[1], count(*)".to_string()];
            let inside = format!("ST_Intersection({}, {})::geography", valid("f.geom"), valid("s.geom"));
            let measure = match kind {
                Family::Point => "NULL::float8".to_string(),
                Family::Line => format!("ST_Length({inside})"),
                Family::Polygon => format!("ST_Area({inside})"),
            };
            if kind != Family::Point {
                let (name, alias) =
                    if kind == Family::Line { ("panjang_m", "Panjang di area (m)") } else { ("luas_m2", "Luas di area (m²)") };
                names.push(add_field(&mut fields, &mut taken, name, alias.into(), "decimal"));
                parts.push(format!("($7::text[])[{}], COALESCE(round(sum(i.m)::numeric, 2), 0)", names.len()));
            }
            for (k, s) in stats.iter().enumerate() {
                let (prefix, label) = s.op.label();
                let source = items.fields.iter().find(|f| f.name == s.field);
                let shown = source.map(|f| f.alias.trim()).filter(|a| !a.is_empty()).unwrap_or(&s.field);
                names.push(add_field(&mut fields, &mut taken, &format!("{prefix}_{}", s.field), format!("{label} {shown}"), "decimal"));
                // Values that are not numbers do not count.
                let v = format!("(i.props -> ($6::text[])[{}])", k + 1);
                let agg = format!("round({}(CASE WHEN jsonb_typeof({v}) = 'number' THEN {v}::numeric END), 6)", s.op.sql());
                let agg = if s.op == StatOp::Sum { format!("COALESCE({agg}, 0)") } else { agg };
                parts.push(format!("($7::text[])[{}], trim_scale({agg})", names.len()));
            }

            // $1 dataset, $2 user, $3 areas, $4 their fields, $5 features, $6 stat fields,
            // $7 result names, then the policy binds of both.
            let area_pred = row_predicate(&areas.access.read_rows, Some(p), "f.props", "f.geom", 8);
            let item_pred = row_predicate(&items.access.read_rows, Some(p), "s.props", "s.geom", 8 + area_pred.binds.len());
            let next = 8 + area_pred.binds.len() + item_pred.binds.len();
            let select = format!(
                "SELECT f.geom AS g, {props} || x.j AS p
                   FROM {area_table} f
                  CROSS JOIN LATERAL (
                        SELECT jsonb_build_object({parts}) AS j
                          FROM (SELECT s.props, {measure} AS m
                                  FROM {item_table} s
                                 WHERE s.asset_id = $5 AND NOT s.deleted AND s.geom && f.geom AND {item_pred}
                                   AND ST_Intersects({area_geom}, {item_geom})
                                   AND cardinality($6::text[]) >= 0) i
                         WHERE i.m IS NULL OR i.m > 0) x
                  WHERE f.asset_id = $3 AND NOT f.deleted AND f.geom IS NOT NULL AND {area_pred}",
                props = masked_props(4),
                area_table = area_rows.table(next),
                item_table = item_rows.table(next + usize::from(area_rows.is_live())),
                parts = parts.join(", "),
                area_geom = valid("f.geom"),
                item_geom = valid("s.geom"),
                area_pred = area_pred.sql,
                item_pred = item_pred.sql,
            );
            let sql = insert(&select);
            let stat_fields: Vec<&str> = stats.iter().map(|s| s.field.as_str()).collect();
            let q = sqlx::query_as::<_, (i64,)>(sqlx::AssertSqlSafe(sql))
                .bind(dataset)
                .bind(p.user_id)
                .bind(areas.head.id)
                .bind(areas.copied())
                .bind(items.head.id)
                .bind(stat_fields)
                .bind(&names);
            let q = bind_all_as(bind_all_as(q, &area_pred.binds), &item_pred.binds);
            let (n,) = item_rows.bind(area_rows.bind(q)).fetch_one(&mut **tx).await.map_err(tool_error)?;
            Ok((Output { geometry_type: "MultiPolygon", fields }, n as u64))
        }
    }
}

/// Stores the polygons `g` and properties `p` of `select` as features, and counts them.
fn insert(select: &str) -> String {
    format!(
        "WITH added AS (
            INSERT INTO features (asset_id, geom, props, created_by, updated_by)
            SELECT $1, ST_Multi(ST_Force2D(r.g)), r.p, $2, $2 FROM ({select}) r WHERE NOT ST_IsEmpty(r.g)
            RETURNING 1)
         SELECT count(*) FROM added"
    )
}

/// The two failures a user can do something about; the rest stays an internal error.
fn tool_error(e: sqlx::Error) -> AppError {
    let code = e.as_database_error().and_then(|d| d.code()).unwrap_or_default().to_string();
    match code.as_str() {
        "57014" => AppError::bad("analisis melebihi batas waktu; coba data yang lebih sedikit"),
        "XX000" => {
            tracing::warn!(error = %e, "spatial analysis failed in PostGIS");
            AppError::bad("ada geometri yang tidak dapat diproses; periksa data sumber")
        }
        _ => e.into(),
    }
}

/// The config of the result. Only ids of the inputs are kept: a title could tell people the
/// result is shared with about a dataset they cannot see.
fn config(tool: &Tool, out: &Output) -> Value {
    json!({
        "kind": "vector",
        "geometry_type": out.geometry_type,
        "schema": out.fields,
        "analysis": { "settings": tool, "at": chrono::Utc::now() },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(v: Value) -> Tool {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn a_buffer_needs_a_sensible_distance() {
        let b = |d: f64| tool(json!({ "tool": "buffer", "input": Uuid::nil(), "distance_m": d })).check();
        assert!(b(50.0).is_ok() && b(MAX_DISTANCE_M).is_ok());
        assert!(b(0.0).is_err() && b(-5.0).is_err() && b(MAX_DISTANCE_M + 1.0).is_err());
    }

    #[test]
    fn a_statistic_is_asked_for_once() {
        let t = |stats: Value| tool(json!({ "tool": "summarize", "areas": Uuid::nil(), "features": Uuid::nil(), "stats": stats })).check();
        assert!(t(json!([{ "field": "daya", "op": "sum" }, { "field": "daya", "op": "avg" }])).is_ok());
        assert!(t(json!([{ "field": "daya", "op": "sum" }, { "field": "daya", "op": "sum" }])).is_err());
        let many: Vec<Value> = (0..=MAX_STATS).map(|i| json!({ "field": format!("f{i}"), "op": "max" })).collect();
        assert!(t(json!(many)).is_err());
    }

    #[test]
    fn result_fields_never_replace_a_field_of_the_source() {
        let (mut fields, mut taken) = (vec![], HashSet::from(["jumlah".to_string(), "jumlah_2".to_string()]));
        assert_eq!(add_field(&mut fields, &mut taken, "Jumlah", "x".into(), "integer"), "Jumlah_3");
        assert_eq!(add_field(&mut fields, &mut taken, "luas_m2", "x".into(), "decimal"), "luas_m2");
        assert_eq!(fields.len(), 2);
    }
}
