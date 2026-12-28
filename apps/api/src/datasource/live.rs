//! Live datasets: a dataset whose rows are read from its data source when
//! somebody opens it. Nothing is stored in `features`, and no key is needed.
//!
//! [`rows`] gives a table expression that takes the place of `features` in the
//! read queries, so row and field policies are the same SQL as for stored rows.
//! One read serves every request of the next [`TTL`] from memory: a map asks
//! for a dozen tiles at once, and the source should see one query, not twelve.

use std::collections::{hash_map::DefaultHasher, HashMap};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use geohub_policy::Permission;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{postgres::PgArguments, query::QueryAs, PgPool, Postgres};
use uuid::Uuid;

use super::derive::{GeometryFrom, Read, WGS84};
use super::{build, geom, load, sync, Connector, ConnectorCtx, FetchOpts, ResourceInfo};
use crate::acl::{self, AssetHead};
use crate::error::AppError;
use crate::state::AppState;

/// Rows shown of one resource; the same limit as reading a stored dataset.
pub const MAX_ROWS: usize = 50_000;
const MAX_BYTES: usize = 64 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(30);
/// A failing source is asked again after this long, not by every request.
const ERROR_TTL: Duration = Duration::from_secs(5);
const TIMEOUT: Duration = Duration::from_secs(30);

/// `config.live` of a dataset.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LiveConfig {
    pub source_id: Uuid,
    pub resource: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry_field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry_from: Option<GeometryFrom>,
    /// The source is read with this person's access; losing it closes the dataset.
    pub configured_by: Uuid,
}

impl LiveConfig {
    pub fn of(config: &Value) -> Option<Self> {
        serde_json::from_value(config.get("live")?.clone()).ok()
    }
}

/// A prepared row: id, geometry, its SRID, fields.
type Prepared = (Uuid, Option<Value>, i32, Map<String, Value>);

struct LiveRow {
    id: Uuid,
    bbox: Option<[f64; 4]>,
    /// `{"id", "g", "p"}`, as [`FeatureRows::table`] reads it.
    json: String,
}

/// What one read of the source gave.
pub struct LiveSet {
    rows: Vec<LiveRow>,
    /// The source has more rows than [`MAX_ROWS`].
    pub truncated: bool,
    /// Rows with a value that is not a usable geometry.
    pub unreadable: usize,
    pub read_at: chrono::DateTime<chrono::Utc>,
    /// Geometry types found, e.g. `Point`.
    pub types: Vec<String>,
}

impl LiveSet {
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn extent(&self) -> Option<[f64; 4]> {
        self.rows.iter().filter_map(|r| r.bbox).reduce(|a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])])
    }
}

type Loaded = Result<Arc<LiveSet>, String>;
type Slot = Arc<tokio::sync::Mutex<Option<(Instant, Loaded)>>>;

/// The last read of each live dataset, dropped after [`TTL`].
#[derive(Default)]
pub struct Cache(Mutex<HashMap<Uuid, Slot>>);

/// The rows of a live dataset, or why its source cannot be read. That text is
/// for people who manage the dataset; see [`rows`] for everybody else.
pub async fn read(state: &AppState, dataset_id: Uuid) -> Loaded {
    let slot = state.live.0.lock().unwrap_or_else(|e| e.into_inner()).entry(dataset_id).or_default().clone();
    // Held while loading, so requests that come together share one read.
    let mut held = slot.lock().await;
    if let Some((at, res)) = held.as_ref() {
        if at.elapsed() < if res.is_ok() { TTL } else { ERROR_TTL } {
            return res.clone();
        }
    }
    let res = match tokio::time::timeout(TIMEOUT, read_dataset(state, dataset_id)).await {
        Ok(r) => r.map(Arc::new).map_err(|e| sync::run_message(&e)),
        Err(_) => Err(format!("the source took longer than {} seconds", TIMEOUT.as_secs())),
    };
    let at = Instant::now();
    *held = Some((at, res.clone()));
    drop(held);
    // Rows do not stay in memory once nobody asks for them.
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(TTL).await;
        let mut held = slot.lock().await;
        if held.as_ref().is_some_and(|(t, _)| *t == at) {
            *held = None;
            state.live.0.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, s| !Arc::ptr_eq(s, &slot));
        }
    });
    res
}

async fn read_dataset(state: &AppState, dataset_id: Uuid) -> Result<LiveSet, AppError> {
    let (config,): (Value,) = sqlx::query_as("SELECT config FROM assets WHERE id = $1").bind(dataset_id).fetch_one(&state.db).await?;
    let cfg = LiveConfig::of(&config).ok_or_else(|| AppError::bad("this dataset is not read from a data source"))?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM assets WHERE id = $1 AND asset_type = 'datasource')")
        .bind(cfg.source_id)
        .fetch_one(&state.db)
        .await?;
    if !exists {
        return Err(AppError::bad("the data source was deleted"));
    }
    let lost = || AppError::Forbidden("the person who set up this dataset no longer has access to the data source");
    let p = crate::auth::principal_for_user(state, cfg.configured_by).await?.ok_or_else(lost)?;
    match acl::asset_with_permission(state, Some(&p), cfg.source_id).await {
        Ok((_, Permission::Manage)) => {}
        Ok(_) | Err(AppError::NotFound) => return Err(lost()),
        Err(e) => return Err(e),
    }
    let (kind, settings, secrets) = load(state, cfg.source_id).await?;
    let conn = build(&kind, &settings, &secrets, &ConnectorCtx::from_state(state)?)?;
    let info = conn.describe(&cfg.resource).await?;
    // Types come from the dataset schema, so they stay the same when the source changes.
    let types = config.get("schema").and_then(Value::as_array).into_iter().flatten().filter_map(|f| {
        Some((f.get("name")?.as_str()?.to_string(), f.get("dataType").and_then(Value::as_str).unwrap_or("text").to_string()))
    });
    read_source(&state.db, conn.as_ref(), &info, &cfg, &types.collect(), dataset_id).await
}

/// Reads the resource and prepares its rows. `types`: the data type of each field; others are text.
pub async fn read_source(
    db: &PgPool,
    conn: &dyn Connector,
    info: &ResourceInfo,
    cfg: &LiveConfig,
    types: &HashMap<String, String>,
    dataset_id: Uuid,
) -> Result<LiveSet, AppError> {
    let (raw, native_srid, mut truncated) = fetch(conn, info, cfg).await?;
    let key = info.key_candidates.first();
    let mut unreadable = 0;
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut found: Vec<String> = Vec::new();
    let mut out: Vec<Prepared> = Vec::with_capacity(raw.len());
    for mut row in raw {
        let mut srid = native_srid;
        if let Some(from) = &cfg.geometry_from {
            row.geometry = match from.read(&row.properties) {
                Read::Geometry { geojson, srid: s } => {
                    srid = s;
                    Some(geojson)
                }
                Read::Unreadable => {
                    unreadable += 1;
                    None
                }
                Read::Empty => None,
            };
            row.properties.retain(|k, _| from.consumed() != Some(k.as_str()));
        } else if let Some(g) = row.geometry.take() {
            row.geometry = geom::clean(&g);
            unreadable += usize::from(row.geometry.is_none());
        }
        // Without a key a row is known by its content. Either can repeat, so repeats are numbered.
        let known = match key {
            Some(_) => row.key,
            None => {
                let mut h = DefaultHasher::new();
                (json!(row.properties).to_string(), row.geometry.as_ref().map(Value::to_string)).hash(&mut h);
                format!("#{:x}", h.finish())
            }
        };
        let n = seen.entry(known.clone()).or_default();
        *n += 1;
        let id = sync::feature_id(dataset_id, &if *n == 1 { known } else { format!("{known}#{n}") });
        if let Some(t) = row.geometry.as_ref().and_then(|g| g["type"].as_str()) {
            if !found.iter().any(|f| f == t) {
                found.push(t.to_string());
            }
        }
        let props = row
            .properties
            .into_iter()
            .map(|(k, v)| {
                let v = sync::coerce(&v, types.get(&k).map_or("text", String::as_str)).unwrap_or(Value::Null);
                (k, v)
            })
            .collect();
        out.push((id, row.geometry, srid, props));
    }

    to_degrees(db, &mut out).await?;
    let mut rows = Vec::with_capacity(out.len());
    let mut bytes = 0;
    for (id, g, _, p) in out {
        let bbox = g.as_ref().and_then(bbox_of);
        let json = json!({ "id": id, "g": g, "p": p }).to_string();
        bytes += json.len();
        if bytes > MAX_BYTES {
            truncated = true;
            break;
        }
        rows.push(LiveRow { id, bbox, json });
    }
    Ok(LiveSet { rows, truncated, unreadable, read_at: chrono::Utc::now(), types: found })
}

/// Up to [`MAX_ROWS`] rows, the SRID of their native geometry, and whether there are more.
async fn fetch(conn: &dyn Connector, info: &ResourceInfo, cfg: &LiveConfig) -> Result<(Vec<super::Row>, i32, bool), AppError> {
    // One more than is shown, to know whether there are more. A database gives them in one
    // page, so an order column with repeated values cannot make paging skip rows.
    let opts = FetchOpts {
        key_field: super::order_field(info).ok_or_else(|| AppError::bad("the resource has no columns"))?,
        geometry_field: cfg.geometry_field.clone(),
        fields: None,
        page_size: MAX_ROWS + 1,
        check_keys: false,
    };
    let mut rows = Vec::new();
    let mut srid = WGS84;
    let mut cursor: Option<String> = None;
    loop {
        let page = conn.fetch_page(&cfg.resource, &opts, cursor.as_deref()).await?;
        rows.extend(page.rows);
        srid = page.srid.unwrap_or(srid);
        match page.next {
            Some(n) if rows.len() <= MAX_ROWS && Some(&n) != cursor.as_ref() => cursor = Some(n),
            _ => break,
        }
    }
    let truncated = rows.len() > MAX_ROWS;
    rows.truncate(MAX_ROWS);
    Ok((rows, srid, truncated))
}

/// Reprojects the geometries that are in another system, with PostGIS.
async fn to_degrees(db: &PgPool, rows: &mut [Prepared]) -> Result<(), AppError> {
    let list: Vec<Value> = rows
        .iter()
        .enumerate()
        .filter(|(_, (_, _, srid, _))| *srid != WGS84)
        .filter_map(|(i, (_, g, srid, _))| Some(json!({ "i": i, "s": srid, "g": g.as_ref()? })))
        .collect();
    if list.is_empty() {
        return Ok(());
    }
    let done: Vec<(i64, Value)> = sqlx::query_as(
        "SELECT (r ->> 'i')::bigint, ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(r -> 'g'), (r ->> 's')::int), 4326))::jsonb
           FROM jsonb_array_elements($1::jsonb) r",
    )
    .bind(Value::Array(list))
    .fetch_all(db)
    .await
    .map_err(|e| {
        tracing::warn!(error = %e, "live rows could not be reprojected");
        AppError::bad("the coordinates do not fit the coordinate system")
    })?;
    for (i, g) in done {
        rows[i as usize].1 = Some(g);
    }
    Ok(())
}

fn bbox_of(g: &Value) -> Option<[f64; 4]> {
    fn grow(v: &Value, b: &mut [f64; 4]) {
        if let (Some(x), Some(y)) = (v.get(0).and_then(Value::as_f64), v.get(1).and_then(Value::as_f64)) {
            *b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
        } else {
            v.as_array().into_iter().flatten().for_each(|c| grow(c, b));
        }
    }
    let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    grow(g.get("coordinates")?, &mut b);
    b[0].is_finite().then_some(b)
}

/// Which rows a query can need. Only a first cut: the query still has its own conditions.
pub enum Want {
    All,
    Bbox([f64; 4]),
    Id(Uuid),
}

/// Where a read query gets its features: the `features` table, or the rows of a live dataset.
pub struct FeatureRows {
    pub asset_id: Uuid,
    live: Option<String>,
}

/// The features of a dataset for a read query. Readers do not learn why a
/// source fails: its messages can name its tables and hosts.
pub async fn rows(state: &AppState, head: &AssetHead, want: Want) -> Result<FeatureRows, AppError> {
    if !head.live {
        return Ok(FeatureRows { asset_id: head.id, live: None });
    }
    let set = read(state, head.id).await.map_err(|reason| {
        tracing::warn!(dataset = %head.id, %reason, "live dataset cannot be read");
        AppError::BadGateway("the data source of this dataset cannot be read right now".into())
    })?;
    Ok(FeatureRows { asset_id: head.id, live: Some(set.json(&want)) })
}

impl LiveSet {
    fn json(&self, want: &Want) -> String {
        let hit = |r: &&LiveRow| match want {
            Want::All => true,
            Want::Id(id) => r.id == *id,
            Want::Bbox(w) => r.bbox.is_some_and(|b| b[0] <= w[2] && b[2] >= w[0] && b[1] <= w[3] && b[3] >= w[1]),
        };
        let mut s = String::from("[");
        for r in self.rows.iter().filter(hit) {
            if s.len() > 1 {
                s.push(',');
            }
            s.push_str(&r.json);
        }
        s.push(']');
        s
    }
}

impl FeatureRows {
    #[cfg(test)]
    pub fn stored(asset_id: Uuid) -> Self {
        Self { asset_id, live: None }
    }

    /// The table to select from. `param` is the number of the bind that [`Self::bind`] adds.
    pub fn table(&self, param: usize) -> String {
        if self.live.is_none() {
            return "features".into();
        }
        // OFFSET 0 keeps the planner from parsing a geometry again for every use of the column.
        format!(
            "(SELECT (e.r ->> 'id')::uuid AS id, '{}'::uuid AS asset_id, 1 AS version, FALSE AS deleted, e.n AS seq,
                     CASE WHEN jsonb_typeof(e.r -> 'g') = 'object' THEN ST_SetSRID(ST_GeomFromGeoJSON(e.r -> 'g'), 4326) END AS geom,
                     e.r -> 'p' AS props
                FROM jsonb_array_elements(${param}::text::jsonb) WITH ORDINALITY e(r, n) OFFSET 0)",
            self.asset_id
        )
    }

    pub fn is_live(&self) -> bool {
        self.live.is_some()
    }

    /// Adds the bind of [`Self::table`]; it has to be the last one.
    pub fn bind<'q, O>(&'q self, q: QueryAs<'q, Postgres, O, PgArguments>) -> QueryAs<'q, Postgres, O, PgArguments> {
        match &self.live {
            Some(j) => q.bind(j.as_str()),
            None => q,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::sqlite::Sqlite;
    use super::*;
    use sqlx::Connection;

    /// Reads a SQLite table; nothing here is reprojected, so the pool is never used.
    async fn read_table(sql: &str, from: Value) -> (LiveSet, ResourceInfo) {
        let dir = std::env::temp_dir().join(format!("geohub-live-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let o = sqlx::sqlite::SqliteConnectOptions::new().filename(dir.join("t.db")).create_if_missing(true);
        let mut c = sqlx::SqliteConnection::connect_with(&o).await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut c).await.unwrap();
        c.close().await.unwrap();
        let net = crate::net::NetPolicy::default();
        let ctx = ConnectorCtx { net, sqlite_dir: Some(dir.clone()), max_page_bytes: 1 << 20 };
        let conn = Sqlite::new(&json!({ "file": "t.db" }), &ctx).unwrap();
        let info = conn.describe("t").await.unwrap();
        let cfg = LiveConfig {
            source_id: Uuid::nil(),
            resource: "t".into(),
            geometry_field: None,
            geometry_from: serde_json::from_value(from).unwrap(),
            configured_by: Uuid::nil(),
        };
        let types = HashMap::from([("n".to_string(), "integer".to_string())]);
        let db = PgPool::connect_lazy("postgres://unused@localhost/unused").unwrap();
        let set = read_source(&db, &conn, &info, &cfg, &types, Uuid::nil()).await.unwrap();
        std::fs::remove_dir_all(&dir).ok();
        (set, info)
    }

    #[tokio::test]
    async fn rows_without_a_key_all_show_with_stable_ids() {
        let sql = "CREATE TABLE t (n INT, nama TEXT); INSERT INTO t VALUES (1,'a'),(1,'a'),(NULL,'b'),(2,NULL)";
        let (set, info) = read_table(sql, Value::Null).await;
        assert!(info.key_candidates.is_empty());
        let mut ids: Vec<Uuid> = set.rows.iter().map(|r| r.id).collect();
        assert_eq!((set.len(), set.truncated), (4, false));
        let (again, _) = read_table(sql, Value::Null).await;
        assert_eq!(ids, again.rows.iter().map(|r| r.id).collect::<Vec<_>>());
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 4, "the repeated row has its own id");
    }

    #[tokio::test]
    async fn geometry_columns_and_the_first_cut() {
        let sql = "CREATE TABLE t (id INTEGER PRIMARY KEY, lon REAL, lat REAL);
                   INSERT INTO t VALUES (1,107.1,-6.3),(2,108.0,-6.3),(3,NULL,NULL),(4,107.1,NULL)";
        let (set, _) = read_table(sql, json!({ "mode": "lonlat", "lon": "lon", "lat": "lat" })).await;
        assert_eq!((set.len(), set.unreadable, set.types.clone()), (4, 1, vec!["Point".to_string()]));
        assert_eq!(set.extent(), Some([107.1, -6.3, 108.0, -6.3]));
        let n = |w: Want| serde_json::from_str::<Vec<Value>>(&set.json(&w)).unwrap().len();
        assert_eq!(n(Want::All), 4);
        assert_eq!(n(Want::Bbox([107.0, -7.0, 107.5, -6.0])), 1);
        assert_eq!(n(Want::Id(set.rows[2].id)), 1);
        assert_eq!(n(Want::Id(Uuid::nil())), 0);
    }
}
