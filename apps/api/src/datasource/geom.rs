//! Geometry and key helpers shared by connectors.

use serde_json::Value;

/// Canonical text of a source row key, so `7`, `"7"` and `7.0` give the same
/// feature id on every refresh. `None` for null or empty keys.
pub fn canonical_key(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else {
                let f = n.as_f64()?;
                if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 {
                    Some((f as i64).to_string())
                } else {
                    Some(f.to_string())
                }
            }
        }
        Value::Bool(b) => Some(b.to_string()),
        other => Some(other.to_string()),
    }
}

/// Nested coordinate lists parsed from WKT parentheses.
enum Node {
    Coord(Vec<f64>),
    List(Vec<Node>),
}

fn parse_list(s: &str, i: &mut usize) -> Option<Node> {
    let b = s.as_bytes();
    // at '('
    *i += 1;
    let mut items = Vec::new();
    loop {
        while *i < b.len() && b[*i].is_ascii_whitespace() {
            *i += 1;
        }
        if *i >= b.len() {
            return None;
        }
        if b[*i] == b'(' {
            items.push(parse_list(s, i)?);
        } else {
            let start = *i;
            while *i < b.len() && b[*i] != b',' && b[*i] != b')' {
                *i += 1;
            }
            let nums: Vec<f64> = s[start..*i].split_whitespace().map(|n| n.parse().ok()).collect::<Option<_>>()?;
            if nums.len() < 2 {
                return None;
            }
            items.push(Node::Coord(nums[..2].to_vec()));
        }
        while *i < b.len() && b[*i].is_ascii_whitespace() {
            *i += 1;
        }
        match b.get(*i) {
            Some(b',') => *i += 1,
            Some(b')') => {
                *i += 1;
                return Some(Node::List(items));
            }
            _ => return None,
        }
    }
}

fn coord(n: &Node) -> Option<Value> {
    match n {
        Node::Coord(c) => Some(serde_json::json!(c)),
        // MULTIPOINT((1 2),(3 4)) wraps each point in parentheses.
        Node::List(v) if v.len() == 1 => coord(&v[0]),
        _ => None,
    }
}

fn coords(n: &Node, depth: usize) -> Option<Value> {
    if depth == 0 {
        return coord(n);
    }
    match n {
        Node::List(v) => Some(Value::Array(v.iter().map(|x| coords(x, depth - 1)).collect::<Option<_>>()?)),
        Node::Coord(_) => None,
    }
}

/// WKT / EWKT (`SRID=n;` prefix, Z/M ignored) → GeoJSON geometry.
pub fn wkt_to_geojson(wkt: &str) -> Option<Value> {
    let s = wkt.trim();
    let s = match s.split_once(';') {
        Some((pre, rest)) if pre.trim().to_ascii_uppercase().starts_with("SRID=") => rest.trim(),
        _ => s,
    };
    let open = s.find('(')?;
    let head = s[..open].trim().to_ascii_uppercase();
    let name = head.split_whitespace().next()?;
    let (gtype, depth) = match name {
        "POINT" => ("Point", 0),
        "LINESTRING" => ("LineString", 1),
        "POLYGON" => ("Polygon", 2),
        "MULTIPOINT" => ("MultiPoint", 1),
        "MULTILINESTRING" => ("MultiLineString", 2),
        "MULTIPOLYGON" => ("MultiPolygon", 3),
        _ => return None,
    };
    let mut i = open;
    let tree = parse_list(s, &mut i)?;
    if !s[i..].trim().is_empty() {
        return None;
    }
    let c = match (&tree, depth) {
        // POINT(x y) parses as a list holding one coordinate.
        (Node::List(v), 0) if v.len() == 1 => coord(&v[0])?,
        _ => coords(&tree, depth)?,
    };
    Some(serde_json::json!({ "type": gtype, "coordinates": c }))
}

/// The `SRID=n;` prefix of an EWKT; `None` without one or for 0 (unknown).
pub fn ewkt_srid(wkt: &str) -> Option<i32> {
    let (pre, _) = wkt.trim().split_once(';')?;
    let (name, n) = pre.split_once('=')?;
    n.trim().parse().ok().filter(|n| name.trim().eq_ignore_ascii_case("SRID") && *n > 0)
}

/// WKB / EWKB as text (hex, also with `\\x` or `0x`, or base64) → GeoJSON geometry and its SRID.
pub fn wkb_text_to_geojson(s: &str) -> Option<(Value, Option<i32>)> {
    use base64::Engine as _;
    let t = s.trim();
    let digits = t.strip_prefix("\\x").or_else(|| t.strip_prefix("0x")).or_else(|| t.strip_prefix("0X")).unwrap_or(t);
    let bytes = hex::decode(digits).ok().or_else(|| {
        // MySQL writes a BLOB in JSON as `base64:type252:<data>`.
        base64::engine::general_purpose::STANDARD.decode(t.rsplit(':').next()?).ok()
    })?;
    let mut r = Wkb { b: &bytes, i: 0 };
    let out = r.geometry(None)?;
    (r.i == bytes.len()).then_some(out)
}

struct Wkb<'a> {
    b: &'a [u8],
    i: usize,
}

impl Wkb<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let v = self.b.get(self.i..self.i.checked_add(N)?)?.try_into().ok()?;
        self.i += N;
        Some(v)
    }

    fn u32(&mut self, le: bool) -> Option<u32> {
        self.take().map(|b| if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }

    /// `dims` numbers, of which x and y are kept.
    fn coord(&mut self, le: bool, dims: usize) -> Option<Value> {
        let mut c = Vec::with_capacity(2);
        for n in 0..dims {
            let v = self.take().map(|b| if le { f64::from_le_bytes(b) } else { f64::from_be_bytes(b) })?;
            if n < 2 {
                c.push(v);
            }
        }
        Some(serde_json::json!(c))
    }

    /// Coordinates nested in `depth` counted lists. A false count ends at the end of the data.
    fn coords(&mut self, le: bool, dims: usize, depth: usize) -> Option<Value> {
        if depth == 0 {
            return self.coord(le, dims);
        }
        let n = self.u32(le)?;
        (0..n).map(|_| self.coords(le, dims, depth - 1)).collect::<Option<Vec<_>>>().map(Value::Array)
    }

    /// `part`: the type the parts of a Multi* must have.
    fn geometry(&mut self, part: Option<u32>) -> Option<(Value, Option<i32>)> {
        let le = match self.take::<1>()?[0] {
            0 => false,
            1 => true,
            _ => return None,
        };
        let raw = self.u32(le)?;
        // EWKB has flags for Z, M and SRID; ISO WKB adds 1000 (Z), 2000 (M) or 3000 (ZM).
        let iso = (raw & 0x0fff_ffff) / 1000;
        let kind = (raw & 0x0fff_ffff) % 1000;
        let (z, m) = (raw & 0x8000_0000 != 0 || iso == 1 || iso == 3, raw & 0x4000_0000 != 0 || iso == 2 || iso == 3);
        if iso > 3 || part.is_some_and(|p| p != kind) {
            return None;
        }
        let srid = if raw & 0x2000_0000 != 0 { i32::try_from(self.u32(le)?).ok().filter(|s| *s > 0) } else { None };
        let dims = 2 + usize::from(z) + usize::from(m);
        let (name, c) = match kind {
            1 => ("Point", self.coords(le, dims, 0)?),
            2 => ("LineString", self.coords(le, dims, 1)?),
            3 => ("Polygon", self.coords(le, dims, 2)?),
            4..=6 => {
                let n = self.u32(le)?;
                let parts = (0..n).map(|_| Some(self.geometry(Some(kind - 3))?.0["coordinates"].take())).collect::<Option<Vec<_>>>()?;
                (["MultiPoint", "MultiLineString", "MultiPolygon"][kind as usize - 4], Value::Array(parts))
            }
            _ => return None,
        };
        Some((serde_json::json!({ "type": name, "coordinates": c }), srid))
    }
}

/// The geometry in 2D when it is complete: finite numbers, lines of two or more
/// points, closed rings. One bad row must not make the database refuse its whole batch.
pub fn clean(g: &Value) -> Option<Value> {
    fn point(v: &Value) -> Option<Value> {
        let (x, y) = (v.get(0)?.as_f64()?, v.get(1)?.as_f64()?);
        (x.is_finite() && y.is_finite()).then(|| serde_json::json!([x, y]))
    }
    fn list(v: &Value, min: usize, each: impl Fn(&Value) -> Option<Value>) -> Option<Value> {
        let items = v.as_array()?.iter().map(each).collect::<Option<Vec<_>>>()?;
        (items.len() >= min).then_some(Value::Array(items))
    }
    let line = |v: &Value| list(v, 2, point);
    let ring = |v: &Value| list(v, 4, point).filter(|r| r.as_array().is_some_and(|a| a.first() == a.last()));
    let polygon = |v: &Value| list(v, 1, ring);
    let t = g.get("type")?.as_str()?;
    let c = g.get("coordinates")?;
    let c = match t {
        "Point" => point(c)?,
        "MultiPoint" => list(c, 1, point)?,
        "LineString" => line(c)?,
        "MultiLineString" => list(c, 1, line)?,
        "Polygon" => polygon(c)?,
        "MultiPolygon" => list(c, 1, polygon)?,
        _ => return None,
    };
    Some(serde_json::json!({ "type": t, "coordinates": c }))
}

/// Whether every position is a longitude and latitude in degrees.
pub fn in_degrees(g: &Value) -> bool {
    fn ok(v: &Value) -> bool {
        match (v.get(0).and_then(Value::as_f64), v.get(1).and_then(Value::as_f64)) {
            (Some(x), Some(y)) => x.abs() <= 180.0 && y.abs() <= 90.0,
            _ => v.as_array().is_some_and(|a| a.iter().all(ok)),
        }
    }
    g.get("coordinates").is_some_and(ok)
}

/// A text column value holding a geometry: GeoJSON geometry JSON or WKT.
pub fn geometry_from_text(s: &str) -> Option<Value> {
    let t = s.trim();
    if t.starts_with('{') {
        let v: Value = serde_json::from_str(t).ok()?;
        return v.get("type").and_then(Value::as_str).is_some_and(|ty| ty != "Feature" && ty != "FeatureCollection").then_some(v);
    }
    wkt_to_geojson(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_key_spellings() {
        assert_eq!(canonical_key(&json!(7)).as_deref(), Some("7"));
        assert_eq!(canonical_key(&json!("7")).as_deref(), Some("7"));
        assert_eq!(canonical_key(&json!(7.0)).as_deref(), Some("7"));
        assert_eq!(canonical_key(&json!(" 7 ")).as_deref(), Some("7"));
        assert_eq!(canonical_key(&json!(7.5)).as_deref(), Some("7.5"));
        assert_eq!(canonical_key(&json!("HYD-001")).as_deref(), Some("HYD-001"));
        assert_eq!(canonical_key(&json!("")), None);
        assert_eq!(canonical_key(&json!(null)), None);
    }

    #[test]
    fn wkt_point_polygon_multipolygon() {
        assert_eq!(wkt_to_geojson("POINT (107.1 -6.3)"), Some(json!({ "type": "Point", "coordinates": [107.1, -6.3] })));
        assert_eq!(wkt_to_geojson("SRID=4326;point z(1 2 3)"), Some(json!({ "type": "Point", "coordinates": [1.0, 2.0] })));
        assert_eq!(wkt_to_geojson("LINESTRING(0 0, 1 1)"), Some(json!({ "type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]] })));
        assert_eq!(
            wkt_to_geojson("POLYGON((0 0,4 0,4 4,0 0),(1 1,2 1,2 2,1 1))"),
            Some(
                json!({ "type": "Polygon", "coordinates": [[[0.0,0.0],[4.0,0.0],[4.0,4.0],[0.0,0.0]], [[1.0,1.0],[2.0,1.0],[2.0,2.0],[1.0,1.0]]] })
            )
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOINT((1 2),(3 4))"),
            Some(json!({ "type": "MultiPoint", "coordinates": [[1.0, 2.0], [3.0, 4.0]] }))
        );
        assert_eq!(wkt_to_geojson("MULTIPOINT(1 2, 3 4)").unwrap()["coordinates"], json!([[1.0, 2.0], [3.0, 4.0]]));
        assert_eq!(
            wkt_to_geojson("MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((5 5,6 5,6 6,5 5)))").unwrap()["coordinates"][1][0][2],
            json!([6.0, 6.0])
        );
        assert_eq!(wkt_to_geojson("POINT EMPTY"), None);
        assert_eq!(wkt_to_geojson("CIRCLE(1 2)"), None);
        assert_eq!(wkt_to_geojson("POINT(1 x)"), None);
    }

    #[test]
    fn wkb_text_spellings() {
        let p = json!({ "type": "Point", "coordinates": [1.0, 2.0] });
        let hex = "0101000000000000000000F03F0000000000000040";
        assert_eq!(wkb_text_to_geojson(hex), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson(&format!("\\x{}", hex.to_lowercase())), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson(&format!("0x{hex}")), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson("AQEAAAAAAAAAAADwPwAAAAAAAABA"), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson("base64:type252:AQEAAAAAAAAAAADwPwAAAAAAAABA"), Some((p.clone(), None)));
        // big endian; EWKB with SRID 4326; ISO and EWKB Z
        assert_eq!(wkb_text_to_geojson("00000000013FF00000000000004000000000000000"), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson("0101000020E6100000000000000000F03F0000000000000040"), Some((p.clone(), Some(4326))));
        let z = "000000000000F03F00000000000000400000000000000840";
        assert_eq!(wkb_text_to_geojson(&format!("01E9030000{z}")), Some((p.clone(), None)));
        assert_eq!(wkb_text_to_geojson(&format!("0101000080{z}")), Some((p, None)));
        let multi = format!("010400000001000000{hex}");
        assert_eq!(wkb_text_to_geojson(&multi).unwrap().0, json!({ "type": "MultiPoint", "coordinates": [[1.0, 2.0]] }));
        for bad in
            ["", "0101", "Jl. Merdeka 1", "01020000 00", "0102000000FFFFFFFF", &format!("{hex}00"), &format!("010500000001000000{hex}")]
        {
            assert_eq!(wkb_text_to_geojson(bad), None, "{bad}");
        }
    }

    #[test]
    fn clean_keeps_complete_2d_geometries() {
        assert_eq!(clean(&json!({ "type": "Point", "coordinates": [1, 2, 3] })).unwrap()["coordinates"], json!([1.0, 2.0]));
        assert!(clean(&json!({ "type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]] })).is_some());
        for bad in [
            json!({ "type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1]]] }),
            json!({ "type": "LineString", "coordinates": [[0, 0]] }),
            json!({ "type": "Point", "coordinates": [] }),
            json!({ "type": "GeometryCollection", "geometries": [] }),
        ] {
            assert_eq!(clean(&bad), None, "{bad}");
        }
        assert!(in_degrees(&json!({ "type": "LineString", "coordinates": [[107, -6], [180, 90]] })));
        assert!(!in_degrees(&json!({ "type": "LineString", "coordinates": [[107, -6], [733000, 9303000]] })));
    }

    #[test]
    fn ewkt_srid_prefix() {
        assert_eq!(ewkt_srid("srid=32748;POINT(1 2)"), Some(32748));
        assert_eq!(ewkt_srid("SRID=0;POINT(1 2)"), None);
        assert_eq!(ewkt_srid("POINT(1 2)"), None);
    }

    #[test]
    fn geometry_text_accepts_geojson_or_wkt() {
        assert_eq!(geometry_from_text(r#"{"type":"Point","coordinates":[1,2]}"#).unwrap()["type"], "Point");
        assert_eq!(geometry_from_text("POINT(1 2)").unwrap()["type"], "Point");
        assert!(geometry_from_text("Jl. Merdeka 1").is_none());
    }
}
