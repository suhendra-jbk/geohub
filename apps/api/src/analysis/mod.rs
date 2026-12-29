//! Spatial analysis: tools that read one or two datasets in PostGIS and write a new dataset.
//!
//! A tool reads its inputs like every other reader: only the rows and fields the caller may see
//! take part. The result is an ordinary, private dataset of the caller; it is a copy and does not
//! follow later changes of its inputs.

pub mod jobs;
mod tools;

use geohub_policy::{DataAccess, FieldScope, Principal};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::acl::{self, AssetHead};
use crate::error::{AppError, Result};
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
    /// The part of each feature inside the polygons of `areas`.
    Clip { input: Uuid, areas: Uuid },
    /// A piece for each feature and polygon that overlap, with the attributes of both.
    Intersect { input: Uuid, areas: Uuid },
    /// One feature for each value of `field` (or one for all), with the number of features that
    /// went in and statistics of their number fields.
    Dissolve {
        input: Uuid,
        field: Option<String>,
        #[serde(default)]
        stats: Vec<Stat>,
    },
    /// Each feature with the attributes of one feature of `source`: of those it meets, or the
    /// nearest within `distance_m`.
    Join { input: Uuid, source: Uuid, distance_m: Option<f64> },
}

impl Tool {
    pub fn name(&self) -> &'static str {
        match self {
            Tool::Buffer { .. } => "buffer",
            Tool::Summarize { .. } => "summarize",
            Tool::Clip { .. } => "clip",
            Tool::Intersect { .. } => "intersect",
            Tool::Dissolve { .. } => "dissolve",
            Tool::Join { .. } => "join",
        }
    }

    /// What the feature history shows as the author.
    fn label(&self) -> &'static str {
        match self {
            Tool::Buffer { .. } => "Analisis: buffer",
            Tool::Summarize { .. } => "Analisis: ringkasan per area",
            Tool::Clip { .. } => "Analisis: clip",
            Tool::Intersect { .. } => "Analisis: intersect",
            Tool::Dissolve { .. } => "Analisis: dissolve",
            Tool::Join { .. } => "Analisis: gabung atribut",
        }
    }

    pub fn inputs(&self) -> Vec<Uuid> {
        match self {
            Tool::Buffer { input, .. } | Tool::Dissolve { input, .. } => vec![*input],
            Tool::Summarize { areas, features, .. } => vec![*areas, *features],
            Tool::Clip { input, areas } | Tool::Intersect { input, areas } => vec![*input, *areas],
            Tool::Join { input, source, .. } => vec![*input, *source],
        }
    }

    /// The statistics, and which input they are of.
    fn stats(&self) -> (&[Stat], usize) {
        match self {
            Tool::Summarize { stats, .. } => (stats, 1),
            Tool::Dissolve { stats, .. } => (stats, 0),
            _ => (&[], 0),
        }
    }

    /// Checks that need no database.
    pub fn check(&self) -> Result<()> {
        let distance = match self {
            Tool::Buffer { distance_m, .. } => Some(*distance_m),
            Tool::Join { distance_m, .. } => *distance_m,
            _ => None,
        };
        if distance.is_some_and(|d| !d.is_finite() || d <= 0.0 || d > MAX_DISTANCE_M) {
            return Err(AppError::bad("jarak harus lebih dari 0 dan paling jauh 100 km"));
        }
        let (stats, _) = self.stats();
        if stats.len() > MAX_STATS {
            return Err(AppError::bad(format!("paling banyak {MAX_STATS} statistik")));
        }
        if stats.iter().enumerate().any(|(i, s)| stats[..i].contains(s)) {
            return Err(AppError::bad("statistik yang sama dipilih dua kali"));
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
    // One message for a hidden and an unknown field.
    let find = |input: &Input, name: &str| -> Result<String> {
        let f = input.fields.iter().find(|f| f.name == name);
        f.map(|f| f.data_type.clone()).ok_or_else(|| AppError::bad(format!("kolom '{name}' tidak ditemukan")))
    };
    if let Tool::Dissolve { field: Some(f), .. } = tool {
        find(&out[0], f)?;
    }
    let (stats, of) = tool.stats();
    for s in stats {
        if !matches!(find(&out[of], &s.field)?.as_str(), "integer" | "decimal") {
            return Err(AppError::bad(format!("kolom '{}' bukan kolom angka", s.field)));
        }
    }
    // Besides the fields it copies, a tool adds the statistics, a count and a measure.
    let copied = if matches!(tool, Tool::Intersect { .. } | Tool::Join { .. }) { &out[..] } else { &out[..1] };
    if copied.iter().map(|i| i.fields.len()).sum::<usize>() + stats.len() + 2 > MAX_FIELDS {
        return Err(AppError::bad(format!("hasil akan melebihi {MAX_FIELDS} kolom")));
    }
    Ok(out)
}

/// The result of a tool, before it is written.
struct Output {
    geometry_type: &'static str,
    fields: Vec<FieldDef>,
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
        let j = |d: Value| tool(json!({ "tool": "join", "input": Uuid::nil(), "source": Uuid::nil(), "distance_m": d })).check();
        assert!(j(Value::Null).is_ok() && j(json!(5)).is_ok() && j(json!(0)).is_err());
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
}
