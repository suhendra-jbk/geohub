//! Geometry read from ordinary columns: GeoJSON, WKT or WKB text, or a
//! longitude/latitude pair. For sources without a native geometry column.
//!
//! It works on fetched rows, so every connector gets it. [`detect`] guesses
//! the columns from a sample, with the same readers the import uses.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::{geom, sync, FieldInfo, Row};

pub const WGS84: i32 = 4326;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Columns {
    Geojson { field: String },
    Wkt { field: String },
    Wkb { field: String },
    Lonlat { lon: String, lat: String },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GeometryFrom {
    #[serde(flatten)]
    pub columns: Columns,
    /// EPSG code of the coordinates; an SRID inside EWKT/EWKB wins over it.
    #[serde(default = "wgs84")]
    pub srid: i32,
}

fn wgs84() -> i32 {
    WGS84
}

#[derive(Debug, PartialEq)]
pub enum Read {
    /// The columns are empty: a row without a location.
    Empty,
    /// There is a value, but it is not a usable geometry.
    Unreadable,
    Geometry {
        geojson: Value,
        srid: i32,
    },
}

impl GeometryFrom {
    pub fn names(&self) -> Vec<&str> {
        match &self.columns {
            Columns::Geojson { field } | Columns::Wkt { field } | Columns::Wkb { field } => vec![field],
            Columns::Lonlat { lon, lat } => vec![lon, lat],
        }
    }

    /// The column that becomes the geometry and is not kept as a field too.
    /// Longitude and latitude stay: people read and filter on them.
    pub fn consumed(&self) -> Option<&str> {
        match &self.columns {
            Columns::Geojson { field } | Columns::Wkt { field } | Columns::Wkb { field } => Some(field),
            Columns::Lonlat { .. } => None,
        }
    }

    pub fn read(&self, props: &Map<String, Value>) -> Read {
        let get = |n: &str| props.get(n).filter(|v| !is_blank(v));
        let parsed = match &self.columns {
            Columns::Lonlat { lon, lat } => match (get(lon), get(lat)) {
                (None, None) => return Read::Empty,
                (Some(x), Some(y)) => number(x).zip(number(y)).map(|(x, y)| (json!({ "type": "Point", "coordinates": [x, y] }), None)),
                _ => None,
            },
            Columns::Geojson { field } | Columns::Wkt { field } | Columns::Wkb { field } => match (get(field), &self.columns) {
                (None, _) => return Read::Empty,
                (Some(v), Columns::Geojson { .. }) => geojson(v).map(|g| (g, None)),
                (Some(v), Columns::Wkt { .. }) => v.as_str().and_then(|s| Some((geom::wkt_to_geojson(s)?, geom::ewkt_srid(s)))),
                (Some(v), _) => v.as_str().and_then(geom::wkb_text_to_geojson),
            },
        };
        let Some((g, own)) = parsed else { return Read::Unreadable };
        let srid = own.unwrap_or(self.srid);
        match geom::clean(&g) {
            Some(g) if srid != WGS84 || geom::in_degrees(&g) => Read::Geometry { geojson: g, srid },
            _ => Read::Unreadable,
        }
    }
}

fn is_blank(v: &Value) -> bool {
    v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).filter(|f| f.is_finite())
}

/// A geometry, or the geometry of a Feature, as JSON or JSON text.
fn geojson(v: &Value) -> Option<Value> {
    let v = match v {
        Value::String(s) => serde_json::from_str(s).ok()?,
        other => other.clone(),
    };
    match v.get("type")?.as_str()? {
        "Feature" => v.get("geometry").cloned(),
        _ => Some(v),
    }
}

/// Dataset geometry type of sampled geometries: Multi* as soon as one row needs it.
pub fn dataset_type<'a>(types: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut first: Option<&str> = None;
    for t in types {
        let t = sync::dataset_type_for(t);
        if t.starts_with("Multi") {
            return Some(t.to_string());
        }
        first = first.or(Some(t));
    }
    first.map(String::from)
}

/// A way to read the geometry of a resource, found in its first rows.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Candidate {
    #[serde(flatten)]
    pub columns: Columns,
    /// `None`: the numbers are not degrees, so somebody has to say which system they are in.
    pub srid: Option<i32>,
    pub geometry_type: String,
}

/// Column name endings of longitude/latitude pairs, the clearest first.
const PAIRS: &[(&str, &str)] = &[
    ("longitude", "latitude"),
    ("lon", "lat"),
    ("lng", "lat"),
    ("long", "lat"),
    ("bujur", "lintang"),
    ("easting", "northing"),
    ("point_x", "point_y"),
    ("x_coord", "y_coord"),
    ("xcoord", "ycoord"),
    ("coord_x", "coord_y"),
    ("koordinat_x", "koordinat_y"),
    ("x", "y"),
];

/// Ways to read a geometry from the sample, the best first; empty means a table.
pub fn detect(fields: &[FieldInfo], rows: &[Row]) -> Vec<Candidate> {
    let mut out = Vec::new();
    type Make = fn(String) -> Columns;
    let readers: [Make; 3] = [|field| Columns::Geojson { field }, |field| Columns::Wkt { field }, |field| Columns::Wkb { field }];
    for make in readers {
        out.extend(fields.iter().filter(|f| f.data_type == "text").filter_map(|f| sample(make(f.name.clone()), WGS84, rows)));
    }
    for (x, y) in PAIRS {
        for f in fields {
            let name = f.name.to_lowercase();
            let Some(prefix) = name.strip_suffix(x).filter(|p| p.is_empty() || p.ends_with(['_', '-', ' ', '.'])) else { continue };
            let Some(other) = fields.iter().find(|o| o.name.to_lowercase() == format!("{prefix}{y}")) else { continue };
            let columns = || Columns::Lonlat { lon: f.name.clone(), lat: other.name.clone() };
            // Numbers outside the range of degrees are projected: any other SRID skips the range check.
            let found = sample(columns(), WGS84, rows).or_else(|| sample(columns(), 0, rows).map(|c| Candidate { srid: None, ..c }));
            out.extend(found.filter(|c| !out.iter().any(|o: &Candidate| o.columns == c.columns)));
        }
    }
    out
}

/// A candidate when at least half of the filled-in rows can be read.
fn sample(columns: Columns, srid: i32, rows: &[Row]) -> Option<Candidate> {
    let from = GeometryFrom { columns, srid };
    let (mut read, mut bad) = (Vec::new(), 0usize);
    for r in rows {
        match from.read(&r.properties) {
            Read::Empty => {}
            Read::Unreadable => bad += 1,
            Read::Geometry { geojson, srid } => read.push((geojson, srid)),
        }
    }
    if read.is_empty() || read.len() < bad {
        return None;
    }
    let geometry_type = dataset_type(read.iter().filter_map(|(g, _)| g["type"].as_str()))?;
    Some(Candidate { columns: from.columns, srid: Some(read[0].1), geometry_type })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(name: &str, data_type: &str) -> FieldInfo {
        FieldInfo { name: name.into(), source_type: data_type.into(), data_type: data_type.into(), nullable: true }
    }

    fn rows(v: Value) -> Vec<Row> {
        let list = v.as_array().unwrap().iter().enumerate();
        list.map(|(i, p)| Row { key: i.to_string(), geometry: None, properties: p.as_object().unwrap().clone() }).collect()
    }

    fn from(v: Value) -> GeometryFrom {
        serde_json::from_value(v).unwrap()
    }

    fn read(f: Value, props: Value) -> Read {
        from(f).read(props.as_object().unwrap())
    }

    fn point(x: f64, y: f64, srid: i32) -> Read {
        Read::Geometry { geojson: json!({ "type": "Point", "coordinates": [x, y] }), srid }
    }

    #[test]
    fn config_round_trips_flat() {
        let v = json!({ "mode": "lonlat", "lon": "x", "lat": "y", "srid": 32748 });
        assert_eq!(serde_json::to_value(from(v.clone())).unwrap(), v);
        assert_eq!(from(json!({ "mode": "wkt", "field": "g" })).srid, WGS84);
    }

    #[test]
    fn reads_each_mode() {
        let ll = json!({ "mode": "lonlat", "lon": "x", "lat": "y" });
        assert_eq!(read(ll.clone(), json!({ "x": 107.1, "y": "-6.3" })), point(107.1, -6.3, 4326));
        assert_eq!(read(ll.clone(), json!({ "x": null, "y": "" })), Read::Empty);
        assert_eq!(read(ll.clone(), json!({ "x": 107.1, "y": null })), Read::Unreadable);
        assert_eq!(read(ll, json!({ "x": 733000, "y": 9303000 })), Read::Unreadable, "not degrees");
        let utm = json!({ "mode": "lonlat", "lon": "x", "lat": "y", "srid": 32748 });
        assert_eq!(read(utm, json!({ "x": 733000, "y": 9303000 })), point(733000.0, 9303000.0, 32748));

        let gj = json!({ "mode": "geojson", "field": "g" });
        assert_eq!(read(gj.clone(), json!({ "g": { "type": "Point", "coordinates": [1, 2, 9] } })), point(1.0, 2.0, 4326));
        let feature = r#"{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{}}"#;
        assert_eq!(read(gj.clone(), json!({ "g": feature })), point(1.0, 2.0, 4326));
        assert_eq!(read(gj, json!({ "g": "Jl. Merdeka" })), Read::Unreadable);

        let wkt = json!({ "mode": "wkt", "field": "g" });
        assert_eq!(read(wkt.clone(), json!({ "g": "POINT(1 2)" })), point(1.0, 2.0, 4326));
        assert_eq!(read(wkt, json!({ "g": "SRID=32748;POINT(733000 9303000)" })), point(733000.0, 9303000.0, 32748));

        let wkb = json!({ "mode": "wkb", "field": "g" });
        assert_eq!(read(wkb, json!({ "g": "0101000000000000000000F03F0000000000000040" })), point(1.0, 2.0, 4326));
    }

    #[test]
    fn detects_text_geometry_before_coordinates() {
        let fields =
            [field("id", "integer"), field("alamat", "text"), field("geom", "text"), field("lon", "decimal"), field("lat", "decimal")];
        let r = rows(json!([
            { "id": 1, "alamat": "Jl. A", "geom": "POLYGON((0 0,1 0,1 1,0 0))", "lon": 107.1, "lat": -6.3 },
            { "id": 2, "alamat": "Jl. B", "geom": null, "lon": null, "lat": null },
        ]));
        let c = detect(&fields, &r);
        assert_eq!(c.len(), 2, "{c:?}");
        assert_eq!(c[0].columns, Columns::Wkt { field: "geom".into() });
        assert_eq!(c[0].geometry_type, "MultiPolygon");
        assert_eq!(c[1].columns, Columns::Lonlat { lon: "lon".into(), lat: "lat".into() });
        assert_eq!(c[1].srid, Some(4326));
    }

    #[test]
    fn detects_prefixed_and_projected_pairs() {
        let fields = [field("lokasi_Longitude", "text"), field("lokasi_Latitude", "text"), field("x", "decimal"), field("y", "decimal")];
        let r = rows(json!([{ "lokasi_Longitude": "107.1", "lokasi_Latitude": "-6.3", "x": 733000, "y": 9303000 }]));
        let c = detect(&fields, &r);
        assert_eq!(c[0].columns, Columns::Lonlat { lon: "lokasi_Longitude".into(), lat: "lokasi_Latitude".into() });
        assert_eq!((c[1].srid, c.len()), (None, 2), "projected: the system is unknown");
    }

    #[test]
    fn a_table_without_locations_has_no_candidates() {
        // Named like coordinates, but one has no partner and the other no values.
        let fields =
            [field("flat", "text"), field("max", "integer"), field("lon", "decimal"), field("lat", "decimal"), field("kode", "text")];
        let r = rows(json!([{ "flat": "A", "max": 5, "lon": null, "lat": null, "kode": "0101" }]));
        assert_eq!(detect(&fields, &r), vec![]);
        assert_eq!(detect(&fields, &[]), vec![]);
    }

    #[test]
    fn one_multi_part_makes_the_dataset_multi() {
        assert_eq!(dataset_type(["Point", "MultiPoint"].into_iter()).as_deref(), Some("MultiPoint"));
        assert_eq!(dataset_type(["Polygon"].into_iter()).as_deref(), Some("MultiPolygon"));
        assert_eq!(dataset_type([].into_iter()), None);
    }
}
