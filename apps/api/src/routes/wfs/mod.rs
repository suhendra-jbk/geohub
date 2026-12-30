//! Read-only WFS 2.0 at `/ogc/wfs`, for ArcGIS and older desktop GIS that cannot read OGC API
//! Features. `/ogc/wfs/{id}` is the same service with one dataset in it.
//!
//! Who may read which datasets, rows and fields is decided where `/ogc` decides it; this module
//! only speaks another protocol: requests as query parameters, answers as GML 3.2.

mod xml;

use std::collections::HashMap;
use std::fmt::Write;

use axum::{
    extract::{Path, RawQuery, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use geohub_policy::{DataAccess, Principal};
use serde_json::Value;
use uuid::Uuid;

use super::features::masked_props;
use super::ogc_features::{base_url, check_rate, readable_collection, readable_collections, visible_extent};
use super::schema::read_schema;
use crate::acl::{self, AssetHead};
use crate::auth::{MaybeAuth, ReqMeta};
use crate::datasource::live::{self, Want};
use crate::error::AppError;
use crate::fileexport::source::{declared_geometry, geometry_of};
use crate::state::AppState;
use xml::{esc, Crs, Field, GEOM, NS};

/// Features in one answer, also when the client does not ask for a number.
const MAX_COUNT: i64 = 10_000;
const GML: &str = "application/gml+xml; version=3.2";
const GET_BY_ID: &str = "urn:ogc:def:query:OGC-WFS::GetFeatureById";
const NAMESPACES: &str = "xmlns:wfs=\"http://www.opengis.net/wfs/2.0\" xmlns:gml=\"http://www.opengis.net/gml/3.2\" \
     xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xmlns:geohub=\"urn:geohub:features\"";
const GML_XSD: &str = "http://www.opengis.net/gml/3.2 http://schemas.opengis.net/gml/3.2.1/gml.xsd";
const WFS_XSD: &str = "http://www.opengis.net/wfs/2.0 http://schemas.opengis.net/wfs/2.0/wfs.xsd";

// ------------------------------------------------------------------ errors

/// An error as WFS clients read it: an OWS exception report.
struct Fault {
    status: StatusCode,
    code: &'static str,
    locator: String,
    text: String,
}

type Result<T> = std::result::Result<T, Fault>;

fn fault(code: &'static str, locator: &str, text: impl Into<String>) -> Fault {
    Fault { status: StatusCode::BAD_REQUEST, code, locator: locator.into(), text: text.into() }
}

fn invalid(locator: &str, text: impl Into<String>) -> Fault {
    fault("InvalidParameterValue", locator, text)
}

impl From<AppError> for Fault {
    fn from(e: AppError) -> Self {
        let (text, code) = (e.to_string(), if matches!(e, AppError::NotFound) { "NotFound" } else { "NoApplicableCode" });
        // The usual response knows the status, and logs what is internal.
        Fault { status: e.into_response().status(), code, locator: String::new(), text }
    }
}

impl From<sqlx::Error> for Fault {
    fn from(e: sqlx::Error) -> Self {
        AppError::from(e).into()
    }
}

impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        let locator = if self.locator.is_empty() { String::new() } else { format!(" locator=\"{}\"", esc(&self.locator)) };
        let mut res = xml_response(
            "text/xml",
            format!(
                "<ows:ExceptionReport xmlns:ows=\"http://www.opengis.net/ows/1.1\" version=\"2.0.0\">\
                 <ows:Exception exceptionCode=\"{}\"{locator}><ows:ExceptionText>{}</ows:ExceptionText></ows:Exception>\
                 </ows:ExceptionReport>",
                self.code,
                esc(&self.text)
            ),
        );
        *res.status_mut() = self.status;
        if self.status == StatusCode::UNAUTHORIZED {
            res.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Basic realm=\"GeoHub\""));
        }
        res
    }
}

fn xml_response(content_type: &'static str, body: String) -> Response {
    let mut res = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n{body}").into_response();
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    // The answer depends on who asks.
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-cache"));
    res
}

// ------------------------------------------------------------------ requests

/// The query parameters; their names are not case-sensitive.
struct Params(HashMap<String, String>);

impl Params {
    fn parse(query: &str) -> Self {
        let pairs = url::form_urlencoded::parse(query.as_bytes());
        Params(pairs.map(|(k, v)| (k.to_ascii_lowercase(), v.into_owned())).collect())
    }

    /// A parameter with a value; an empty one counts as absent.
    fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(|v| v.trim()).filter(|v| !v.is_empty())
    }

    fn number(&self, name: &str) -> Result<Option<i64>> {
        self.get(name)
            .map(|v| v.parse::<i64>().ok().filter(|n| *n >= 0).ok_or_else(|| invalid(name, "expected a number of 0 or more")))
            .transpose()
    }

    /// The names in a list parameter, without namespace prefixes: `(ns:a,ns:b)` → `a`, `b`.
    fn names(&self, name: &str) -> Vec<String> {
        let list = self.get(name).unwrap_or_default();
        list.split([',', '(', ')'])
            .map(|n| n.trim().rsplit([':', '/']).next().unwrap_or_default().to_string())
            .filter(|n| !n.is_empty())
            .collect()
    }

    /// WFS 2.0 calls it `typeNames`; 1.x clients say `typeName`.
    fn type_names(&self) -> Vec<String> {
        let names = self.names("typenames");
        if names.is_empty() {
            self.names("typename")
        } else {
            names
        }
    }
}

struct Ctx {
    state: AppState,
    p: Option<Principal>,
    /// Public URL of the site, and of this service.
    base: String,
    url: String,
    /// The only dataset of `/ogc/wfs/{id}`.
    only: Option<Uuid>,
}

pub async fn all(
    State(state): State<AppState>,
    auth: std::result::Result<MaybeAuth, AppError>,
    meta: ReqMeta,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Response {
    serve(state, auth, meta, headers, query, None).await
}

pub async fn one(
    State(state): State<AppState>,
    auth: std::result::Result<MaybeAuth, AppError>,
    meta: ReqMeta,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    RawQuery(query): RawQuery,
) -> Response {
    serve(state, auth, meta, headers, query, Some(id)).await
}

async fn serve(
    state: AppState,
    auth: std::result::Result<MaybeAuth, AppError>,
    meta: ReqMeta,
    headers: HeaderMap,
    query: Option<String>,
    only: Option<Uuid>,
) -> Response {
    let run = async {
        let MaybeAuth(p) = auth?;
        check_rate(&state, p.as_ref(), &meta)?;
        let base = base_url(&state, &headers);
        let url = match only {
            Some(id) => format!("{base}/ogc/wfs/{id}"),
            None => format!("{base}/ogc/wfs"),
        };
        Ctx { state, p, base, url, only }.answer(&Params::parse(&query.unwrap_or_default())).await
    };
    run.await.unwrap_or_else(|f: Fault| f.into_response())
}

/// A dataset as a feature type.
struct Layer {
    head: AssetHead,
    access: DataAccess,
    fields: Vec<Field>,
    /// As `fileexport` names it: `Point`, `MultiPolygon`, ..., or `Geometry` when mixed.
    geometry: String,
}

fn type_name(id: Uuid) -> String {
    format!("ds_{}", id.simple())
}

fn dataset_id(type_name: &str) -> Option<Uuid> {
    Uuid::try_parse(type_name.strip_prefix("ds_")?).ok()
}

/// `ds_<dataset>.<feature>`, the `gml:id` of a feature.
fn parse_feature_id(s: &str) -> Option<(Uuid, Uuid)> {
    let (ds, f) = s.split_once('.')?;
    Some((dataset_id(ds)?, Uuid::try_parse(f).ok()?))
}

impl Ctx {
    async fn answer(&self, q: &Params) -> Result<Response> {
        if q.get("service").is_some_and(|s| !s.eq_ignore_ascii_case("WFS")) {
            return Err(invalid("service", "this is a WFS"));
        }
        let request = q.get("request").ok_or_else(|| fault("MissingParameterValue", "request", "the parameter request is missing"))?;
        let request = request.to_ascii_lowercase();
        if request == "getcapabilities" {
            let accepts = q.get("acceptversions");
            if accepts.is_some_and(|v| !v.split(',').any(|v| v.trim().starts_with("2.0"))) {
                return Err(fault("VersionNegotiationFailed", "acceptVersions", "this service speaks WFS 2.0.0"));
            }
            return self.capabilities().await;
        }
        if q.get("version").is_some_and(|v| !v.starts_with("2.0")) {
            return Err(invalid("version", "this service speaks WFS 2.0.0"));
        }
        match request.as_str() {
            "describefeaturetype" => self.describe(q).await,
            "getfeature" => self.features(q).await,
            "liststoredqueries" => Ok(xml_response("text/xml", stored_queries(false))),
            "describestoredqueries" => {
                if let Some(id) = q.get("storedquery_id").filter(|id| *id != GET_BY_ID) {
                    return Err(invalid("storedquery_id", format!("no stored query {id}")));
                }
                Ok(xml_response("text/xml", stored_queries(true)))
            }
            _ => Err(fault("OperationNotSupported", "request", "no such operation, or this read-only service does not have it")),
        }
    }

    async fn readable(&self, id: Uuid) -> Result<(AssetHead, DataAccess)> {
        if self.only.is_some_and(|only| only != id) {
            return Err(AppError::NotFound.into());
        }
        match readable_collection(&self.state, self.p.as_ref(), id).await {
            // Desktop clients send a key only after they are asked for one. A dataset that does not
            // exist gets the same answer, so it tells nothing.
            Err(AppError::NotFound) if self.p.is_none() => Err(AppError::Unauthorized.into()),
            r => Ok(r?),
        }
    }

    async fn readable_all(&self) -> Result<Vec<(AssetHead, DataAccess)>> {
        match self.only {
            Some(id) => Ok(vec![self.readable(id).await?]),
            None => Ok(readable_collections(&self.state, self.p.as_ref()).await?),
        }
    }

    async fn layer(&self, head: AssetHead, access: DataAccess) -> Result<Layer> {
        let (config,): (Value,) = sqlx::query_as("SELECT config FROM assets WHERE id = $1").bind(head.id).fetch_one(&self.state.db).await?;
        let mut defs: Vec<(String, String)> =
            read_schema(&config).into_iter().filter(|d| access.fields.allows(&d.name)).map(|d| (d.name, d.data_type)).collect();
        let mut geometry = config["geometry_type"].as_str().and_then(declared_geometry);

        // Data that came in through the API can have no schema: look at the rows.
        let no_schema = config["schema"].as_array().is_none_or(|s| s.is_empty());
        if no_schema || geometry.is_none() {
            let pred = acl::row_predicate(&access.read_rows, self.p.as_ref(), "f.props", "f.geom", 3);
            let rows = live::rows(&self.state, &head, Want::All).await?;
            let sql = format!(
                "WITH r AS MATERIALIZED (
                     SELECT GeometryType(f.geom) AS kind, {props} AS props FROM {table} f
                      WHERE f.asset_id = $1 AND NOT f.deleted AND {pred})
                 SELECT ARRAY(SELECT DISTINCT kind FROM r WHERE kind IS NOT NULL),
                        ARRAY(SELECT DISTINCT k FROM r, jsonb_object_keys(r.props) k WHERE k NOT LIKE '\\_\\_%' ORDER BY k)",
                props = masked_props(2),
                table = rows.table(3 + pred.binds.len()),
                pred = pred.sql
            );
            let query =
                sqlx::query_as::<_, (Vec<String>, Vec<String>)>(sqlx::AssertSqlSafe(sql)).bind(head.id).bind(access.fields.as_list());
            let (kinds, keys) = rows.bind(acl::bind_all_as(query, &pred.binds)).fetch_one(&self.state.db).await?;
            geometry = geometry.or_else(|| geometry_of(&kinds));
            if no_schema {
                defs = keys.into_iter().map(|k| (k, "text".into())).collect();
            }
        }
        Ok(Layer { head, access, fields: xml::fields(defs), geometry: geometry.unwrap_or_else(|| "Geometry".into()) })
    }

    async fn layer_named(&self, name: &str) -> Result<Layer> {
        let id = dataset_id(name).ok_or_else(|| invalid("typeNames", format!("no feature type {name}")))?;
        let (head, access) = self.readable(id).await?;
        self.layer(head, access).await
    }

    // ---------------------------------------------------------------- answers

    async fn capabilities(&self) -> Result<Response> {
        let mut types = String::new();
        for (head, access) in self.readable_all().await? {
            let extent = visible_extent(&self.state, self.p.as_ref(), &head, &access).await?;
            let bbox = extent.map_or_else(String::new, |[x0, y0, x1, y1]| {
                format!(
                    "<ows:WGS84BoundingBox><ows:LowerCorner>{x0} {y0}</ows:LowerCorner>\
                     <ows:UpperCorner>{x1} {y1}</ows:UpperCorner></ows:WGS84BoundingBox>"
                )
            });
            let _ = write!(
                types,
                "<wfs:FeatureType><wfs:Name>geohub:{}</wfs:Name><wfs:Title>{}</wfs:Title>\
                 <wfs:DefaultCRS>{}</wfs:DefaultCRS><wfs:OtherCRS>{}</wfs:OtherCRS><wfs:OtherCRS>{}</wfs:OtherCRS>\
                 <wfs:OutputFormats><wfs:Format>{GML}</wfs:Format></wfs:OutputFormats>{bbox}</wfs:FeatureType>",
                type_name(head.id),
                esc(&head.title),
                xml::WGS84.name,
                xml::WEB_MERCATOR.name,
                xml::CRS84.name,
            );
        }
        let operation = |name: &str, parameters: &[(&str, &str)]| {
            let parameters: String = parameters
                .iter()
                .map(|(n, v)| {
                    format!("<ows:Parameter name=\"{n}\"><ows:AllowedValues><ows:Value>{v}</ows:Value></ows:AllowedValues></ows:Parameter>")
                })
                .collect();
            format!(
                "<ows:Operation name=\"{name}\"><ows:DCP><ows:HTTP><ows:Get xlink:href=\"{}\"/></ows:HTTP></ows:DCP>{parameters}</ows:Operation>",
                esc(&self.url)
            )
        };
        let constraint = |(name, value): &(&str, &str)| {
            format!("<ows:Constraint name=\"{name}\"><ows:NoValues/><ows:DefaultValue>{value}</ows:DefaultValue></ows:Constraint>")
        };
        let service: String = [
            ("ImplementsBasicWFS", "FALSE"),
            ("ImplementsTransactionalWFS", "FALSE"),
            ("ImplementsLockingWFS", "FALSE"),
            ("KVPEncoding", "TRUE"),
            ("XMLEncoding", "FALSE"),
            ("SOAPEncoding", "FALSE"),
            ("ImplementsInheritance", "FALSE"),
            ("ImplementsRemoteResolve", "FALSE"),
            ("ImplementsResultPaging", "TRUE"),
            ("ImplementsStandardJoins", "FALSE"),
            ("ImplementsSpatialJoins", "FALSE"),
            ("ImplementsTemporalJoins", "FALSE"),
            ("ImplementsFeatureVersioning", "FALSE"),
            ("ManageStoredQueries", "FALSE"),
            ("CountDefault", &MAX_COUNT.to_string()),
        ]
        .iter()
        .map(constraint)
        .collect();
        let filter: String = [
            ("ImplementsQuery", "TRUE"),
            ("ImplementsAdHocQuery", "FALSE"),
            ("ImplementsFunctions", "FALSE"),
            ("ImplementsResourceId", "TRUE"),
            ("ImplementsMinStandardFilter", "FALSE"),
            ("ImplementsStandardFilter", "FALSE"),
            ("ImplementsMinSpatialFilter", "TRUE"),
            ("ImplementsSpatialFilter", "FALSE"),
            ("ImplementsMinTemporalFilter", "FALSE"),
            ("ImplementsTemporalFilter", "FALSE"),
            ("ImplementsVersionNav", "FALSE"),
            ("ImplementsSorting", "FALSE"),
            ("ImplementsExtendedOperators", "FALSE"),
            ("ImplementsMinimumXPath", "FALSE"),
            ("ImplementsSchemaElementFunc", "FALSE"),
        ]
        .iter()
        .map(|c| constraint(c).replace("ows:Constraint", "fes:Constraint"))
        .collect();
        let operations = [
            operation("GetCapabilities", &[("AcceptVersions", "2.0.0")]),
            operation("DescribeFeatureType", &[("outputFormat", GML)]),
            operation("GetFeature", &[("outputFormat", GML)]),
            operation("ListStoredQueries", &[]),
            operation("DescribeStoredQueries", &[]),
        ]
        .concat();
        Ok(xml_response(
            "text/xml",
            format!(
                "<wfs:WFS_Capabilities version=\"2.0.0\" {NAMESPACES} xmlns:ows=\"http://www.opengis.net/ows/1.1\" \
                 xmlns:fes=\"http://www.opengis.net/fes/2.0\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" xsi:schemaLocation=\"{WFS_XSD}\">\
                 <ows:ServiceIdentification><ows:Title>GeoHub</ows:Title><ows:ServiceType>WFS</ows:ServiceType>\
                 <ows:ServiceTypeVersion>2.0.0</ows:ServiceTypeVersion></ows:ServiceIdentification>\
                 <ows:ServiceProvider><ows:ProviderName>GeoHub</ows:ProviderName><ows:ProviderSite xlink:href=\"{}\"/>\
                 <ows:ServiceContact/></ows:ServiceProvider>\
                 <ows:OperationsMetadata>{operations}\
                 <ows:Parameter name=\"version\"><ows:AllowedValues><ows:Value>2.0.0</ows:Value></ows:AllowedValues></ows:Parameter>\
                 {service}</ows:OperationsMetadata>\
                 <wfs:FeatureTypeList>{types}</wfs:FeatureTypeList>\
                 <fes:Filter_Capabilities><fes:Conformance>{filter}</fes:Conformance>\
                 <fes:Id_Capabilities><fes:ResourceIdentifier name=\"fes:ResourceId\"/></fes:Id_Capabilities>\
                 <fes:Spatial_Capabilities><fes:GeometryOperands><fes:GeometryOperand name=\"gml:Envelope\"/></fes:GeometryOperands>\
                 <fes:SpatialOperators><fes:SpatialOperator name=\"BBOX\"/></fes:SpatialOperators></fes:Spatial_Capabilities>\
                 </fes:Filter_Capabilities>\
                 </wfs:WFS_Capabilities>",
                esc(&self.base)
            ),
        ))
    }

    async fn describe(&self, q: &Params) -> Result<Response> {
        let names = q.type_names();
        let mut layers = Vec::new();
        if names.is_empty() {
            for (head, access) in self.readable_all().await? {
                let id = head.id;
                match self.layer(head, access).await {
                    Ok(l) => layers.push(l),
                    // A source that is down must not take the other datasets with it.
                    Err(f) if f.status == StatusCode::BAD_GATEWAY => tracing::warn!(dataset = %id, "left out of the WFS schema"),
                    Err(f) => return Err(f),
                }
            }
        }
        for name in &names {
            layers.push(self.layer_named(name).await?);
        }
        let mut body = String::new();
        for l in &layers {
            let name = type_name(l.head.id);
            let mut elements =
                format!("<xsd:element name=\"{GEOM}\" type=\"{}\" minOccurs=\"0\" nillable=\"true\"/>", xml::geometry_type(&l.geometry));
            for f in &l.fields {
                let ty = xml::xsd_type(&f.ty);
                let _ = write!(elements, "<xsd:element name=\"{}\" type=\"{ty}\" minOccurs=\"0\" nillable=\"true\"/>", f.element);
            }
            let _ = write!(
                body,
                "<xsd:complexType name=\"{name}Type\"><xsd:complexContent><xsd:extension base=\"gml:AbstractFeatureType\">\
                 <xsd:sequence>{elements}</xsd:sequence></xsd:extension></xsd:complexContent></xsd:complexType>\
                 <xsd:element name=\"{name}\" type=\"geohub:{name}Type\" substitutionGroup=\"gml:AbstractFeature\"/>"
            );
        }
        Ok(xml_response(
            GML,
            format!(
                "<xsd:schema xmlns:xsd=\"http://www.w3.org/2001/XMLSchema\" xmlns:gml=\"http://www.opengis.net/gml/3.2\" \
                 xmlns:geohub=\"{NS}\" targetNamespace=\"{NS}\" elementFormDefault=\"qualified\">\
                 <xsd:import namespace=\"http://www.opengis.net/gml/3.2\" schemaLocation=\"http://schemas.opengis.net/gml/3.2.1/gml.xsd\"/>\
                 {body}</xsd:schema>"
            ),
        ))
    }

    async fn features(&self, q: &Params) -> Result<Response> {
        // Ignoring one of these would give features that were not asked for.
        if q.get("sortby").is_some() {
            return Err(fault("OptionNotSupported", "sortBy", "sorting is not supported"));
        }
        let (mut bbox, mut ids) = (q.get("bbox").map(String::from), None);
        if let Some(v) = q.get("resourceid") {
            ids = Some(v.split(',').map(|s| s.trim().to_string()).collect::<Vec<_>>());
        }
        if let Some(f) = q.get("filter") {
            if bbox.is_some() || ids.is_some() {
                return Err(invalid("filter", "filter, bbox and resourceId exclude each other"));
            }
            match xml::filter(f) {
                Some(xml::Filter::Bbox(b)) => bbox = Some(b),
                Some(xml::Filter::Ids(i)) => ids = Some(i),
                None => return Err(fault("OptionNotSupported", "filter", "only a BBOX on geom, or ResourceId, can be a filter")),
            }
        }
        if let Some(f) = q.get("outputformat") {
            let f = f.to_ascii_lowercase();
            if !(f.contains("gml") && (f.contains("3.2") || f.contains("32"))) {
                return Err(invalid("outputFormat", format!("the only format is {GML}")));
            }
        }
        let crs = match q.get("srsname") {
            Some(s) => Crs::parse(s).ok_or_else(|| invalid("srsName", format!("no coordinate system {s}")))?,
            None => xml::WGS84,
        };
        if let Some(query) = q.get("storedquery_id") {
            if query != GET_BY_ID {
                return Err(invalid("storedquery_id", format!("no stored query {query}")));
            }
            return self.feature_by_id(q, crs).await;
        }

        let ids: Option<Vec<(Uuid, Uuid)>> = ids
            .map(|v| v.iter().map(|s| parse_feature_id(s).ok_or_else(|| invalid("resourceId", format!("no feature {s}")))).collect())
            .transpose()?;
        let mut names = q.type_names();
        if let (true, Some(ids)) = (names.is_empty(), &ids) {
            names = ids.iter().map(|(ds, _)| type_name(*ds)).collect();
            names.dedup();
        }
        let name = match names.as_slice() {
            [] => return Err(fault("MissingParameterValue", "typeNames", "the parameter typeNames is missing")),
            [one] => one,
            _ => return Err(invalid("typeNames", "ask for one feature type at a time")),
        };
        let mut layer = self.layer_named(name).await?;
        let ids = ids.map(|v| v.into_iter().filter(|(ds, _)| *ds == layer.head.id).map(|(_, f)| f).collect::<Vec<_>>());

        let bbox = bbox
            .map(|b| xml::bbox(&b, xml::WGS84).ok_or_else(|| invalid("bbox", "expected two corners and, optionally, a coordinate system")))
            .transpose()?;
        let mut with_geometry = true;
        let wanted = q.names("propertyname");
        if !wanted.is_empty() && !wanted.iter().any(|w| w == "*") {
            if let Some(w) = wanted.iter().find(|w| *w != GEOM && !layer.fields.iter().any(|f| f.element == **w)) {
                return Err(invalid("propertyName", format!("no property {w}")));
            }
            with_geometry = wanted.iter().any(|w| w == GEOM);
            layer.fields.retain(|f| wanted.contains(&f.element));
        }
        // WFS 2.0 says `count`, 1.x says `maxFeatures`.
        let count = q.number("count")?.or(q.number("maxfeatures")?).unwrap_or(MAX_COUNT).min(MAX_COUNT);
        let offset = q.number("startindex")?.unwrap_or(0);
        let hits = q.get("resulttype").is_some_and(|r| r.eq_ignore_ascii_case("hits"));

        let count = if hits { None } else { Some(count) };
        let (matched, rows) = self.query(&layer, bbox, ids.as_deref(), count, offset).await?;
        let mut members = String::new();
        for row in &rows {
            let _ = write!(members, "<wfs:member>{}</wfs:member>", feature(&layer, row, with_geometry, crs, ""));
        }
        let end = offset + rows.len() as i64;
        let next = if !rows.is_empty() && end < matched { format!(" next=\"{}\"", esc(&self.next(q, end))) } else { String::new() };
        Ok(xml_response(
            GML,
            format!(
                "<wfs:FeatureCollection {NAMESPACES} xsi:schemaLocation=\"{WFS_XSD} {GML_XSD} {}\" timeStamp=\"{}\" \
                 numberMatched=\"{matched}\" numberReturned=\"{}\"{next}>{members}</wfs:FeatureCollection>",
                self.schema_location(&layer),
                chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
                rows.len(),
            ),
        ))
    }

    /// The stored query every WFS has. Its answer is the feature itself, not a collection.
    async fn feature_by_id(&self, q: &Params, crs: Crs) -> Result<Response> {
        let id = q.get("id").ok_or_else(|| fault("MissingParameterValue", "id", "the parameter id is missing"))?;
        let not_found = || Fault { status: StatusCode::NOT_FOUND, ..fault("NotFound", "id", "no such feature") };
        let (ds, fid) = parse_feature_id(id).ok_or_else(not_found)?;
        let layer = self.layer_named(&type_name(ds)).await?;
        let (_, rows) = self.query(&layer, None, Some(&[fid]), Some(1), 0).await?;
        let row = rows.first().ok_or_else(not_found)?;
        let attributes = format!(" {NAMESPACES} xsi:schemaLocation=\"{GML_XSD} {}\"", self.schema_location(&layer));
        Ok(xml_response(GML, feature(&layer, row, true, crs, &attributes)))
    }

    /// How many features match, and `count` of them from `offset` on (none without `count`).
    async fn query(
        &self,
        layer: &Layer,
        bbox: Option<[f64; 4]>,
        ids: Option<&[Uuid]>,
        count: Option<i64>,
        offset: i64,
    ) -> Result<(i64, Vec<Row>)> {
        let access = &layer.access;
        // $1 asset, $2..$5 bbox, $6 ids, $7 fields, $8 limit, $9 offset, then policy binds.
        let pred = acl::row_predicate(&access.read_rows, self.p.as_ref(), "f.props", "f.geom", 10);
        let rows = live::rows(&self.state, &layer.head, bbox.map_or(Want::All, Want::Bbox)).await?;
        let from = format!(
            "FROM {table} f
              WHERE f.asset_id = $1 AND NOT f.deleted
                AND ($2::float8 IS NULL OR f.geom && ST_MakeEnvelope($2, $3, $4, $5, 4326))
                AND ($6::uuid[] IS NULL OR f.id = ANY($6))
                AND {pred}",
            table = rows.table(10 + pred.binds.len()),
            pred = pred.sql
        );
        // ArcGIS takes the direction of the rings as it comes, and needs the outer one clockwise.
        let page = format!(
            "SELECT f.id, ST_AsGeoJSON(ST_ForcePolygonCW(ST_Force2D(f.geom)), 7)::jsonb, {props} {from} ORDER BY f.id LIMIT $8 OFFSET $9",
            props = masked_props(7)
        );
        let total = format!("SELECT count(*) {from}");
        let fields = access.fields.as_list();
        macro_rules! run {
            ($row:ty, $sql:expr) => {{
                let mut q = sqlx::query_as::<_, $row>(sqlx::AssertSqlSafe($sql)).bind(layer.head.id);
                for i in 0..4 {
                    q = q.bind(bbox.map(|b| b[i]));
                }
                let q = q.bind(ids).bind(&fields).bind(count).bind(offset);
                rows.bind(acl::bind_all_as(q, &pred.binds))
            }};
        }
        let (matched,): (i64,) = run!((i64,), total).fetch_one(&self.state.db).await?;
        let found = match count {
            Some(n) if n > 0 => run!(Row, page).fetch_all(&self.state.db).await?,
            _ => Vec::new(),
        };
        Ok((matched, found))
    }

    /// The same request for the next page. Credentials never go into a link.
    fn next(&self, q: &Params, start: i64) -> String {
        let mut pairs: Vec<_> = q.0.iter().filter(|(k, _)| !matches!(k.as_str(), "startindex" | "access_token")).collect();
        pairs.sort();
        let query =
            url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).append_pair("startindex", &start.to_string()).finish();
        format!("{}?{query}", self.url)
    }

    fn schema_location(&self, layer: &Layer) -> String {
        esc(&format!(
            "{NS} {}?service=WFS&version=2.0.0&request=DescribeFeatureType&typeNames=geohub:{}",
            self.url,
            type_name(layer.head.id)
        ))
    }
}

/// Id, geometry as GeoJSON, readable properties.
type Row = (Uuid, Option<Value>, Value);

fn feature(layer: &Layer, (id, geometry, props): &Row, with_geometry: bool, crs: Crs, attributes: &str) -> String {
    let name = type_name(layer.head.id);
    let gml_id = format!("{name}.{id}");
    let mut out = format!("<geohub:{name} gml:id=\"{gml_id}\"{attributes}>");
    let multi = layer.geometry.starts_with("Multi");
    let geometry = geometry.as_ref().filter(|_| with_geometry);
    if let Some(g) = geometry.and_then(|g| xml::geometry(g, multi, crs, &gml_id)) {
        let _ = write!(out, "<geohub:{GEOM}>{g}</geohub:{GEOM}>");
    }
    for f in &layer.fields {
        if let Some(v) = props.get(&f.key).and_then(|v| xml::value(&f.ty, v)) {
            let _ = write!(out, "<geohub:{0}>{v}</geohub:{0}>", f.element);
        }
    }
    let _ = write!(out, "</geohub:{name}>");
    out
}

fn stored_queries(describe: bool) -> String {
    if describe {
        format!(
            "<wfs:DescribeStoredQueriesResponse {NAMESPACES} xmlns:xsd=\"http://www.w3.org/2001/XMLSchema\" xsi:schemaLocation=\"{WFS_XSD}\">\
             <wfs:StoredQueryDescription id=\"{GET_BY_ID}\"><wfs:Title>Get feature by identifier</wfs:Title>\
             <wfs:Parameter name=\"id\" type=\"xsd:string\"/>\
             <wfs:QueryExpressionText isPrivate=\"true\" language=\"urn:ogc:def:queryLanguage:OGC-WFS::WFSQueryExpression\" returnFeatureTypes=\"\"/>\
             </wfs:StoredQueryDescription></wfs:DescribeStoredQueriesResponse>"
        )
    } else {
        format!(
            "<wfs:ListStoredQueriesResponse {NAMESPACES} xsi:schemaLocation=\"{WFS_XSD}\"><wfs:StoredQuery id=\"{GET_BY_ID}\">\
             <wfs:Title>Get feature by identifier</wfs:Title><wfs:ReturnFeatureType/></wfs:StoredQuery></wfs:ListStoredQueriesResponse>"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameters_ignore_case_and_prefixes() {
        let q = Params::parse("SERVICE=WFS&TypeNames=(geohub:ds_1,ns0:ds_2)&bbox=&COUNT=-1&startIndex=5");
        assert_eq!(q.get("service"), Some("WFS"));
        assert_eq!(q.type_names(), ["ds_1", "ds_2"]);
        assert_eq!(q.get("bbox"), None);
        assert!(q.number("count").is_err());
        assert_eq!(q.number("startindex").ok().flatten(), Some(5));
        assert_eq!(Params::parse("typename=a:b").type_names(), ["b"]);
    }

    #[test]
    fn feature_ids_round_trip() {
        let (ds, f) = (Uuid::new_v4(), Uuid::new_v4());
        assert_eq!(parse_feature_id(&format!("{}.{f}", type_name(ds))), Some((ds, f)));
        for bad in ["", "ds_x.y", "x", &f.to_string()] {
            assert_eq!(parse_feature_id(bad), None, "{bad}");
        }
    }
}
