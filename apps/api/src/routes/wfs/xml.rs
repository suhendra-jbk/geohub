//! The text side of WFS: XML names and values, coordinate systems and GML 3.2 geometry.
//! Nothing here reads the database or decides who may see what.

use std::collections::HashSet;
use std::fmt::Write;

use serde_json::Value;

pub const NS: &str = "urn:geohub:features";
/// Element of the geometry in every feature type.
pub const GEOM: &str = "geom";

/// Escapes text for element content and attribute values, and drops what XML 1.0 cannot hold.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => {
                let _ = write!(out, "&#{};", c as u32);
            }
            c if c < ' ' || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
            c => out.push(c),
        }
    }
    out
}

/// A property of a feature type.
#[derive(Debug, Clone, PartialEq)]
pub struct Field {
    /// Key in the stored properties.
    pub key: String,
    /// Element name: the key, made fit for XML.
    pub element: String,
    /// Data type of the dataset schema (`text`, `integer`, ...).
    pub ty: String,
}

/// Gives every field an element name. Desktop databases compare column names without case, so
/// the names differ in more than that.
pub fn fields(defs: impl IntoIterator<Item = (String, String)>) -> Vec<Field> {
    let mut used = HashSet::from([GEOM.to_string()]);
    defs.into_iter()
        .map(|(key, ty)| {
            let mut base: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' }).collect();
            if !base.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
                base.insert(0, '_');
            }
            let mut element = base.clone();
            let mut n = 2;
            while !used.insert(element.to_ascii_lowercase()) {
                element = format!("{base}_{n}");
                n += 1;
            }
            Field { key, element, ty }
        })
        .collect()
}

pub fn xsd_type(ty: &str) -> &'static str {
    match ty {
        "integer" => "xsd:long",
        "decimal" => "xsd:double",
        "boolean" => "xsd:boolean",
        // A date field can also hold a time.
        "date" => "xsd:dateTime",
        _ => "xsd:string",
    }
}

/// The text of a value in the type its field declares. `None` when it is empty or does not fit
/// the type: a client refuses the whole response over one wrong value.
pub fn value(ty: &str, v: &Value) -> Option<String> {
    let text = match v {
        Value::Null => return None,
        Value::String(s) => s.clone(),
        v => v.to_string(),
    };
    let t = text.trim();
    match ty {
        "integer" => match t.parse::<i64>() {
            Ok(n) => Some(n.to_string()),
            Err(_) => t.parse::<f64>().ok().filter(|f| f.fract() == 0.0 && f.abs() < 9e15).map(|f| (f as i64).to_string()),
        },
        "decimal" => t.parse::<f64>().ok().filter(|f| f.is_finite()).map(|f| f.to_string()),
        "boolean" => matches!(t, "true" | "false").then(|| t.to_string()),
        "date" => date_time(t),
        _ => Some(esc(&text)),
    }
}

fn date_time(t: &str) -> Option<String> {
    use chrono::{DateTime, NaiveDate, NaiveDateTime, SecondsFormat};
    if let Ok(d) = t.parse::<NaiveDate>() {
        return Some(format!("{d}T00:00:00"));
    }
    if let Ok(d) = DateTime::parse_from_rfc3339(t) {
        return Some(d.to_rfc3339_opts(SecondsFormat::AutoSi, true));
    }
    let t = t.replacen(' ', "T", 1);
    ["%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M:%S%.f"]
        .iter()
        .find_map(|f| NaiveDateTime::parse_from_str(&t, f).ok())
        .map(|d| d.format("%Y-%m-%dT%H:%M:%S%.f").to_string())
}

// ------------------------------------------------------------------ coordinate systems

#[derive(Debug, Clone, Copy, PartialEq)]
enum Axes {
    LatLon,
    LonLat,
    Mercator,
}

/// A coordinate system by one of its names. The name matters: `EPSG:4326` is written longitude
/// first by custom, its URN latitude first as EPSG defines it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Crs {
    pub name: &'static str,
    axes: Axes,
}

const fn crs(name: &'static str, axes: Axes) -> Crs {
    Crs { name, axes }
}

pub const WGS84: Crs = crs("urn:ogc:def:crs:EPSG::4326", Axes::LatLon);
pub const WEB_MERCATOR: Crs = crs("urn:ogc:def:crs:EPSG::3857", Axes::Mercator);
pub const CRS84: Crs = crs("urn:ogc:def:crs:OGC:1.3:CRS84", Axes::LonLat);

const KNOWN: &[Crs] = &[
    WGS84,
    WEB_MERCATOR,
    CRS84,
    crs("http://www.opengis.net/def/crs/EPSG/0/4326", Axes::LatLon),
    crs("http://www.opengis.net/def/crs/OGC/1.3/CRS84", Axes::LonLat),
    crs("http://www.opengis.net/gml/srs/epsg.xml#4326", Axes::LonLat),
    crs("EPSG:4326", Axes::LonLat),
    crs("http://www.opengis.net/def/crs/EPSG/0/3857", Axes::Mercator),
    crs("http://www.opengis.net/gml/srs/epsg.xml#3857", Axes::Mercator),
    crs("EPSG:3857", Axes::Mercator),
];

const RADIUS: f64 = 6_378_137.0;
/// Web Mercator ends here; the poles are infinitely far away.
const MAX_LAT: f64 = 85.051_128_779_806_59;

impl Crs {
    pub fn parse(s: &str) -> Option<Crs> {
        KNOWN.iter().find(|c| c.name.eq_ignore_ascii_case(s.trim())).copied()
    }

    fn write(self, lon: f64, lat: f64, out: &mut String) {
        let _ = match self.axes {
            Axes::LatLon => write!(out, "{lat} {lon}"),
            Axes::LonLat => write!(out, "{lon} {lat}"),
            Axes::Mercator => {
                let y = lat.clamp(-MAX_LAT, MAX_LAT).to_radians();
                let y = RADIUS * (std::f64::consts::FRAC_PI_4 + y / 2.0).tan().ln();
                write!(out, "{:.3} {:.3}", RADIUS * lon.to_radians(), y)
            }
        };
    }

    fn to_lon_lat(self, a: f64, b: f64) -> [f64; 2] {
        match self.axes {
            Axes::LatLon => [b, a],
            Axes::LonLat => [a, b],
            Axes::Mercator => [(a / RADIUS).to_degrees(), (2.0 * (b / RADIUS).exp().atan() - std::f64::consts::FRAC_PI_2).to_degrees()],
        }
    }
}

/// `BBOX`: two corners and, optionally, their coordinate system (else `default`), as
/// `[min lon, min lat, max lon, max lat]`.
pub fn bbox(s: &str, default: Crs) -> Option<[f64; 4]> {
    let parts: Vec<&str> = s.split(',').map(str::trim).collect();
    let crs = match parts.len() {
        4 => default,
        5 => Crs::parse(parts[4])?,
        _ => return None,
    };
    let n: Vec<f64> = parts[..4].iter().map(|p| p.parse().ok().filter(|f: &f64| f.is_finite())).collect::<Option<_>>()?;
    let ([x0, y0], [x1, y1]) = (crs.to_lon_lat(n[0], n[1]), crs.to_lon_lat(n[2], n[3]));
    (x0 <= x1 && y0 <= y1).then_some([x0, y0, x1, y1])
}

// ------------------------------------------------------------------ filter

/// The filters this service understands: a box, or the ids of features.
#[derive(Debug, PartialEq)]
pub enum Filter {
    /// As [`bbox`] reads it.
    Bbox(String),
    Ids(Vec<String>),
}

/// Reads a FES 2.0 filter. `None` for anything else than one `BBOX` on the geometry or a list of
/// `ResourceId`: a condition that is not applied would give features nobody asked for.
pub fn filter(xml: &str) -> Option<Filter> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut path: Vec<String> = Vec::new();
    let (mut boxes, mut ids) = (0, Vec::new());
    let (mut lower, mut upper, mut srs) = (None, None, None);
    loop {
        let event = reader.read_event().ok()?;
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                path.push(String::from_utf8(e.local_name().as_ref().to_vec()).ok()?);
                let attribute = |name: &str| Some(e.try_get_attribute(name).ok()??.unescape_value().ok()?.into_owned());
                match path.join("/").as_str() {
                    "Filter" | "Filter/BBOX/ValueReference" | "Filter/BBOX/PropertyName" => {}
                    "Filter/BBOX" => boxes += 1,
                    "Filter/BBOX/Envelope" => srs = attribute("srsName"),
                    "Filter/BBOX/Envelope/lowerCorner" | "Filter/BBOX/Envelope/upperCorner" => {}
                    "Filter/ResourceId" => ids.push(attribute("rid")?),
                    _ => return None,
                }
                if matches!(event, Event::Empty(_)) {
                    path.pop();
                }
            }
            Event::End(_) => {
                path.pop();
            }
            Event::Text(t) => {
                let text = t.decode().ok()?;
                let text = text.trim();
                if text.is_empty() {
                    continue;
                }
                match path.last()?.as_str() {
                    "ValueReference" | "PropertyName" if text.rsplit([':', '/']).next() == Some(GEOM) => {}
                    "lowerCorner" => lower = Some(text.split_whitespace().collect::<Vec<_>>().join(",")),
                    "upperCorner" => upper = Some(text.split_whitespace().collect::<Vec<_>>().join(",")),
                    _ => return None,
                }
            }
            Event::Decl(_) | Event::Comment(_) => {}
            Event::Eof => break,
            _ => return None,
        }
    }
    match (boxes, ids.is_empty()) {
        (1, true) => {
            let srs = srs.map_or_else(String::new, |s| format!(",{s}"));
            Some(Filter::Bbox(format!("{},{}{srs}", lower?, upper?)))
        }
        (0, false) => Some(Filter::Ids(ids)),
        _ => None,
    }
}

// ------------------------------------------------------------------ geometry

/// The GML property type for a geometry as `fileexport` names it.
pub fn geometry_type(g: &str) -> &'static str {
    match g {
        "Point" => "gml:PointPropertyType",
        "MultiPoint" => "gml:MultiPointPropertyType",
        "MultiLineString" => "gml:MultiCurvePropertyType",
        "MultiPolygon" => "gml:MultiSurfacePropertyType",
        _ => "gml:GeometryPropertyType",
    }
}

/// Writes a GeoJSON geometry (degrees) as GML 3.2. With `multi`, a single point, line or polygon
/// becomes a collection of one, as the feature type declares.
pub fn geometry(g: &Value, multi: bool, crs: Crs, id: &str) -> Option<String> {
    let mut w = Gml { out: String::new(), crs, id, n: 0 };
    let kind = g["type"].as_str()?;
    let single = matches!(kind, "Point" | "LineString" | "Polygon");
    if single && multi {
        w.collection(&format!("Multi{kind}"), std::slice::from_ref(&g["coordinates"]))?;
    } else {
        w.any(g)?;
    }
    Some(w.out)
}

struct Gml<'a> {
    out: String,
    crs: Crs,
    id: &'a str,
    n: usize,
}

impl Gml<'_> {
    fn open(&mut self, tag: &str) {
        // Only the outermost element names the coordinate system; the others inherit it.
        let srs = if self.n == 0 { format!(" srsName=\"{}\" srsDimension=\"2\"", self.crs.name) } else { String::new() };
        let _ = write!(self.out, "<gml:{tag} gml:id=\"{}.g{}\"{srs}>", self.id, self.n);
        self.n += 1;
    }

    fn close(&mut self, tag: &str) {
        let _ = write!(self.out, "</gml:{tag}>");
    }

    fn any(&mut self, g: &Value) -> Option<()> {
        let kind = g["type"].as_str()?;
        if kind == "GeometryCollection" {
            self.open("MultiGeometry");
            for m in g["geometries"].as_array()? {
                self.out.push_str("<gml:geometryMember>");
                self.any(m)?;
                self.out.push_str("</gml:geometryMember>");
            }
            self.close("MultiGeometry");
            return Some(());
        }
        let c = &g["coordinates"];
        match kind {
            "Point" | "LineString" | "Polygon" => self.single(kind, c),
            _ => self.collection(kind, c.as_array()?),
        }
    }

    fn collection(&mut self, kind: &str, members: &[Value]) -> Option<()> {
        let (tag, member, single) = match kind {
            "MultiPoint" => ("MultiPoint", "pointMember", "Point"),
            "MultiLineString" => ("MultiCurve", "curveMember", "LineString"),
            "MultiPolygon" => ("MultiSurface", "surfaceMember", "Polygon"),
            _ => return None,
        };
        self.open(tag);
        for m in members {
            let _ = write!(self.out, "<gml:{member}>");
            self.single(single, m)?;
            self.close(member);
        }
        self.close(tag);
        Some(())
    }

    fn single(&mut self, kind: &str, c: &Value) -> Option<()> {
        self.open(kind);
        match kind {
            "Point" => {
                self.out.push_str("<gml:pos>");
                self.position(c)?;
                self.out.push_str("</gml:pos>");
            }
            "LineString" => self.positions(c)?,
            _ => {
                for (i, ring) in c.as_array()?.iter().enumerate() {
                    let side = if i == 0 { "exterior" } else { "interior" };
                    let _ = write!(self.out, "<gml:{side}><gml:LinearRing>");
                    self.positions(ring)?;
                    let _ = write!(self.out, "</gml:LinearRing></gml:{side}>");
                }
            }
        }
        self.close(kind);
        Some(())
    }

    fn positions(&mut self, c: &Value) -> Option<()> {
        self.out.push_str("<gml:posList>");
        for (i, p) in c.as_array()?.iter().enumerate() {
            if i > 0 {
                self.out.push(' ');
            }
            self.position(p)?;
        }
        self.out.push_str("</gml:posList>");
        Some(())
    }

    /// Heights are left out: the coordinate systems offered here have none.
    fn position(&mut self, p: &Value) -> Option<()> {
        self.crs.write(p.get(0)?.as_f64()?, p.get(1)?.as_f64()?, &mut self.out);
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn text_is_escaped_and_cleaned() {
        assert_eq!(esc("a<b> & \"c\"\u{1}\n"), "a&lt;b&gt; &amp; &quot;c&quot;&#10;");
    }

    #[test]
    fn element_names_are_valid_and_differ() {
        let keys = ["nama", "Nama", "2024 total", "geom", "a<b", "a>b"];
        let f = fields(keys.map(|k| (k.to_string(), "text".to_string())));
        let names: Vec<&str> = f.iter().map(|f| f.element.as_str()).collect();
        assert_eq!(names, ["nama", "Nama_2", "_2024_total", "geom_2", "a_b", "a_b_2"]);
        assert_eq!(f[2].key, "2024 total");
    }

    #[test]
    fn values_fit_their_type_or_are_left_out() {
        let v = |ty, v: Value| value(ty, &v);
        assert_eq!(v("integer", json!(5.0)).as_deref(), Some("5"));
        assert_eq!(v("integer", json!("7")).as_deref(), Some("7"));
        assert_eq!(v("integer", json!("tujuh")), None);
        assert_eq!(v("integer", json!(5.5)), None);
        assert_eq!(v("decimal", json!("NaN")), None);
        assert_eq!(v("boolean", json!(true)).as_deref(), Some("true"));
        assert_eq!(v("text", json!({"a": 1})).as_deref(), Some("{&quot;a&quot;:1}"));
        assert_eq!(v("text", Value::Null), None);
        assert_eq!(v("date", json!("2026-12-30")).as_deref(), Some("2026-12-30T00:00:00"));
        assert_eq!(v("date", json!("2026-12-30T08:15")).as_deref(), Some("2026-12-30T08:15:00"));
        assert_eq!(v("date", json!("2026-12-30T08:15:00+07:00")).as_deref(), Some("2026-12-30T08:15:00+07:00"));
        assert_eq!(v("date", json!("besok")), None);
    }

    #[test]
    fn axis_order_follows_the_name() {
        let point = json!({"type": "Point", "coordinates": [107.15, -6.3, 12.0]});
        let pos = |name: &str| {
            let g = geometry(&point, false, Crs::parse(name).unwrap(), "f").unwrap();
            g.split("<gml:pos>").nth(1).unwrap().split('<').next().unwrap().to_string()
        };
        assert_eq!(pos("urn:ogc:def:crs:EPSG::4326"), "-6.3 107.15");
        assert_eq!(pos("epsg:4326"), "107.15 -6.3");
        assert_eq!(pos("urn:ogc:def:crs:OGC:1.3:CRS84"), "107.15 -6.3");
        // ST_Transform(ST_SetSRID(ST_MakePoint(107.15, -6.3), 4326), 3857)
        assert_eq!(pos("EPSG:3857"), "11927883.438 -702730.255");
        assert_eq!(Crs::parse("EPSG:32748"), None);
    }

    #[test]
    fn bbox_reads_every_system() {
        let near = |got: Option<[f64; 4]>| {
            let g = got.unwrap();
            assert!(g.iter().zip([107.0, -7.0, 108.0, -6.0]).all(|(a, b)| (a - b).abs() < 1e-6), "{g:?}");
        };
        near(bbox("-7,107,-6,108", WGS84));
        near(bbox("107,-7,108,-6,EPSG:4326", WGS84));
        near(bbox("-7,107,-6,108,urn:ogc:def:crs:EPSG::4326", CRS84));
        near(bbox("11911185.514,-781182.214,12022505.004,-669141.057,urn:ogc:def:crs:EPSG::3857", WGS84));
        for bad in ["", "1,2,3", "1,2,3,x", "NaN,1,2,3", "5,5,1,1", "1,2,3,4,EPSG:1", "1,2,3,4,EPSG:4326,6"] {
            assert_eq!(bbox(bad, WGS84), None, "{bad}");
        }
    }

    #[test]
    fn filters_are_understood_or_refused() {
        let env = "<gml:Envelope srsName='EPSG:4326'><gml:lowerCorner>107 -7</gml:lowerCorner><gml:upperCorner>108 -6</gml:upperCorner></gml:Envelope>";
        let f = |inner: &str| filter(&format!("<fes:Filter xmlns:fes='http://www.opengis.net/fes/2.0' xmlns:gml='g'>{inner}</fes:Filter>"));
        let bbox = f(&format!("<fes:BBOX><fes:ValueReference>geohub:geom</fes:ValueReference>{env}</fes:BBOX>"));
        assert_eq!(bbox, Some(Filter::Bbox("107,-7,108,-6,EPSG:4326".into())));
        let ids = f("<fes:ResourceId rid='ds_1.a'/><fes:ResourceId rid=\"ds_1.b\"></fes:ResourceId>");
        assert_eq!(ids, Some(Filter::Ids(vec!["ds_1.a".into(), "ds_1.b".into()])));
        for bad in [
            String::new(),
            "<fes:ResourceId/>".into(),
            "<fes:PropertyIsEqualTo><fes:ValueReference>a</fes:ValueReference></fes:PropertyIsEqualTo>".into(),
            format!("<fes:Not><fes:BBOX>{env}</fes:BBOX></fes:Not>"),
            format!("<fes:BBOX>{env}</fes:BBOX><fes:BBOX>{env}</fes:BBOX>"),
            format!("<fes:BBOX>{env}</fes:BBOX><fes:ResourceId rid='x'/>"),
            format!("<fes:BBOX><fes:ValueReference>nama</fes:ValueReference>{env}</fes:BBOX>"),
            "<fes:BBOX/>".into(),
        ] {
            assert_eq!(f(&bad), None, "{bad}");
        }
        assert_eq!(filter("<Filter><BBOX>"), None, "not closed");
        assert_eq!(filter("geom = 1"), None);
    }

    #[test]
    fn geometry_is_promoted_and_ids_are_unique() {
        let ring = json!([[0, 0], [1, 0], [1, 1], [0, 0]]);
        let g = geometry(&json!({"type": "Polygon", "coordinates": [ring, ring]}), true, CRS84, "x").unwrap();
        assert!(g.starts_with("<gml:MultiSurface gml:id=\"x.g0\" srsName=\"urn:ogc:def:crs:OGC:1.3:CRS84\""), "{g}");
        assert!(g.contains("<gml:surfaceMember><gml:Polygon gml:id=\"x.g1\"><gml:exterior>") && g.contains("<gml:interior>"), "{g}");
        assert!(g.contains("<gml:posList>0 0 1 0 1 1 0 0</gml:posList>"), "{g}");
        let c = json!({"type": "GeometryCollection", "geometries": [{"type": "Point", "coordinates": [1, 2]}, {"type": "LineString", "coordinates": [[1, 2], [3, 4]]}]});
        let g = geometry(&c, false, CRS84, "x").unwrap();
        assert!(g.contains("gml:id=\"x.g2\"") && g.matches("srsName").count() == 1, "{g}");
        assert_eq!(geometry(&json!({"type": "Point", "coordinates": []}), false, CRS84, "x"), None);
    }
}
