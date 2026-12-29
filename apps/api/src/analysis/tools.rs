//! The SQL of the tools. Each one is a SELECT of a geometry `g` and properties `p`, stored by
//! [`Query::store`]. `f` is always the first input and `s` the second.

use std::collections::HashSet;

use geohub_policy::Principal;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{Input, Output, Stat, StatOp, Tool};
use crate::acl::{bind_all_as, row_predicate};
use crate::datasource::live::{self, FeatureRows, Want};
use crate::error::{AppError, Result};
use crate::fileimport::jobs::Family;
use crate::routes::features::masked_props;
use crate::routes::schema::FieldDef;
use crate::state::AppState;

/// The geometry of an input: one family, and whether any of its features has several parts.
#[derive(Clone, Copy)]
struct Shape {
    family: Family,
    multi: bool,
}

impl Shape {
    const POLYGONS: Shape = Shape { family: Family::Polygon, multi: true };

    /// Lines and polygons are always stored as Multi; points only when one has several parts.
    fn is_multi(self) -> bool {
        self.multi || self.family != Family::Point
    }

    fn geometry_type(self) -> &'static str {
        match self.family {
            Family::Point if self.multi => "MultiPoint",
            Family::Point => "Point",
            Family::Line => "MultiLineString",
            Family::Polygon => "MultiPolygon",
        }
    }

    /// The type number of `ST_CollectionExtract`: the parts of this family. An overlay can also
    /// give the points and lines where shapes only touch.
    fn extract(self) -> u8 {
        match self.family {
            Family::Point => 1,
            Family::Line => 2,
            Family::Polygon => 3,
        }
    }
}

/// An input with its rows, checked: it has features, not too many, of one geometry family.
struct Source<'a> {
    input: &'a Input,
    rows: FeatureRows,
    shape: Shape,
}

impl<'a> Source<'a> {
    async fn open(state: &AppState, tx: &mut Transaction<'_, Postgres>, p: &Principal, input: &'a Input) -> Result<Source<'a>> {
        let rows = live::rows(state, &input.head, Want::All).await?;
        let pred = row_predicate(&input.access.read_rows, Some(p), "f.props", "f.geom", 2);
        let sql = format!(
            "SELECT count(*), COALESCE(array_agg(DISTINCT ST_Dimension(f.geom)), '{{}}'),
                    COALESCE(bool_or(GeometryType(f.geom) LIKE 'MULTI%'), FALSE)
               FROM {table} f WHERE f.asset_id = $1 AND NOT f.deleted AND f.geom IS NOT NULL AND {pred}",
            table = rows.table(2 + pred.binds.len()),
            pred = pred.sql
        );
        let q = sqlx::query_as::<_, (i64, Vec<i32>, bool)>(sqlx::AssertSqlSafe(sql)).bind(input.head.id);
        let (n, dims, multi) = rows.bind(bind_all_as(q, &pred.binds)).fetch_one(&mut **tx).await?;
        let title = &input.head.title;
        let max = state.config.import_max_rows;
        if n as u64 > max {
            return Err(AppError::bad(format!("'{title}' melebihi batas {max} fitur")));
        }
        let family = match dims[..] {
            [] => return Err(AppError::bad(format!("'{title}' tidak berisi fitur dengan geometri"))),
            [0] => Family::Point,
            [1] => Family::Line,
            [2] => Family::Polygon,
            _ => return Err(AppError::bad(format!("'{title}' berisi campuran jenis geometri"))),
        };
        Ok(Source { input, rows, shape: Shape { family, multi } })
    }

    /// The areas of a tool have to be polygons.
    fn must_be_polygons(&self) -> Result<()> {
        if self.shape.family != Family::Polygon {
            return Err(AppError::bad(format!("'{}' harus berisi poligon", self.input.head.title)));
        }
        Ok(())
    }
}

/// The second input, as copied by [`load_second`]: only what the caller sees, with valid
/// geometries and an index of its own. In the shared `features` table every lookup would go
/// through the features of all datasets.
const SECOND: &str = "analysis_second";

async fn load_second(tx: &mut Transaction<'_, Postgres>, p: &Principal, s: &Source<'_>) -> Result<()> {
    let create = format!("CREATE TEMP TABLE {SECOND} (seq BIGINT, geom geometry(Geometry, 4326), props JSONB) ON COMMIT DROP");
    sqlx::query(sqlx::AssertSqlSafe(create)).execute(&mut **tx).await?;
    let pred = row_predicate(&s.input.access.read_rows, Some(p), "f.props", "f.geom", 2);
    let sql = format!(
        "WITH added AS (
            INSERT INTO {SECOND} (seq, geom, props)
            SELECT f.seq, {geom}, f.props FROM {table} f
             WHERE f.asset_id = $1 AND NOT f.deleted AND f.geom IS NOT NULL AND {pred}
            RETURNING 1)
         SELECT count(*) FROM added",
        geom = valid("f.geom"),
        table = s.rows.table(2 + pred.binds.len()),
        pred = pred.sql
    );
    let q = sqlx::query_as::<_, (i64,)>(sqlx::AssertSqlSafe(sql)).bind(s.input.head.id);
    s.rows.bind(bind_all_as(q, &pred.binds)).fetch_one(&mut **tx).await.map_err(tool_error)?;
    for sql in [format!("CREATE INDEX ON {SECOND} USING gist (geom)"), format!("ANALYZE {SECOND}")] {
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&mut **tx).await?;
    }
    Ok(())
}

/// The parts of a tool's SELECT that carry the caller's access to the first input.
struct Parts {
    /// The rows the caller sees, as `f` with `seq`, `geom`, `props` and `v` (the valid geometry).
    f: String,
    /// The properties of `f` the caller sees.
    props: String,
}

/// What a tool's SELECT can refer to, besides [`Parts`] and [`SECOND`]: `$5` and `$6` are lists
/// of field names (`old` in an input, `new` in the result) and `$7` is a distance.
struct Query<'a> {
    p: &'a Principal,
    dataset: Uuid,
    max: u64,
    f: &'a Source<'a>,
    old: Vec<String>,
    new: Vec<String>,
    distance: Option<f64>,
    /// The function that measures a result, and the place of its field in `new`.
    size: Option<(&'static str, usize)>,
}

impl Query<'_> {
    /// Stores what `select` gives as features of the dataset, and counts them.
    async fn store(self, tx: &mut Transaction<'_, Postgres>, multi: bool, select: impl FnOnce(&Parts) -> String) -> Result<u64> {
        let pred = row_predicate(&self.f.input.access.read_rows, Some(self.p), "f.props", "f.geom", 8);
        let parts = Parts {
            // OFFSET 0 keeps the geometry from being checked again for every use of `v`.
            f: format!(
                "(SELECT f.seq, f.geom, f.props, {v} AS v FROM {table} f
                   WHERE f.asset_id = $3 AND NOT f.deleted AND f.geom IS NOT NULL AND {pred} OFFSET 0) f",
                v = valid("f.geom"),
                table = self.f.rows.table(8 + pred.binds.len()),
                pred = pred.sql
            ),
            props: masked_props(4),
        };
        // OFFSET 0 again: `g` is used twice here, and is the expensive part.
        let geom = if multi { "ST_Multi(ST_Force2D(r.g))" } else { "ST_Force2D(r.g)" };
        let sql = format!(
            "WITH added AS (
                INSERT INTO features (asset_id, geom, props, created_by, updated_by)
                SELECT $1, {geom}, {props}, $2, $2 FROM (SELECT * FROM ({select}) q OFFSET 0) r WHERE NOT ST_IsEmpty(r.g) LIMIT {limit}
                RETURNING 1)
             SELECT count(*) FROM added",
            props = match self.size {
                Some((measure, at)) =>
                    format!("r.p || jsonb_build_object(($6::text[])[{at}], round({measure}(r.g::geography)::numeric, 2))"),
                None => "r.p".into(),
            },
            select = select(&parts),
            limit = self.max + 1
        );
        let q = sqlx::query_as::<_, (i64,)>(sqlx::AssertSqlSafe(sql))
            .bind(self.dataset)
            .bind(self.p.user_id)
            .bind(self.f.input.head.id)
            .bind(self.f.input.copied())
            .bind(&self.old)
            .bind(&self.new)
            .bind(self.distance);
        let (n,) = self.f.rows.bind(bind_all_as(q, &pred.binds)).fetch_one(&mut **tx).await.map_err(tool_error)?;
        if n as u64 > self.max {
            return Err(AppError::bad(format!("hasilnya melebihi batas {} fitur", self.max)));
        }
        Ok(n as u64)
    }
}

/// The fields of a result. A field never takes the name of one that is there already.
#[derive(Default)]
struct Fields {
    list: Vec<FieldDef>,
    taken: HashSet<String>,
}

impl Fields {
    fn new(list: Vec<FieldDef>) -> Self {
        Fields { taken: list.iter().map(|f| f.name.to_lowercase()).collect(), list }
    }

    /// Adds `field`, under another name when its own is taken, and returns the name.
    fn push(&mut self, mut field: FieldDef) -> String {
        let base: String = field.name.chars().take(50).collect();
        let mut n = 2;
        while !self.taken.insert(field.name.to_lowercase()) {
            field.name = format!("{base}_{n}");
            n += 1;
        }
        // Two columns with the same title cannot be told apart either.
        let title = field.alias.trim().to_string();
        let mut n = 2;
        while !title.is_empty() && self.list.iter().any(|f| f.alias.trim().eq_ignore_ascii_case(&field.alias)) {
            field.alias = format!("{title} ({n})");
            n += 1;
        }
        let name = field.name.clone();
        self.list.push(field);
        name
    }

    fn add(&mut self, name: String, alias: String, ty: &str) -> String {
        self.push(FieldDef {
            name,
            alias,
            data_type: ty.into(),
            nullable: true,
            description: String::new(),
            default_value: None,
            domain: None,
            relation: None,
        })
    }

    fn count(&mut self) -> String {
        self.add("jumlah".into(), "Jumlah fitur".into(), "integer")
    }

    /// Adds the field for the area or length of a result; a point has none.
    fn size(&mut self, family: Family, new: &mut Vec<String>) -> Option<(&'static str, usize)> {
        let (measure, name, alias) = match family {
            Family::Point => return None,
            Family::Line => ("ST_Length", "panjang_m", "Panjang (m)"),
            Family::Polygon => ("ST_Area", "luas_m2", "Luas (m²)"),
        };
        new.push(self.add(name.into(), alias.into(), "decimal"));
        Some((measure, new.len()))
    }

    /// Adds the fields of `input` and returns their names there and here.
    fn adopt(&mut self, input: &Input) -> (Vec<String>, Vec<String>) {
        input.new_fields().into_iter().map(|f| (f.name.clone(), self.push(f))).unzip()
    }

    /// Adds a field for each statistic, and to `parts` the aggregate over `i.props`. Its source is
    /// at the same place in `$5` as in `stats`, its result at the place of its name in `$6`.
    fn stats(&mut self, stats: &[Stat], input: &Input, new: &mut Vec<String>, parts: &mut Vec<String>) {
        for (k, s) in stats.iter().enumerate() {
            let (prefix, label) = s.op.label();
            let alias = input.fields.iter().find(|f| f.name == s.field).map(|f| f.alias.trim()).filter(|a| !a.is_empty());
            new.push(self.add(format!("{prefix}_{}", s.field), format!("{label} {}", alias.unwrap_or(&s.field)), "decimal"));
            // Values that are not numbers do not count.
            let v = format!("(i.props -> ($5::text[])[{}])", k + 1);
            let agg = format!("round({}(CASE WHEN jsonb_typeof({v}) = 'number' THEN {v}::numeric END), 6)", s.op.sql());
            let agg = if s.op == StatOp::Sum { format!("COALESCE({agg}, 0)") } else { agg };
            parts.push(format!("($6::text[])[{}], trim_scale({agg})", new.len()));
        }
    }
}

/// A geometry PostGIS can overlay: an invalid one (a crossing outline) is repaired first.
fn valid(geom: &str) -> String {
    format!("CASE WHEN ST_IsValid({geom}) THEN {geom} ELSE ST_MakeValid({geom}) END")
}

/// The features of the second input that share a point with `f`.
const MEETING: &str = "FROM analysis_second s WHERE s.geom && f.geom AND ST_Intersects(f.v, s.geom)";

/// The properties of `s`, under their names in the result.
const ADOPTED: &str = "(SELECT COALESCE(jsonb_object_agg(m.n, s.props -> m.o), '{}'::jsonb)
                          FROM unnest($5::text[], $6::text[]) m(o, n) WHERE s.props ? m.o)";

/// One feature for each `k` of `rows` (`g`, `props`, `k`, and `p`, the properties to copy). It
/// keeps the properties that all its features have the same, so a group of one keeps them all.
/// The halves meet in a GROUP BY: PostgreSQL cannot estimate the groups and would pick a nested
/// loop for a join, which takes minutes for thousands of groups.
fn merged(rows: &str, union: &str, parts: &str) -> String {
    format!(
        "WITH i AS MATERIALIZED (SELECT q.*, count(*) OVER (PARTITION BY q.k) AS n FROM ({rows}) q),
              u AS (SELECT i.k, {union} AS g, jsonb_build_object({parts}) AS p FROM i GROUP BY i.k),
              same AS (
                SELECT e.k, jsonb_object_agg(e.key, e.v::jsonb) AS p
                  FROM (SELECT i.k, j.key, min(j.value::text COLLATE \"C\") AS v
                          FROM i CROSS JOIN LATERAL jsonb_each(i.p) j
                         GROUP BY i.k, j.key
                        HAVING count(*) = min(i.n) AND min(j.value::text COLLATE \"C\") = max(j.value::text COLLATE \"C\")) e
                 GROUP BY e.k)
         SELECT (array_agg(x.g) FILTER (WHERE x.g IS NOT NULL))[1] AS g,
                COALESCE((array_agg(x.p) FILTER (WHERE x.g IS NULL))[1], '{{}}'::jsonb)
                    || (array_agg(x.p) FILTER (WHERE x.g IS NOT NULL))[1] AS p
           FROM (SELECT u.k, u.g, u.p FROM u UNION ALL SELECT same.k, NULL, same.p FROM same) x
          GROUP BY x.k"
    )
}

/// Runs `tool` in `tx`: inserts the result as the features of `dataset` (an asset that exists
/// already) and returns its fields and the number of features.
pub(super) async fn run(
    state: &AppState,
    tx: &mut Transaction<'_, Postgres>,
    p: &Principal,
    tool: &Tool,
    inputs: &[Input],
    dataset: Uuid,
) -> Result<(Output, u64)> {
    let f = Source::open(state, tx, p, &inputs[0]).await?;
    let s = match inputs.get(1) {
        Some(i) => Some(Source::open(state, tx, p, i).await?),
        None => None,
    };
    if let Some(s) = &s {
        load_second(tx, p, s).await?;
    }
    let query = |old: Vec<String>, new: Vec<String>, distance: Option<f64>, size: Option<(&'static str, usize)>| Query {
        p,
        dataset,
        max: state.config.import_max_rows,
        f: &f,
        old,
        new,
        distance,
        size,
    };
    let second = || s.as_ref().ok_or_else(|| AppError::internal("analysis without its second input"));

    let (shape, fields, n) = match tool {
        Tool::Buffer { distance_m, dissolve, .. } => {
            let area = "ST_Buffer(f.geom::geography, $7)::geometry";
            let (mut fields, mut new) = (Fields::new(f.input.new_fields()), vec![]);
            new.push(fields.add("jarak_m".into(), "Jarak buffer (m)".into(), "decimal"));
            let mut parts = "($6::text[])[1], $7".to_string();
            if *dissolve {
                new.push(fields.count());
                parts.push_str(", ($6::text[])[2], count(*)");
            }
            let size = fields.size(Family::Polygon, &mut new);
            let n = query(vec![], new, Some(*distance_m), size)
                .store(tx, true, |t| {
                    if *dissolve {
                        // A cluster is a set of areas that touch.
                        let rows = format!(
                            "SELECT b.*, ST_ClusterDBSCAN(b.g, 0, 1) OVER () AS k
                               FROM (SELECT {area} AS g, f.props, {} AS p FROM {}) b",
                            t.props, t.f
                        );
                        merged(&rows, "ST_Union(i.g)", &parts)
                    } else {
                        format!("SELECT {area} AS g, {} || jsonb_build_object({parts}) AS p FROM {}", t.props, t.f)
                    }
                })
                .await?;
            (Shape::POLYGONS, fields, n)
        }

        Tool::Summarize { stats, .. } => {
            f.must_be_polygons()?;
            let kind = second()?.shape.family;
            let mut fields = Fields::new(f.input.new_fields());
            let mut new = vec![fields.count()];
            let mut parts = vec!["($6::text[])[1], count(*)".to_string()];
            let inside = "ST_Intersection(f.v, s.geom)::geography";
            let measure = match kind {
                Family::Point => "NULL::float8".to_string(),
                Family::Line => format!("ST_Length({inside})"),
                Family::Polygon => format!("ST_Area({inside})"),
            };
            if kind != Family::Point {
                let (name, alias) =
                    if kind == Family::Line { ("panjang_m", "Panjang di area (m)") } else { ("luas_m2", "Luas di area (m²)") };
                new.push(fields.add(name.into(), alias.into(), "decimal"));
                parts.push(format!("($6::text[])[{}], COALESCE(round(sum(i.m)::numeric, 2), 0)", new.len()));
            }
            fields.stats(stats, &inputs[1], &mut new, &mut parts);
            let old = stats.iter().map(|s| s.field.clone()).collect();
            let n = query(old, new, None, None)
                .store(tx, true, |t| {
                    format!(
                        "SELECT f.geom AS g, {props} || (
                                SELECT jsonb_build_object({parts})
                                  FROM (SELECT s.props, {measure} AS m {MEETING}) i
                                 WHERE i.m IS NULL OR i.m > 0) AS p
                           FROM {f}",
                        props = t.props,
                        parts = parts.join(", "),
                        f = t.f
                    )
                })
                .await?;
            (Shape::POLYGONS, fields, n)
        }

        Tool::Clip { .. } => {
            second()?.must_be_polygons()?;
            let (mut fields, mut new) = (Fields::new(f.input.new_fields()), vec![]);
            let size = fields.size(f.shape.family, &mut new);
            let n = query(vec![], new, None, size)
                .store(tx, f.shape.is_multi(), |t| {
                    // A single point is inside or not; there is nothing to cut.
                    format!(
                        "SELECT CASE WHEN GeometryType(f.geom) = 'POINT' THEN f.geom
                                     ELSE ST_CollectionExtract(ST_Intersection(f.v, (SELECT ST_Union(s.geom) {MEETING})), {part})
                                END AS g, {props} AS p
                           FROM {f} WHERE EXISTS (SELECT 1 {MEETING})",
                        part = f.shape.extract(),
                        props = t.props,
                        f = t.f
                    )
                })
                .await?;
            (f.shape, fields, n)
        }

        Tool::Intersect { .. } => {
            second()?.must_be_polygons()?;
            let mut fields = Fields::new(f.input.new_fields());
            let (old, mut new) = fields.adopt(&inputs[1]);
            let size = fields.size(f.shape.family, &mut new);
            let n = query(old, new, None, size)
                .store(tx, f.shape.is_multi(), |t| {
                    format!(
                        "SELECT x.g, {props} || x.j AS p
                           FROM {f}
                          CROSS JOIN LATERAL (
                                SELECT ST_CollectionExtract(ST_Intersection(f.v, s.geom), {part}) AS g, {ADOPTED} AS j
                                  {MEETING}) x",
                        props = t.props,
                        f = t.f,
                        part = f.shape.extract(),
                    )
                })
                .await?;
            (f.shape, fields, n)
        }

        Tool::Dissolve { field, stats, .. } => {
            let mut fields = Fields::new(f.input.new_fields());
            let mut old: Vec<String> = stats.iter().map(|s| s.field.clone()).collect();
            let mut new = vec![fields.count()];
            let mut parts = vec!["($6::text[])[1], count(*)".to_string()];
            let mut key = "'null'::jsonb".to_string();
            if let Some(name) = field {
                old.push(name.clone());
                key = format!("COALESCE(f.props -> ($5::text[])[{}], 'null'::jsonb)", old.len());
            }
            fields.stats(stats, &inputs[0], &mut new, &mut parts);
            let size = fields.size(f.shape.family, &mut new);
            let union = format!("ST_CollectionExtract(ST_Union(i.g), {})", f.shape.extract());
            // Lines that meet end to end become one.
            let union = if f.shape.family == Family::Line { format!("ST_LineMerge({union})") } else { union };
            let n = query(old, new, None, size)
                .store(tx, true, |t| {
                    let rows = format!("SELECT f.v AS g, f.props, {} AS p, {key} AS k FROM {}", t.props, t.f);
                    merged(&rows, &union, &parts.join(", "))
                })
                .await?;
            (Shape { multi: true, ..f.shape }, fields, n)
        }

        Tool::Join { distance_m, .. } => {
            let other = second()?.shape.family;
            let mut fields = Fields::new(f.input.new_fields());
            let (old, mut new) = fields.adopt(&inputs[1]);
            new.push(match distance_m {
                Some(_) => fields.add("jarak_m".into(), "Jarak (m)".into(), "decimal"),
                None => fields.count(),
            });
            let extra = format!("($6::text[])[{}]", new.len());
            // Of several matches, the one with the largest part inside. Areas that only touch
            // `f` along an edge are no match.
            let inside = "ST_Intersection(f.v, s.geom)";
            let part = match (f.shape.family, other) {
                (Family::Polygon, Family::Polygon) => Some(format!("ST_Area({inside})")),
                (Family::Line, Family::Polygon) | (Family::Polygon, Family::Line) => Some(format!("ST_Length({inside})")),
                _ => None,
            };
            let n = query(old, new, *distance_m, None)
                .store(tx, f.shape.is_multi(), |t| {
                    let found = if distance_m.is_some() {
                        // The nearest on the flat map bounds the search; the nearest in metres can be
                        // another one, inside the box around that distance.
                        format!(
                            "COALESCE((SELECT {ADOPTED} || jsonb_build_object({extra}, round(s.m::numeric, 2))
                                FROM (SELECT least($7, (SELECT ST_Distance(f.geom::geography, n.geom::geography)
                                                          FROM {SECOND} n ORDER BY n.geom <-> f.geom LIMIT 1)) * 1.01 AS r OFFSET 0) b
                               CROSS JOIN LATERAL (
                                     SELECT n.seq, n.props, ST_Distance(f.geom::geography, n.geom::geography) AS m
                                       FROM {SECOND} n
                                      WHERE n.geom && ST_Expand(f.geom,
                                            b.r / (111320 * cos(radians(least(89, greatest(abs(ST_YMin(f.geom)), abs(ST_YMax(f.geom))) + 1)))),
                                            b.r / 110574)) s
                               WHERE s.m <= $7 ORDER BY s.m, s.seq LIMIT 1), '{{}}'::jsonb)"
                        )
                    } else {
                        format!(
                            "(SELECT COALESCE((array_agg(i.j ORDER BY i.m DESC, i.seq))[1], '{{}}'::jsonb) || jsonb_build_object({extra}, count(*))
                                FROM (SELECT {ADOPTED} AS j, s.seq, {part} AS m {MEETING}) i
                               WHERE i.m > 0)",
                            part = part.as_deref().unwrap_or("1"),
                        )
                    };
                    format!("SELECT f.geom AS g, {} || {found} AS p FROM {}", t.props, t.f)
                })
                .await?;
            (f.shape, fields, n)
        }
    };
    Ok((Output { geometry_type: shape.geometry_type(), fields: fields.list }, n))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn result_fields_never_replace_a_field_of_the_source() {
        let mut f = Fields::default();
        f.add("jumlah".into(), String::new(), "integer");
        f.add("jumlah_2".into(), String::new(), "integer");
        assert_eq!(f.add("Jumlah".into(), "x".into(), "integer"), "Jumlah_3");
        assert_eq!(f.add("luas_m2".into(), "x".into(), "decimal"), "luas_m2");
        assert_eq!(f.list.len(), 4);
        let titles: Vec<&str> = f.list.iter().map(|f| f.alias.as_str()).collect();
        assert_eq!(titles, ["", "", "x", "x (2)"], "the same title gets a number");
    }

    #[test]
    fn points_stay_single_unless_one_has_parts() {
        let t = |family, multi| Shape { family, multi }.geometry_type();
        assert_eq!((t(Family::Point, false), t(Family::Point, true)), ("Point", "MultiPoint"));
        assert_eq!((t(Family::Line, false), t(Family::Polygon, false)), ("MultiLineString", "MultiPolygon"));
    }
}
