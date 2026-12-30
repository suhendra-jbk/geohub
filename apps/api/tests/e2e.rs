//! End-to-end test against a running stack.
//!
//!   GEOHUB_E2E_URL=http://127.0.0.1:8080 GEOHUB_E2E_ADMIN=admin GEOHUB_E2E_PASSWORD=... cargo test -p geohub-api --test e2e -- --nocapture
//!
//! Skipped (passes trivially) when GEOHUB_E2E_URL is not set. Checks that need
//! direct database access (e.g. expired API keys) also run when
//! GEOHUB_E2E_DB_URL points at the stack's Postgres.

use reqwest::{Client, StatusCode};
use serde_json::{json, Value};

struct Api {
    base: String,
    http: Client,
    token: Option<String>,
}

impl Api {
    fn new(base: &str) -> Self {
        Self { base: base.trim_end_matches('/').into(), http: Client::builder().cookie_store(true).build().unwrap(), token: None }
    }
    fn req(&self, m: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let r = self.http.request(m, format!("{}{}", self.base, path));
        match &self.token {
            Some(t) => r.bearer_auth(t),
            None => r,
        }
    }
    async fn call(&self, m: reqwest::Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut r = self.req(m, path);
        if let Some(b) = body {
            r = r.json(&b);
        }
        let res = r.send().await.unwrap();
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        (status, serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }
    async fn get(&self, p: &str) -> (StatusCode, Value) {
        self.call(reqwest::Method::GET, p, None).await
    }
    async fn post(&self, p: &str, b: Value) -> (StatusCode, Value) {
        self.call(reqwest::Method::POST, p, Some(b)).await
    }
    async fn put(&self, p: &str, b: Value) -> (StatusCode, Value) {
        self.call(reqwest::Method::PUT, p, Some(b)).await
    }
    async fn patch(&self, p: &str, b: Value) -> (StatusCode, Value) {
        self.call(reqwest::Method::PATCH, p, Some(b)).await
    }
    async fn login(&mut self, u: &str, pw: &str) -> Value {
        let body = json!({ "username": u, "password": pw });
        let (mut s, mut v) = self.post("/api/auth/login", body.clone()).await;
        // Parallel tests can exceed the 10/min login limit; wait out the window once.
        if s == StatusCode::TOO_MANY_REQUESTS {
            tokio::time::sleep(std::time::Duration::from_secs(61)).await;
            (s, v) = self.post("/api/auth/login", body).await;
        }
        assert_eq!(s, StatusCode::OK, "login {u}: {v}");
        self.token = v["access_token"].as_str().map(String::from);
        v
    }
}

fn uid(v: &Value) -> String {
    v["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn end_to_end() {
    let Ok(base) = std::env::var("GEOHUB_E2E_URL") else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let admin_user = std::env::var("GEOHUB_E2E_ADMIN").unwrap_or_else(|_| "admin".into());
    let admin_pw = std::env::var("GEOHUB_E2E_PASSWORD").expect("GEOHUB_E2E_PASSWORD");
    let run = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();

    // ---- auth
    let mut admin = Api::new(&base);
    let (s, _) = admin.get("/api/me").await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _) = admin.post("/api/auth/login", json!({ "username": admin_user, "password": "wrong-password" })).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let me = admin.login(&admin_user, &admin_pw).await;
    assert_eq!(me["user"]["role"], "admin");
    // refresh rotates via HttpOnly cookie
    let (s, v) = admin.post("/api/auth/refresh", json!({})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    admin.token = v["access_token"].as_str().map(String::from);

    // ---- users: a field worker (member) and a read-only viewer
    let worker_name = format!("worker{run}");
    let viewer_name = format!("viewer{run}");
    let (s, w) = admin.post("/api/organization/members", json!({ "username": worker_name, "email": format!("{worker_name}@test.local"), "display_name": "Field Worker", "password": "worker-password-1", "role": "member" })).await;
    assert_eq!(s, StatusCode::OK, "{w}");
    let worker_id = uid(&w);
    let (s, v) = admin.post("/api/organization/members", json!({ "username": viewer_name, "email": format!("{viewer_name}@test.local"), "display_name": "Viewer", "password": "viewer-password-1", "role": "viewer" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // ---- team
    let (s, team) = admin.post("/api/teams", json!({ "name": format!("Survey Team {run}"), "access": "org", "open": false })).await;
    assert_eq!(s, StatusCode::OK, "{team}");
    let team_id = uid(&team);
    let (s, _) = admin.put(&format!("/api/teams/{team_id}/members"), json!({ "user_id": worker_id })).await;
    assert_eq!(s, StatusCode::OK);

    // ---- dataset with inline GeoJSON (legacy pattern) → moved into features table
    let fc = json!({ "type": "FeatureCollection", "features": [
        { "type": "Feature", "geometry": { "type": "Point", "coordinates": [107.15, -6.30] }, "properties": { "name": "A", "district": "Cikarang", "pop": 10, "secret": "x" } },
        { "type": "Feature", "geometry": { "type": "Point", "coordinates": [106.80, -6.20] }, "properties": { "name": "B", "district": "Jakarta", "pop": 50, "secret": "y" } }
    ]});
    let (s, ds) = admin.post("/api/assets", json!({ "title": format!("Sites {run}"), "type": "dataset", "access": "private", "tags": ["e2e"], "config": { "kind": "vector", "data": fc } })).await;
    assert_eq!(s, StatusCode::OK, "{ds}");
    let ds_id = uid(&ds);
    assert!(ds["config"].get("data").is_none(), "inline data must be moved out of config");
    let (_, detail) = admin.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(detail["feature_count"], 2);
    assert_eq!(detail["permission"], "manage");
    assert!(detail["extent"].is_array());

    let (_, list) = admin.get(&format!("/api/assets?q=Sites%20{run}")).await;
    assert_eq!(list.as_array().unwrap().len(), 1, "full-text search");

    // ---- private: the worker cannot see it (404, existence not leaked)
    let mut worker = Api::new(&base);
    worker.login(&worker_name, "worker-password-1").await;
    let (s, _) = worker.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = worker.get(&format!("/api/tiles/{ds_id}/0/0/0.pbf")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // ---- share edit to team; viewer role cannot share publicly etc.
    let (s, v) = admin
        .put(&format!("/api/assets/{ds_id}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, d) = worker.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(d["permission"], "edit");
    let (_, f) = worker.get(&format!("/api/assets/{ds_id}/features")).await;
    assert_eq!(f["features"].as_array().unwrap().len(), 2);

    // ---- row/field-level policy: team sees only Cikarang, only name+district+pop, can edit
    let (s, v) = admin
        .post(
            &format!("/api/assets/{ds_id}/policies"),
            json!({ "name": "Cikarang crew", "rule": {
                "principal": { "kind": "team", "id": team_id },
                "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
                "fields": ["name", "district", "pop"],
                "editable": true
            }}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, f) = worker.get(&format!("/api/assets/{ds_id}/features")).await;
    let feats = f["features"].as_array().unwrap();
    assert_eq!(feats.len(), 1, "row filter applied: {f}");
    assert_eq!(feats[0]["properties"]["name"], "A");
    assert!(feats[0]["properties"].get("secret").is_none(), "field hidden");
    let (_, d) = worker.get(&format!("/api/assets/{ds_id}")).await;
    assert!(d["feature_count"].is_null(), "row count must not leak under row policies");
    let (_, acc) = worker.get(&format!("/api/assets/{ds_id}/access")).await;
    assert_eq!(acc["restricted"], true);
    assert_eq!(acc["can_write"], true);

    // tiles honour the same policy (z0 covers everything)
    let res = worker.req(reqwest::Method::GET, &format!("/api/tiles/{ds_id}/0/0/0.pbf")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let worker_tile = res.bytes().await.unwrap();
    let res = admin.req(reqwest::Method::GET, &format!("/api/tiles/{ds_id}/0/0/0.pbf")).send().await.unwrap();
    let admin_tile = res.bytes().await.unwrap();
    assert!(!worker_tile.is_empty() && admin_tile.len() > worker_tile.len(), "worker tile must contain fewer rows/fields");
    assert!(!worker_tile.windows(6).any(|w| w == b"secret"), "hidden field must not be in tile");

    // full replacement is refused under policies
    let (s, _) = worker.put(&format!("/api/assets/{ds_id}/features"), json!({ "type": "FeatureCollection", "features": [] })).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // ---- offline sync: pull, push create/update, conflict, out-of-scope denial
    let (s, pull) = worker.get(&format!("/api/assets/{ds_id}/sync?since=0")).await;
    assert_eq!(s, StatusCode::OK, "{pull}");
    assert_eq!(pull["can_write"], true);
    let cursor = pull["cursor"].as_i64().unwrap();
    let a = pull["changes"].as_array().unwrap().iter().find(|c| !c["deleted"].as_bool().unwrap()).unwrap().clone();
    let a_id = a["id"].as_str().unwrap().to_string();
    let a_ver = a["version"].as_i64().unwrap();
    let new_id = uuid::Uuid::new_v4().to_string();
    let (s, r) = worker.post(&format!("/api/assets/{ds_id}/sync"), json!({ "ops": [
        { "op": "upsert", "id": new_id, "geometry": { "type": "Point", "coordinates": [107.2, -6.31] }, "properties": { "name": "C", "district": "Cikarang", "pop": 1, "secret": "should-be-dropped" } },
        { "op": "upsert", "id": a_id, "base_version": a_ver, "properties": { "pop": 11 } },
        { "op": "upsert", "id": a_id, "base_version": a_ver, "properties": { "pop": 12 } },
        { "op": "upsert", "id": uuid::Uuid::new_v4().to_string(), "geometry": { "type": "Point", "coordinates": [106.8, -6.2] }, "properties": { "name": "D", "district": "Jakarta" } }
    ]})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let st: Vec<&str> = r["results"].as_array().unwrap().iter().map(|x| x["status"].as_str().unwrap()).collect();
    assert_eq!(st, vec!["ok", "ok", "conflict", "denied"], "{r}");
    assert_eq!(r["results"][2]["server"]["properties"]["pop"], 11);

    let (_, pull2) = worker.get(&format!("/api/assets/{ds_id}/sync?since={cursor}")).await;
    assert_eq!(pull2["changes"].as_array().unwrap().len(), 2, "{pull2}");
    // admin sees the hidden field preserved on A and dropped on C
    let (_, all) = admin.get(&format!("/api/assets/{ds_id}/features")).await;
    let by_name = |n: &str| all["features"].as_array().unwrap().iter().find(|f| f["properties"]["name"] == n).cloned().unwrap();
    assert_eq!(by_name("A")["properties"]["secret"], "x");
    assert_eq!(by_name("A")["properties"]["pop"], 11);
    assert!(by_name("C")["properties"].get("secret").is_none());

    // ---- viewer: org-level read-only
    let (s, _) = admin.patch(&format!("/api/assets/{ds_id}"), json!({ "access": "org" })).await;
    assert_eq!(s, StatusCode::OK);
    let mut viewer = Api::new(&base);
    viewer.login(&viewer_name, "viewer-password-1").await;
    let (_, f) = viewer.get(&format!("/api/assets/{ds_id}/features")).await;
    assert_eq!(f["features"].as_array().unwrap().len(), 0, "policies exist and none match the viewer → deny by default");
    let (s, _) = viewer.post("/api/assets", json!({ "title": "nope", "type": "map" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "viewer cannot create content");
    let (s, _) = worker.patch(&format!("/api/assets/{ds_id}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "editor cannot change visibility");

    // ---- anonymous access to a public map
    let (s, map) = admin.post("/api/assets", json!({ "title": format!("Public map {run}"), "type": "map", "access": "public", "config": { "center": [107, -6], "zoom": 8 } })).await;
    assert_eq!(s, StatusCode::OK);
    let anon = Api::new(&base);
    let (s, _) = anon.get(&format!("/api/assets/{}", uid(&map))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = anon.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // ---- API keys: expired keys do not count toward the 20-key limit.
    // The API cannot issue an already-expired key, so with direct database
    // access (GEOHUB_E2E_DB_URL) insert 20 expired ones for the admin.
    let db = match std::env::var("GEOHUB_E2E_DB_URL") {
        Ok(url) => Some(sqlx::PgPool::connect(&url).await.expect("connect GEOHUB_E2E_DB_URL")),
        Err(_) => {
            eprintln!("GEOHUB_E2E_DB_URL not set; skipping expired API key check");
            None
        }
    };
    let expired_name = format!("e2e-expired-{run}");
    if let Some(db) = &db {
        sqlx::query(
            "INSERT INTO api_keys (user_id, name, prefix, key_hash, read_only, expires_at)
             SELECT $1, $2, 'ghk_expire', sha256(gen_random_uuid()::text::bytea), TRUE, now() - interval '1 day'
               FROM generate_series(1, 20)",
        )
        .bind(uuid::Uuid::parse_str(me["user"]["id"].as_str().unwrap()).unwrap())
        .bind(&expired_name)
        .execute(db)
        .await
        .unwrap();
    }

    // ---- API keys: read-only key can read, cannot write
    let (s, key) = admin.post("/api/me/api-keys", json!({ "name": "e2e", "read_only": true, "expires_in_days": 1 })).await;
    if let Some(db) = &db {
        sqlx::query("DELETE FROM api_keys WHERE name = $1").bind(&expired_name).execute(db).await.unwrap();
    }
    assert_eq!(s, StatusCode::OK, "{key}");
    let mut k = Api::new(&base);
    k.token = key["key"].as_str().map(String::from);
    let (s, _) = k.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = k.post("/api/assets", json!({ "title": "x", "type": "map" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = k.get("/api/me/api-keys").await;
    assert_eq!(s, StatusCode::FORBIDDEN, "keys cannot manage keys");

    // ---- folders: personal, one level; moving is not an edit
    let map_id = uid(&map);
    let (s, folder) = admin.post("/api/folders", json!({ "title": format!("Projects {run}") })).await;
    assert_eq!(s, StatusCode::OK, "{folder}");
    let folder_id = uid(&folder);
    let (s, _) = admin.post("/api/folders", json!({ "title": format!("PROJECTS {run}") })).await;
    assert_eq!(s, StatusCode::CONFLICT, "folder titles are unique per owner (case-insensitive)");
    let (s, _) = admin.post("/api/folders", json!({ "title": "   " })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (_, before) = admin.get(&format!("/api/assets/{ds_id}")).await;
    let (s, mv) = admin.post("/api/assets/move", json!({ "ids": [ds_id, map_id], "folder": folder_id })).await;
    assert_eq!(s, StatusCode::OK, "{mv}");
    assert_eq!(mv["moved"].as_array().unwrap().len(), 2);
    let (_, after) = admin.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(after["folder_id"], folder_id.as_str());
    assert_eq!(before["modified"], after["modified"], "moving must not change 'modified'");
    let (_, in_folder) = admin.get(&format!("/api/assets?folder={folder_id}")).await;
    let ids: Vec<&str> = in_folder.as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&ds_id.as_str()) && ids.contains(&map_id.as_str()) && ids.len() == 2, "{ids:?}");
    let (_, root) = admin.get("/api/assets?folder=root&limit=200").await;
    assert!(!root.as_array().unwrap().iter().any(|a| a["id"] == ds_id.as_str()), "moved items leave the root folder");
    let (_, folders) = admin.get("/api/folders").await;
    let f = folders["folders"].as_array().unwrap().iter().find(|f| f["id"] == folder_id.as_str()).unwrap();
    assert_eq!(f["item_count"], 2);
    // folders are private: other users neither see them nor can use them
    let (_, wf) = worker.get("/api/folders").await;
    assert!(!wf["folders"].as_array().unwrap().iter().any(|f| f["id"] == folder_id.as_str()));
    let (s, _) = worker.post("/api/assets/move", json!({ "ids": [ds_id], "folder": folder_id })).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "cannot move into someone else's folder");
    let (s, wfolder) = worker.post("/api/folders", json!({ "title": "Mine" })).await;
    assert_eq!(s, StatusCode::OK, "{wfolder}");
    let (s, mv) = worker.post("/api/assets/move", json!({ "ids": [ds_id], "folder": uid(&wfolder) })).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(mv["moved"].as_array().unwrap().len(), 0, "editors cannot move items they don't own");
    assert_eq!(mv["skipped"].as_array().unwrap().len(), 1);
    let (_, wds) = worker.get(&format!("/api/assets/{ds_id}")).await;
    assert!(wds["folder_id"].is_null(), "folder ids are only shown to the owner");
    let (s, _) = k.post("/api/folders", json!({ "title": "key folder" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "read-only keys cannot create folders");
    let (s, _) = anon.get("/api/folders").await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    // create directly into a folder, rename, delete → items return to root
    let (s, app) = admin.post("/api/assets", json!({ "title": format!("Folder app {run}"), "type": "app", "folder": folder_id })).await;
    assert_eq!(s, StatusCode::OK, "{app}");
    assert_eq!(app["folder_id"], folder_id.as_str());
    let (s, r) = admin.patch(&format!("/api/folders/{folder_id}"), json!({ "title": format!("Archive {run}") })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["item_count"], 3);
    let (s, d) = admin.call(reqwest::Method::DELETE, &format!("/api/folders/{folder_id}"), None).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["moved_to_root"], 3);
    let (_, back) = admin.get(&format!("/api/assets/{ds_id}")).await;
    assert!(back["folder_id"].is_null());
    let (s, _) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{}", uid(&app)), None).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = worker.call(reqwest::Method::DELETE, &format!("/api/folders/{}", uid(&wfolder)), None).await;
    assert_eq!(s, StatusCode::OK);

    // ---- object storage: presigned upload, verify, presigned download
    let (s, file) = admin.post("/api/assets", json!({ "title": format!("Report {run}"), "type": "file" })).await;
    assert_eq!(s, StatusCode::OK);
    let file_id = uid(&file);
    let body = b"%PDF-1.4 geohub e2e".to_vec();
    let (s, up) = admin
        .post(
            &format!("/api/assets/{file_id}/upload"),
            json!({ "filename": "report.pdf", "content_type": "application/pdf", "size": body.len() }),
        )
        .await;
    if s == StatusCode::SERVICE_UNAVAILABLE {
        eprintln!("storage not configured; skipping upload checks");
    } else {
        assert_eq!(s, StatusCode::OK, "{up}");
        let put = Client::new()
            .put(up["upload_url"].as_str().unwrap())
            .header("content-type", "application/pdf")
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert!(put.status().is_success(), "presigned PUT: {}", put.status());
        let (s, done) = admin
            .post(
                &format!("/api/assets/{file_id}/upload/complete"),
                json!({ "key": up["key"], "content_type": "application/pdf", "filename": "report.pdf" }),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{done}");
        assert_eq!(done["size_bytes"], body.len());
        // forged key for another asset is rejected
        let (s, _) = admin
            .post(
                &format!("/api/assets/{file_id}/upload/complete"),
                json!({ "key": "org/x/assets/y/z.pdf", "content_type": "application/pdf" }),
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let nr = Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        let res =
            nr.get(format!("{}/api/assets/{file_id}/download", base)).bearer_auth(admin.token.as_ref().unwrap()).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::FOUND);
        let loc = res.headers()["location"].to_str().unwrap().to_string();
        let got = Client::new().get(loc).send().await.unwrap().bytes().await.unwrap();
        assert_eq!(got.as_ref(), body.as_slice());
        let (_, org) = admin.get("/api/organization").await;
        assert!(org["storage_used_bytes"].as_i64().unwrap() >= body.len() as i64);
    }

    // ---- OGC proxy SSRF guard
    let (s, _) = admin.get("/api/ogc/proxy?url=http://169.254.169.254/latest/meta-data/").await;
    assert_eq!(s, StatusCode::FORBIDDEN, "cloud metadata is refused in every mode");
    // Loopback is closed in production and open in development (nothing listens on this port, so a
    // development request is let through and fails upstream).
    let (_, mode) = admin.get("/api/organization/sso").await;
    let (s, _) = admin.get("/api/ogc/proxy?url=http://127.0.0.1:5432/").await;
    if mode["environment"] == "production" {
        assert_eq!(s, StatusCode::FORBIDDEN);
    } else {
        assert_eq!(s, StatusCode::BAD_GATEWAY, "development reaches loopback");
    }
    let (s, _) = anon.get("/api/ogc/proxy?url=https://example.com/").await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // ---- audit trail
    let (s, log) = admin.get(&format!("/api/organization/audit?target={ds_id}")).await;
    assert_eq!(s, StatusCode::OK);
    let actions: Vec<&str> = log.as_array().unwrap().iter().map(|e| e["action"].as_str().unwrap()).collect();
    for a in ["asset.created", "asset.shared", "asset.policy_created", "features.synced"] {
        assert!(actions.contains(&a), "missing audit {a}: {actions:?}");
    }
    let (s, _) = worker.get("/api/organization/audit").await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // ---- logout revokes the session immediately
    let (s, _) = worker.post("/api/auth/logout", json!({})).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = worker.post("/api/auth/refresh", json!({})).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // ---- schema management: register, rename (data + policies), domains, guarded drops/retypes
    let (s, sc) = admin.get(&format!("/api/assets/{ds_id}/schema")).await;
    assert_eq!(s, StatusCode::OK, "{sc}");
    let unreg: Vec<&str> = sc["unregistered"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    for k in ["name", "district", "pop", "secret"] {
        assert!(unreg.contains(&k), "unregistered {k}: {unreg:?}");
    }
    assert!(sc["stats"]["pop"]["types"]["number"].as_i64().unwrap() >= 1);
    let (s, _) = viewer.get(&format!("/api/assets/{ds_id}/schema")).await;
    assert!(s == StatusCode::FORBIDDEN || s == StatusCode::NOT_FOUND, "schema needs manage: {s}");
    let fields = |pop_name: &str, extra: Value| {
        let mut v = vec![
            json!({ "name": "name", "alias": "Name", "dataType": "text", "nullable": true }),
            json!({ "name": "district", "alias": "District", "dataType": "text" }),
            json!({ "name": pop_name, "alias": "Population", "dataType": "integer", "domain": { "type": "range", "min": 0, "max": 1000000 } }),
            json!({ "name": "secret", "dataType": "text" }),
        ];
        if let Value::Array(a) = extra {
            v.extend(a);
        }
        Value::Array(v)
    };
    let status = json!([{ "name": "status", "alias": "Status", "dataType": "text", "defaultValue": "ok",
        "domain": { "type": "coded", "values": [{ "code": "ok", "label": "Baik" }, { "code": "rusak", "label": "Rusak" }] } }]);
    let (s, sc) = admin
        .put(
            &format!("/api/assets/{ds_id}/schema"),
            json!({ "fields": fields("population", status.clone()), "renames": [{ "from": "pop", "to": "population" }] }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{sc}");
    assert!(sc["unregistered"].as_array().unwrap().is_empty(), "{sc}");
    let (_, f) = admin.get(&format!("/api/assets/{ds_id}/features")).await;
    for feat in f["features"].as_array().unwrap() {
        assert!(feat["properties"].get("pop").is_none() && feat["properties"].get("population").is_some(), "renamed in data: {feat}");
    }
    let (_, pols) = admin.get(&format!("/api/assets/{ds_id}/policies")).await;
    let pfields: Vec<&str> = pols[0]["rule"]["fields"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert!(pfields.contains(&"population") && !pfields.contains(&"pop"), "policy fields follow the rename: {pfields:?}");
    let (_, det) = admin.get(&format!("/api/assets/{ds_id}")).await;
    assert_eq!(det["config"]["schema"][4]["domain"]["values"][1]["code"], "rusak");
    // guarded changes
    let (s, e) = admin
        .put(&format!("/api/assets/{ds_id}/schema"), json!({ "fields": [fields("population", status.clone())[0], fields("population", status.clone())[2], fields("population", status.clone())[3], status[0]], "drops": ["district"] }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "drop used by a row filter: {e}");
    let mut bad = fields("population", status.clone());
    bad[0]["dataType"] = json!("integer");
    let (s, e) = admin.put(&format!("/api/assets/{ds_id}/schema"), json!({ "fields": bad })).await;
    assert_eq!(s, StatusCode::CONFLICT, "text → integer with non-numeric values: {e}");
    let mut req = fields("population", status.clone());
    req[4]["nullable"] = json!(false);
    let (s, e) = admin.put(&format!("/api/assets/{ds_id}/schema"), json!({ "fields": req })).await;
    assert_eq!(s, StatusCode::CONFLICT, "required while features lack a value: {e}");
    let (s, _) = admin
        .put(
            &format!("/api/assets/{ds_id}/schema"),
            json!({ "fields": fields("population", json!([{ "name": "2bad", "dataType": "text" }])) }),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "invalid new field name");
    // drop a field that only a field list uses
    let kept = json!([
        fields("population", status.clone())[0],
        fields("population", status.clone())[1],
        fields("population", status.clone())[2],
        status[0]
    ]);
    let (s, e) = admin.put(&format!("/api/assets/{ds_id}/schema"), json!({ "fields": kept, "drops": ["secret"] })).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (_, f) = admin.get(&format!("/api/assets/{ds_id}/features")).await;
    assert!(f["features"].as_array().unwrap().iter().all(|x| x["properties"].get("secret").is_none()));
    let (_, log) = admin.get(&format!("/api/organization/audit?target={ds_id}")).await;
    assert!(log.as_array().unwrap().iter().any(|e| e["action"] == "dataset.schema_changed"));

    // ---- cleanup
    let (s, _) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{ds_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    eprintln!("e2e OK");
}

// ======================================================================== feature history

struct HistoryCtx {
    admin: Api,
    admin_user: String,
    worker: Api,
    worker_name: String,
    team_id: String,
    viewer: Api,
    viewer_id: String,
    run: String,
}

async fn history_ctx() -> Option<HistoryCtx> {
    let base = std::env::var("GEOHUB_E2E_URL").ok()?;
    let admin_user = std::env::var("GEOHUB_E2E_ADMIN").unwrap_or_else(|_| "admin".into());
    let admin_pw = std::env::var("GEOHUB_E2E_PASSWORD").expect("GEOHUB_E2E_PASSWORD");
    let run = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut admin = Api::new(&base);
    login_retry(&mut admin, &admin_user, &admin_pw).await;
    let worker_name = format!("hworker{run}");
    let viewer_name = format!("hviewer{run}");
    let (s, w) = admin.post("/api/organization/members", json!({ "username": worker_name, "email": format!("{worker_name}@test.local"), "display_name": "History Worker", "password": "worker-password-1", "role": "member" })).await;
    assert_eq!(s, StatusCode::OK, "{w}");
    let (s, v) = admin.post("/api/organization/members", json!({ "username": viewer_name, "email": format!("{viewer_name}@test.local"), "display_name": "History Viewer", "password": "viewer-password-1", "role": "viewer" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, team) = admin.post("/api/teams", json!({ "name": format!("History Team {run}"), "access": "org", "open": false })).await;
    assert_eq!(s, StatusCode::OK, "{team}");
    let team_id = uid(&team);
    let (s, _) = admin.put(&format!("/api/teams/{team_id}/members"), json!({ "user_id": uid(&w) })).await;
    assert_eq!(s, StatusCode::OK);
    let mut worker = Api::new(&base);
    login_retry(&mut worker, &worker_name, "worker-password-1").await;
    let mut viewer = Api::new(&base);
    login_retry(&mut viewer, &viewer_name, "viewer-password-1").await;
    let viewer_id = uid(&v);
    Some(HistoryCtx { admin, admin_user, worker, worker_name, team_id, viewer, viewer_id, run })
}

fn point(name: &str, district: &str, pop: Value) -> Value {
    json!({ "type": "Feature", "geometry": { "type": "Point", "coordinates": [107.15, -6.30] }, "properties": { "name": name, "district": district, "pop": pop } })
}

async fn new_dataset(api: &Api, title: &str, features: Vec<Value>) -> String {
    let (s, ds) = api.post("/api/assets", json!({ "title": title, "type": "dataset", "access": "org", "config": { "kind": "vector", "data": { "type": "FeatureCollection", "features": features } } })).await;
    assert_eq!(s, StatusCode::OK, "{ds}");
    uid(&ds)
}

async fn feature_id(api: &Api, ds: &str, name: &str) -> (String, i64) {
    let (_, f) = api.get(&format!("/api/assets/{ds}/features")).await;
    let feat = f["features"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["properties"]["name"] == name)
        .unwrap_or_else(|| panic!("{name} missing: {f}"))
        .clone();
    (feat["id"].as_str().unwrap().to_string(), feat["version"].as_i64().unwrap())
}

async fn push(api: &Api, ds: &str, ops: Value) -> Value {
    let (s, r) = api.post(&format!("/api/assets/{ds}/sync"), json!({ "ops": ops })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    r
}

async fn history(api: &Api, ds: &str, fid: &str) -> (StatusCode, Value) {
    api.get(&format!("/api/assets/{ds}/features/{fid}/history")).await
}

fn ops_of(h: &Value) -> Vec<String> {
    h["versions"].as_array().unwrap().iter().map(|x| x["op"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn feature_history() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let HistoryCtx { admin, admin_user, worker, worker_name, team_id, viewer, run, .. } = &c;
    let _ = worker_name;

    // ---- history_records_versions
    let ds = new_dataset(admin, &format!("History {run}"), vec![point("A", "Cikarang", json!(1))]).await;
    let other_ds = new_dataset(admin, &format!("History other {run}"), vec![]).await;
    let (fid, v1) = feature_id(admin, &ds, "A").await;
    let r = push(admin, &ds, json!([{ "op": "upsert", "id": fid, "base_version": v1, "properties": { "pop": 2 } }])).await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let r = push(admin, &ds, json!([{ "op": "delete", "id": fid, "base_version": v1 + 1 }])).await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let (s, h) = history(admin, &ds, &fid).await;
    assert_eq!(s, StatusCode::OK, "{h}");
    assert_eq!(ops_of(&h), ["delete", "update", "create"]);
    let v = h["versions"].as_array().unwrap();
    assert_eq!(v[0]["properties"]["pop"], 2, "delete snapshot keeps last content");
    assert_eq!(v[1]["properties"]["pop"], 2);
    assert_eq!(v[2]["properties"]["pop"], 1);
    assert_eq!(v[0]["actor"]["username"], admin_user.as_str());
    assert!(h["history_start"].is_string(), "{h}");
    let (s, _) = history(admin, &other_ds, &fid).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "feature of another dataset");

    // ---- history_hides_versions_outside_scope
    let (s, v) = admin
        .put(&format!("/api/assets/{ds}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, pol) = admin
        .post(
            &format!("/api/assets/{ds}/policies"),
            json!({ "name": "Cikarang only", "rule": {
            "principal": { "kind": "team", "id": team_id },
            "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
            "fields": ["name", "district"], "editable": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    let new_b = uuid::Uuid::new_v4().to_string();
    push(admin, &ds, json!([{ "op": "upsert", "id": new_b, "geometry": { "type": "Point", "coordinates": [107.1, -6.3] }, "properties": { "name": "B", "district": "Bekasi", "pop": 5 } }])).await;
    push(admin, &ds, json!([{ "op": "upsert", "id": new_b, "properties": { "district": "Cikarang", "pop": 6 } }])).await;
    let (s, h) = history(worker, &ds, &new_b).await;
    assert_eq!(s, StatusCode::OK, "{h}");
    let v = h["versions"].as_array().unwrap();
    assert_eq!(v.len(), 1, "pre-move Bekasi version hidden: {h}");
    assert_eq!(v[0]["properties"]["district"], "Cikarang");
    assert!(v[0]["properties"].get("pop").is_none(), "hidden column masked");
    push(admin, &ds, json!([{ "op": "upsert", "id": new_b, "properties": { "district": "Bekasi" } }])).await;
    let (_, h) = history(worker, &ds, &new_b).await;
    assert_eq!(h["versions"].as_array().map(Vec::len), Some(1), "only the Cikarang version stays visible: {h}");
    let (s, _) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{ds}/policies/{}", uid(&pol)), None).await;
    assert_eq!(s, StatusCode::OK);
    let (s, pol2) = admin
        .post(
            &format!("/api/assets/{ds}/policies"),
            json!({ "name": "Nowhere", "rule": {
            "principal": { "kind": "team", "id": team_id },
            "row_filter": { "op": "eq", "field": "district", "value": "Nowhere" },
            "fields": ["name", "district"], "editable": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol2}");
    let (s, _) = history(worker, &ds, &new_b).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "no visible version after policy change");

    // ---- replace_and_schema_keep_history_consistent
    let ds2 =
        new_dataset(admin, &format!("History replace {run}"), vec![point("C", "Cikarang", json!("7")), point("D", "Bekasi", json!(3))])
            .await;
    let (c_id, c_ver) = feature_id(admin, &ds2, "C").await;
    let (d_id, _) = feature_id(admin, &ds2, "D").await;
    let hlen = |h: &Value| h["versions"].as_array().map(Vec::len).unwrap_or(0);
    let (_, hc0) = history(admin, &ds2, &c_id).await;
    let (_, hd0) = history(admin, &ds2, &d_id).await;
    let (_, fc) = admin.get(&format!("/api/assets/{ds2}/features")).await;
    let (s, r) = admin.put(&format!("/api/assets/{ds2}/features"), fc.clone()).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, hc1) = history(admin, &ds2, &c_id).await;
    let (_, hd1) = history(admin, &ds2, &d_id).await;
    assert_eq!((hlen(&hc1), hlen(&hd1)), (hlen(&hc0), hlen(&hd0)), "unchanged save adds no history");
    assert_eq!(feature_id(admin, &ds2, "C").await.1, c_ver, "unchanged save keeps version");
    let mut only_c = fc.clone();
    only_c["features"].as_array_mut().unwrap().retain(|f| f["properties"]["name"] == "C");
    let (s, r) = admin.put(&format!("/api/assets/{ds2}/features"), only_c).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, hd2) = history(admin, &ds2, &d_id).await;
    assert_eq!(ops_of(&hd2)[0], "delete", "{hd2}");
    assert_eq!(hlen(&hd2), hlen(&hd0) + 1);
    let (_, hc2) = history(admin, &ds2, &c_id).await;
    assert_eq!(hlen(&hc2), hlen(&hc0), "C untouched by removing D");
    // rename pop → population, drop district: history keys follow, no new versions
    let (s, sc) = admin
        .put(
            &format!("/api/assets/{ds2}/schema"),
            json!({
            "fields": [{ "name": "name", "dataType": "text" }, { "name": "population", "dataType": "text" }],
            "renames": [{ "from": "pop", "to": "population" }], "drops": ["district"] }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{sc}");
    let (_, hc3) = history(admin, &ds2, &c_id).await;
    assert_eq!(hlen(&hc3), hlen(&hc0), "rename/drop adds no versions: {hc3}");
    for v in hc3["versions"].as_array().unwrap() {
        let p = &v["properties"];
        assert!(p.get("population").is_some() && p.get("pop").is_none() && p.get("district").is_none(), "history follows schema: {v}");
    }
    // retype population text → decimal: one new version per changed feature, by the schema editor
    let (s, sc) = admin
        .put(
            &format!("/api/assets/{ds2}/schema"),
            json!({
            "fields": [{ "name": "name", "dataType": "text" }, { "name": "population", "dataType": "decimal" }] }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{sc}");
    let (_, hc4) = history(admin, &ds2, &c_id).await;
    assert_eq!(hlen(&hc4), hlen(&hc0) + 1, "retype records a version: {hc4}");
    assert_eq!(hc4["versions"][0]["op"], "update");
    assert_eq!(hc4["versions"][0]["actor"]["username"], admin_user.as_str());
    assert_eq!(hc4["versions"][0]["properties"]["population"], 7);

    // ---- as_of_reads_past_state
    let stamp = || chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let pause = || tokio::time::sleep(std::time::Duration::from_millis(1100));
    let ds3 =
        new_dataset(admin, &format!("History as-of {run}"), vec![point("E", "Cikarang", json!(1)), point("F", "Bekasi", json!(9))]).await;
    let (e_id, e_ver) = feature_id(admin, &ds3, "E").await;
    pause().await;
    let t1 = stamp();
    pause().await;
    push(admin, &ds3, json!([{ "op": "upsert", "id": e_id, "base_version": e_ver, "properties": { "pop": 2 } }])).await;
    pause().await;
    let t2 = stamp();
    pause().await;
    push(admin, &ds3, json!([{ "op": "delete", "id": e_id }])).await;
    async fn as_of_get(api: &Api, ds: &str, t: String) -> (StatusCode, Value) {
        api.get(&format!("/api/assets/{ds}/features?as_of={t}")).await
    }
    let find = |fc: &Value, name: &str| fc["features"].as_array().unwrap().iter().find(|f| f["properties"]["name"] == name).cloned();
    let (s, f1) = as_of_get(admin, &ds3, t1.clone()).await;
    assert_eq!(s, StatusCode::OK, "{f1}");
    assert_eq!(find(&f1, "E").expect("E at t1")["properties"]["pop"], 1);
    assert!(f1["history_start"].is_string(), "{f1}");
    let (_, f2) = as_of_get(admin, &ds3, t2.clone()).await;
    assert_eq!(find(&f2, "E").expect("E at t2")["properties"]["pop"], 2);
    let (_, fnow) = as_of_get(admin, &ds3, stamp()).await;
    assert!(find(&fnow, "E").is_none(), "deleted at now");
    let (_, future) = as_of_get(admin, &ds3, "2999-01-01T00:00:00Z".into()).await;
    let (_, live) = admin.get(&format!("/api/assets/{ds3}/features")).await;
    assert_eq!(future["features"].as_array().unwrap().len(), live["features"].as_array().unwrap().len(), "future = now");
    let (s, _) = as_of_get(admin, &ds3, "not-a-date".into()).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = admin
        .put(&format!("/api/assets/{ds3}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = admin
        .post(
            &format!("/api/assets/{ds3}/policies"),
            json!({ "name": "Cikarang only", "rule": {
            "principal": { "kind": "team", "id": team_id },
            "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
            "fields": ["name", "district"], "editable": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, w1) = as_of_get(worker, &ds3, t1.clone()).await;
    let we = find(&w1, "E").expect("worker sees E at t1");
    assert!(we["properties"].get("pop").is_none(), "hidden column masked in as_of");
    assert!(find(&w1, "F").is_none(), "row outside scope hidden in as_of");

    // ---- restore_creates_new_version (A in `ds`: pop 1 → 2 → deleted)
    let restore = |v: i64| json!({ "version": v });
    let (_, h) = history(admin, &ds, &fid).await;
    let first = h["versions"].as_array().unwrap().last().unwrap()["version"].as_i64().unwrap();
    let del = h["versions"][0]["version"].as_i64().unwrap();
    let (s, r) = admin.post(&format!("/api/assets/{ds}/features/{fid}/restore"), restore(first)).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "ok", "{r}");
    let (_, h) = history(admin, &ds, &fid).await;
    assert_eq!(h["versions"][0]["op"], "update", "{h}");
    assert_eq!(h["versions"][0]["properties"]["pop"], 1);
    let (_, live) = admin.get(&format!("/api/assets/{ds}/features")).await;
    assert!(live["features"].as_array().unwrap().iter().any(|f| f["id"] == fid.as_str() && f["properties"]["pop"] == 1), "revived: {live}");
    let (s, _) = admin.post(&format!("/api/assets/{ds}/features/{fid}/restore"), restore(del)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a delete version cannot be restored");
    let (s, _) = admin.post(&format!("/api/assets/{other_ds}/features/{fid}/restore"), restore(first)).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "feature of another dataset");
    let (s, _) = viewer.post(&format!("/api/assets/{ds}/features/{fid}/restore"), restore(first)).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "view-only cannot restore");

    // ---- sync_conflicts_are_kept
    let ds4 = new_dataset(admin, &format!("History conflicts {run}"), vec![point("G", "Cikarang", json!(1))]).await;
    let (s, v) = admin
        .put(&format!("/api/assets/{ds4}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (g_id, _) = feature_id(admin, &ds4, "G").await;
    let stale = |pop: i64| json!([{ "op": "upsert", "id": g_id, "base_version": 999, "properties": { "pop": pop } }]);
    let r = push(worker, &ds4, stale(41)).await;
    assert_eq!(r["results"][0]["status"], "conflict", "{r}");
    let (s, list) = admin.get(&format!("/api/assets/{ds4}/conflicts")).await;
    assert_eq!(s, StatusCode::OK, "{list}");
    let list = list.as_array().unwrap().clone();
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(list[0]["user"]["username"], worker_name.as_str());
    assert_eq!(list[0]["submitted"]["properties"]["pop"], 41);
    assert_eq!(list[0]["current"]["properties"]["pop"], 1);
    let (s, _) = worker.get(&format!("/api/assets/{ds4}/conflicts")).await;
    assert!(s == StatusCode::FORBIDDEN || s == StatusCode::NOT_FOUND, "conflicts need manage: {s}");
    let cid = uid(&list[0]);
    let (s, r) = admin.post(&format!("/api/assets/{ds4}/conflicts/{cid}/apply"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, live) = admin.get(&format!("/api/assets/{ds4}/features")).await;
    assert_eq!(live["features"][0]["properties"]["pop"], 41);
    let (_, open) = admin.get(&format!("/api/assets/{ds4}/conflicts")).await;
    assert!(open.as_array().unwrap().is_empty(), "{open}");
    let (s, _) = admin.post(&format!("/api/assets/{ds4}/conflicts/{cid}/apply"), json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT, "already resolved");
    push(worker, &ds4, stale(42)).await;
    let (_, open) = admin.get(&format!("/api/assets/{ds4}/conflicts")).await;
    let cid2 = uid(&open[0]);
    let (s, r) = admin.post(&format!("/api/assets/{ds4}/conflicts/{cid2}/dismiss"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, open) = admin.get(&format!("/api/assets/{ds4}/conflicts")).await;
    assert!(open.as_array().unwrap().is_empty());
    let (_, all) = admin.get(&format!("/api/assets/{ds4}/conflicts?status=all")).await;
    let dismissed = all.as_array().unwrap().iter().find(|c| c["id"] == cid2.as_str()).cloned().expect("dismissed listed");
    assert_eq!(dismissed["resolution"], "dismissed");
    // a conflict applied after the feature was deleted revives it with the submitted content
    push(worker, &ds4, stale(43)).await;
    let (_, open) = admin.get(&format!("/api/assets/{ds4}/conflicts")).await;
    let cid3 = uid(&open[0]);
    push(admin, &ds4, json!([{ "op": "delete", "id": g_id }])).await;
    let (s, r) = admin.post(&format!("/api/assets/{ds4}/conflicts/{cid3}/apply"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, live) = admin.get(&format!("/api/assets/{ds4}/features")).await;
    assert_eq!(live["features"][0]["properties"]["pop"], 43, "{live}");

    // ---- review fix: layer save keeps real geometry edits (vertex order, extra vertex)
    let line = json!({ "type": "Feature", "geometry": { "type": "LineString", "coordinates": [[107.0, -6.0], [107.2, -6.0]] }, "properties": { "name": "L" } });
    let ds5 = new_dataset(admin, &format!("History geometry {run}"), vec![line]).await;
    let save_coords = |coords: Value| {
        let ds5 = ds5.clone();
        async move {
            let (_, mut fc) = admin.get(&format!("/api/assets/{ds5}/features")).await;
            fc["features"][0]["geometry"]["coordinates"] = coords;
            let (s, r) = admin.put(&format!("/api/assets/{ds5}/features"), fc).await;
            assert_eq!(s, StatusCode::OK, "{r}");
            let (_, after) = admin.get(&format!("/api/assets/{ds5}/features")).await;
            after["features"][0]["geometry"]["coordinates"].clone()
        }
    };
    let nums = |v: &Value| -> Vec<Vec<f64>> {
        v.as_array().unwrap().iter().map(|p| p.as_array().unwrap().iter().map(|n| n.as_f64().unwrap()).collect()).collect()
    };
    let reversed = json!([[107.2, -6.0], [107.0, -6.0]]);
    assert_eq!(nums(&save_coords(reversed.clone()).await), nums(&reversed), "reversed line is saved");
    let densified = json!([[107.2, -6.0], [107.1, -6.0], [107.0, -6.0]]);
    assert_eq!(nums(&save_coords(densified.clone()).await), nums(&densified), "vertex added on an edge is saved");

    // ---- review fix: out-of-scope writers get `denied`, not a stored conflict (nor a server copy)
    let (f_id, _) = feature_id(admin, &ds3, "F").await; // Bekasi; worker's policy on ds3 is Cikarang only
    let r = push(worker, &ds3, json!([{ "op": "upsert", "id": f_id, "base_version": 999, "properties": { "name": "hijack" } }])).await;
    assert_eq!(r["results"][0]["status"], "denied", "{r}");
    assert!(r["results"][0].get("server").is_none(), "no server copy of an unreadable row: {r}");
    let (_, c3) = admin.get(&format!("/api/assets/{ds3}/conflicts?status=all")).await;
    assert!(c3.as_array().unwrap().is_empty(), "no conflict stored for an out-of-scope row: {c3}");

    for id in [&ds, &other_ds, &ds2, &ds3, &ds4, &ds5] {
        admin.call(reqwest::Method::DELETE, &format!("/api/assets/{id}"), None).await;
    }
    eprintln!("feature_history OK");
}

// ======================================================================== asset relations

async fn new_table(api: &Api, title: &str) -> String {
    let (s, t) = api
        .post(
            "/api/assets",
            json!({ "title": title, "type": "dataset", "access": "org",
                    "config": { "kind": "table", "geometry_type": "none", "schema": [{ "name": "kondisi", "dataType": "text" }] } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{t}");
    uid(&t)
}

async fn schema_field(api: &Api, ds: &str, name: &str) -> Option<Value> {
    let (_, schema) = api.get(&format!("/api/assets/{ds}/schema")).await;
    schema["fields"].as_array().unwrap().iter().find(|f| f["name"] == name).cloned()
}

async fn delete_asset(api: &Api, id: &str) {
    api.call(reqwest::Method::DELETE, &format!("/api/assets/{id}"), None).await;
}

#[tokio::test]
async fn asset_relations() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let HistoryCtx { admin, worker, team_id, viewer, viewer_id, run, .. } = &c;

    // ---- table_datasets
    let t = new_table(admin, &format!("Inspeksi {run}")).await;
    let (s, r) = admin
        .post(
            "/api/assets",
            json!({ "title": format!("Bad {run}"), "type": "dataset", "config": { "kind": "table", "geometry_type": "banana" } }),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");

    // ---- relation_rules
    let h = new_dataset(admin, &format!("Hidran {run}"), vec![point("h1", "Cikarang", json!(1))]).await;
    let (s, rel) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t, "name": "Inspeksi" })).await;
    assert_eq!(s, StatusCode::OK, "{rel}");
    let key = rel["child_key"].as_str().unwrap().to_string();
    assert_eq!(key, format!("hidran_{run}_id"));
    let field = schema_field(admin, &t, &key).await.expect("key field added");
    assert_eq!(field["relation"], rel["id"]);
    assert_eq!(field["dataType"], "text");
    let (_, hr) = admin.get(&format!("/api/assets/{h}/relations")).await;
    assert_eq!(hr.as_array().unwrap().len(), 1, "{hr}");
    assert_eq!(hr[0]["role"], "parent");
    let (_, tr) = admin.get(&format!("/api/assets/{t}/relations")).await;
    assert_eq!(tr[0]["role"], "child", "{tr}");
    assert_eq!(tr[0]["other"]["id"], h.as_str());

    let t2 = new_table(admin, &format!("Temuan {run}")).await;
    let (s, r) = admin.post(&format!("/api/assets/{t}/relations"), json!({ "child_id": t2, "name": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "table parent: {r}");
    let h2 = new_dataset(admin, &format!("Pipa {run}"), vec![]).await;
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": h2, "name": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "spatial child: {r}");
    let (s, map) = admin.post("/api/assets", json!({ "title": format!("Peta {run}"), "type": "map", "config": {} })).await;
    assert_eq!(s, StatusCode::OK, "{map}");
    let map = uid(&map);
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": map, "name": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "map child: {r}");
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": h, "name": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "self: {r}");
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t, "name": "again", "child_key": key })).await;
    assert_eq!(s, StatusCode::CONFLICT, "duplicate key: {r}");
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t2, "name": "x", "child_key": "1bad" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "invalid key name: {r}");
    // A key may not reuse a property rows already carry outside the schema:
    // those values would count as "unchanged" and never be checked.
    let t3 = new_table(admin, &format!("Lama {run}")).await;
    let r = push(admin, &t3, json!([{ "op": "upsert", "id": uuid::Uuid::new_v4().to_string(), "properties": { "legacy_id": "HYD-001" } }]))
        .await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let (s, r) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t3, "name": "x", "child_key": "legacy_id" })).await;
    assert_eq!(s, StatusCode::CONFLICT, "property already used by rows: {r}");
    // manage is required on both sides
    for (asset, perm) in [(&h, "manage"), (&t2, "edit")] {
        let (s, v) = admin
            .put(&format!("/api/assets/{asset}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": perm }))
            .await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let (s, r) = worker.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t2, "name": "x" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "edit on child is not enough: {r}");

    // the key field is locked while the relation exists
    let (_, schema) = admin.get(&format!("/api/assets/{t}/schema")).await;
    let fields: Vec<Value> = schema["fields"].as_array().unwrap().clone();
    let with = |f: &Value, repl: Value| if f["name"] == key.as_str() { repl } else { f.clone() };
    let renamed: Vec<Value> = fields.iter().map(|f| with(f, json!({ "name": "kunci", "dataType": "text" }))).collect();
    let (s, r) =
        admin.put(&format!("/api/assets/{t}/schema"), json!({ "fields": renamed, "renames": [{ "from": key, "to": "kunci" }] })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "rename locked: {r}");
    assert!(r.to_string().contains("relation"), "{r}");
    let kept: Vec<Value> = fields.iter().filter(|f| f["name"] != key.as_str()).cloned().collect();
    let (s, r) = admin.put(&format!("/api/assets/{t}/schema"), json!({ "fields": kept, "drops": [key] })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "drop locked: {r}");
    let (s, r) = admin.put(&format!("/api/assets/{t}/schema"), json!({ "fields": kept })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "leaving the key out is a drop: {r}");
    let retyped: Vec<Value> = fields.iter().map(|f| with(f, json!({ "name": key, "dataType": "integer" }))).collect();
    let (s, r) = admin.put(&format!("/api/assets/{t}/schema"), json!({ "fields": retyped })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "retype locked: {r}");
    // a schema save from a client that does not send the marker keeps it
    let plain: Vec<Value> = fields
        .iter()
        .map(|f| {
            let mut f = f.clone();
            f.as_object_mut().unwrap().remove("relation");
            f
        })
        .collect();
    let (s, r) = admin.put(&format!("/api/assets/{t}/schema"), json!({ "fields": plain })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(schema_field(admin, &t, &key).await.unwrap()["relation"], rel["id"], "marker kept");

    // removing the relation keeps the field as an ordinary one
    let rid = rel["id"].as_str().unwrap();
    let (s, r) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{h}/relations/{rid}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    let f = schema_field(admin, &t, &key).await.expect("field kept");
    assert!(f.get("relation").is_none(), "marker removed: {f}");
    let (_, hr) = admin.get(&format!("/api/assets/{h}/relations")).await;
    assert!(hr.as_array().unwrap().is_empty(), "{hr}");

    // deleting the child asset removes its relation
    let (s, rel2) = admin.post(&format!("/api/assets/{h}/relations"), json!({ "child_id": t2, "name": "Temuan" })).await;
    assert_eq!(s, StatusCode::OK, "{rel2}");
    delete_asset(admin, &t2).await;
    let (_, hr) = admin.get(&format!("/api/assets/{h}/relations")).await;
    assert!(hr.as_array().unwrap().is_empty(), "relation gone with the child: {hr}");

    // ======== Task 2: child key validation
    let hy = new_dataset(admin, &format!("Hydrants {run}"), vec![point("h1", "Cikarang", json!(1)), point("h2", "Bekasi", json!(2))]).await;
    let ti = new_table(admin, &format!("Inspections {run}")).await;
    let (s, rel) =
        admin.post(&format!("/api/assets/{hy}/relations"), json!({ "child_id": ti, "name": "Inspeksi", "child_key": "k" })).await;
    assert_eq!(s, StatusCode::OK, "{rel}");
    let (h1, _) = feature_id(admin, &hy, "h1").await;
    let (h2, _) = feature_id(admin, &hy, "h2").await;
    let up = |id: &str, props: Value| json!([{ "op": "upsert", "id": id, "properties": props }]);
    let status = |r: &Value| r["results"][0]["status"].as_str().unwrap().to_string();
    let message = |r: &Value| r["results"][0]["message"].as_str().unwrap_or_default().to_string();

    // ---- good_key_ok
    let i1 = uuid::Uuid::new_v4().to_string();
    let r = push(admin, &ti, up(&i1, json!({ "k": h1, "kondisi": "baik" }))).await;
    assert_eq!(status(&r), "ok", "{r}");
    let r = push(
        admin,
        &ti,
        json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "geometry": { "type": "Point", "coordinates": [107.0, -6.0] }, "properties": { "k": h1 } }]),
    )
    .await;
    assert_eq!(status(&r), "error", "{r}");
    assert!(message(&r).contains("table"), "{r}");

    // ---- bad_keys_denied
    let other = new_dataset(admin, &format!("Elsewhere {run}"), vec![point("x", "Cikarang", json!(0))]).await;
    let (x_id, _) = feature_id(admin, &other, "x").await;
    let gone = uuid::Uuid::new_v4().to_string();
    push(admin, &hy, json!([{ "op": "upsert", "id": gone, "geometry": { "type": "Point", "coordinates": [107.0, -6.0] }, "properties": { "name": "gone" } }])).await;
    push(admin, &hy, json!([{ "op": "delete", "id": gone }])).await;
    let mut messages = Vec::new();
    for bad in [json!("HYD-001"), json!(123), json!(""), json!(uuid::Uuid::new_v4().to_string()), json!(x_id), json!(gone)] {
        let r = push(admin, &ti, up(&uuid::Uuid::new_v4().to_string(), json!({ "k": bad, "kondisi": "x" }))).await;
        assert_eq!(status(&r), "denied", "key {bad}: {r}");
        messages.push(message(&r));
    }
    assert!(messages[0].contains("k does not point to"), "{messages:?}");
    assert!(messages.iter().all(|m| *m == messages[0]), "same message for every bad key: {messages:?}");

    // ---- scope_on_parent (worker: edit on the table, Cikarang only on the hydrants)
    for (asset, perm) in [(&hy, "view"), (&ti, "edit")] {
        let (s, v) = admin
            .put(&format!("/api/assets/{asset}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": perm }))
            .await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let (s, pol) = admin
        .post(
            &format!("/api/assets/{hy}/policies"),
            json!({ "name": "Cikarang", "rule": { "principal": { "kind": "team", "id": team_id },
                    "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" }, "editable": false } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    let r = push(worker, &ti, up(&uuid::Uuid::new_v4().to_string(), json!({ "k": h2 }))).await;
    assert_eq!(status(&r), "denied", "parent outside the writer's scope: {r}");
    assert_eq!(message(&r), messages[0]);
    let r = push(worker, &ti, up(&uuid::Uuid::new_v4().to_string(), json!({ "k": h1 }))).await;
    assert_eq!(status(&r), "ok", "{r}");

    // ---- parent_first (the Field ordering case)
    let hn = uuid::Uuid::new_v4().to_string();
    let child_op = up(&uuid::Uuid::new_v4().to_string(), json!({ "k": hn, "kondisi": "baru" }));
    let r = push(admin, &ti, child_op.clone()).await;
    assert_eq!(status(&r), "denied", "parent not there yet: {r}");
    push(admin, &hy, json!([{ "op": "upsert", "id": hn, "geometry": { "type": "Point", "coordinates": [107.0, -6.0] }, "properties": { "name": "hn" } }])).await;
    let r = push(admin, &ti, child_op).await;
    assert_eq!(status(&r), "ok", "after the parent: {r}");

    // ---- kept_on_parent_delete
    push(admin, &hy, json!([{ "op": "delete", "id": h1 }])).await;
    let (_, rows) = admin.get(&format!("/api/assets/{ti}/features")).await;
    assert!(rows["features"].as_array().unwrap().iter().any(|f| f["id"] == i1.as_str()), "inspection kept: {rows}");
    let r = push(admin, &ti, up(&i1, json!({ "kondisi": "rusak" }))).await;
    assert_eq!(status(&r), "ok", "edit with the key unchanged: {r}");
    let r = push(admin, &ti, up(&i1, json!({ "k": h1, "kondisi": "rusak lagi" }))).await;
    assert_eq!(status(&r), "ok", "same key sent again is unchanged: {r}");
    push(admin, &ti, json!([{ "op": "delete", "id": i1 }])).await;
    let (s, r) = admin.post(&format!("/api/assets/{ti}/features/{i1}/restore"), json!({ "version": 1 })).await;
    assert_eq!(s, StatusCode::OK, "restore an inspection of a deleted hydrant: {r}");

    // ---- nullable_key
    let (_, schema) = admin.get(&format!("/api/assets/{ti}/schema")).await;
    let set_nullable = |on: bool| -> Vec<Value> {
        schema["fields"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                let mut f = f.clone();
                if f["name"] == "k" {
                    f["nullable"] = json!(on);
                }
                f
            })
            .collect()
    };
    let (s, r) = admin.put(&format!("/api/assets/{ti}/schema"), json!({ "fields": set_nullable(false) })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let r = push(admin, &ti, up(&uuid::Uuid::new_v4().to_string(), json!({ "kondisi": "tanpa hidran" }))).await;
    assert_eq!(status(&r), "denied", "required key missing: {r}");
    let (s, r) = admin.put(&format!("/api/assets/{ti}/schema"), json!({ "fields": set_nullable(true) })).await;
    assert_eq!(s, StatusCode::OK, "{r}");

    // ---- hidden_key (worker's column policy on the table hides k)
    let (s, pol) = admin
        .post(
            &format!("/api/assets/{ti}/policies"),
            json!({ "name": "kondisi only", "rule": { "principal": { "kind": "team", "id": team_id }, "fields": ["kondisi"], "editable": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    let i2 = uuid::Uuid::new_v4().to_string();
    push(admin, &ti, up(&i2, json!({ "k": hn, "kondisi": "awal" }))).await;
    let r = push(worker, &ti, up(&uuid::Uuid::new_v4().to_string(), json!({ "k": hn, "kondisi": "x" }))).await;
    assert_eq!(status(&r), "denied", "hidden key sent: {r}");
    let r = push(worker, &ti, up(&i2, json!({ "kondisi": "diubah" }))).await;
    assert_eq!(status(&r), "ok", "{r}");
    let (_, rows) = admin.get(&format!("/api/assets/{ti}/features")).await;
    let row = rows["features"].as_array().unwrap().iter().find(|f| f["id"] == i2.as_str()).unwrap().clone();
    assert_eq!(row["properties"]["k"], hn.as_str(), "hidden key kept: {row}");

    // ---- layer_save_checks_keys
    let (_, before) = admin.get(&format!("/api/assets/{ti}/features")).await;
    let mut fc = before.clone();
    fc["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "type": "Feature", "geometry": null, "properties": { "k": uuid::Uuid::new_v4().to_string() } }));
    let (s, r) = admin.put(&format!("/api/assets/{ti}/features"), fc).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    assert!(r.to_string().contains("k does not point to"), "{r}");
    let (_, after) = admin.get(&format!("/api/assets/{ti}/features")).await;
    assert_eq!(before["features"], after["features"], "nothing written");
    let mut fc = before.clone();
    fc["features"][0]["geometry"] = json!({ "type": "Point", "coordinates": [107.0, -6.0] });
    let (s, r) = admin.put(&format!("/api/assets/{ti}/features"), fc).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "geometry on a table: {r}");
    let (s, r) = admin.put(&format!("/api/assets/{ti}/features"), before.clone()).await;
    assert_eq!(s, StatusCode::OK, "unchanged save passes: {r}");

    // ======== Task 3: related reads, counts, related_parents
    let rh =
        new_dataset(admin, &format!("RHydrants {run}"), vec![point("r1", "Cikarang", json!(1)), point("r2", "Bekasi", json!(2))]).await;
    let rt = new_table(admin, &format!("RInspections {run}")).await;
    let (s, rrel) =
        admin.post(&format!("/api/assets/{rh}/relations"), json!({ "child_id": rt, "name": "Inspeksi", "child_key": "k" })).await;
    assert_eq!(s, StatusCode::OK, "{rrel}");
    let rrid = rrel["id"].as_str().unwrap().to_string();
    let (r1, _) = feature_id(admin, &rh, "r1").await;
    let (r2, _) = feature_id(admin, &rh, "r2").await;
    for (k, kondisi) in [(&r1, "baik"), (&r1, "rusak"), (&r2, "baik")] {
        let r =
            push(admin, &rt, json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "properties": { "k": k, "kondisi": kondisi } }])).await;
        assert_eq!(r["results"][0]["status"], "ok", "{r}");
    }
    async fn related_get(api: &Api, child: &str, rid: &str, fid: &str) -> (StatusCode, Value) {
        api.get(&format!("/api/assets/{child}/features?related={rid}&parent_fid={fid}")).await
    }
    let counts_path = format!("/api/assets/{rh}/relations/{rrid}/counts");

    // ---- related_reads (admin)
    let (s, fc) = related_get(admin, &rt, &rrid, &r1).await;
    assert_eq!(s, StatusCode::OK, "{fc}");
    assert_eq!(fc["features"].as_array().unwrap().len(), 2, "{fc}");
    let (s, counts) = admin.get(&counts_path).await;
    assert_eq!(s, StatusCode::OK, "{counts}");
    assert_eq!(counts[&r1], 2, "{counts}");
    assert_eq!(counts[&r2], 1, "{counts}");
    let (s, r) = admin.get(&format!("/api/assets/{rt}/features?related={rrid}")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "related without parent_fid: {r}");
    let (s, r) = admin.get(&format!("/api/assets/{rt}/features?related={rrid}&parent_fid={r1}&as_of=2999-01-01T00:00:00Z")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "related with as_of: {r}");
    let (s, r) = admin.get(&format!("/api/assets/{rh}/features?related={rrid}&parent_fid={r1}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "relation of another child: {r}");

    // ---- child row policy applies to related reads and counts (worker sees only "baik")
    for (asset, perm) in [(&rh, "view"), (&rt, "view")] {
        let (s, v) = admin
            .put(&format!("/api/assets/{asset}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": perm }))
            .await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let (s, pol) = admin
        .post(
            &format!("/api/assets/{rt}/policies"),
            json!({ "name": "baik only", "rule": { "principal": { "kind": "team", "id": team_id },
                    "row_filter": { "op": "eq", "field": "kondisi", "value": "baik" }, "editable": false } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    let (s, fc) = related_get(worker, &rt, &rrid, &r1).await;
    assert_eq!(s, StatusCode::OK, "{fc}");
    assert_eq!(fc["features"].as_array().unwrap().len(), 1, "row policy on the child: {fc}");
    let (_, counts) = worker.get(&counts_path).await;
    assert_eq!(counts[&r1], 1, "{counts}");

    // ---- a viewer with the hydrants but no access to the table sees no relation
    let (s, v) = admin
        .put(&format!("/api/assets/{rh}/shares"), json!({ "principal_type": "user", "principal_id": viewer_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, rels) = viewer.get(&format!("/api/assets/{rh}/relations")).await;
    assert!(rels.as_array().unwrap().is_empty(), "{rels}");
    let (s, _) = viewer.get(&counts_path).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // ---- related_parents in the listing
    let (s, a) = admin.get(&format!("/api/assets/{rt}")).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["related_parents"], json!([rh]), "{a}");
    let (_, list) = admin.get(&format!("/api/assets?q={run}&limit=200")).await;
    let item = list.as_array().unwrap().iter().find(|x| x["id"] == rt.as_str()).expect("listed").clone();
    assert_eq!(item["related_parents"], json!([rh]), "{item}");
    let (_, h_item) = admin.get(&format!("/api/assets/{rh}")).await;
    assert_eq!(h_item["related_parents"], json!([]), "{h_item}");
    // a user who can open the table but not the hydrants gets no parent hint
    let (s, v) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{rh}/shares/team/{team_id}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = admin.patch(&format!("/api/assets/{rh}"), json!({ "access": "private" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, a) = worker.get(&format!("/api/assets/{rt}")).await;
    assert_eq!(a["related_parents"], json!([]), "parent hidden: {a}");

    // ======== Task 4: package_cascade
    // The worker (a member) owns PH and PT1; PT2 is the admin's and the worker
    // does not manage it, so package actions skip it. (The admin is a content
    // admin and manages everything, so it cannot be the actor here; no extra
    // login either: the suite is at the 10 logins/minute limit.)
    async fn private(api: &Api, id: String) {
        let (s, v) = api.patch(&format!("/api/assets/{id}"), json!({ "access": "private" })).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let ph = new_dataset(worker, &format!("PHydrants {run}"), vec![point("p1", "Cikarang", json!(1))]).await;
    private(worker, ph.clone()).await;
    let pt1 = new_table(worker, &format!("PT1 {run}")).await;
    private(worker, pt1.clone()).await;
    let pt2 = new_table(admin, &format!("PT2 {run}")).await;
    private(admin, pt2.clone()).await;
    let worker_id = {
        let (_, me) = worker.get("/api/me").await;
        uid(&me)
    };
    // manage on PT2 just long enough to relate it
    let (s, v) = admin
        .put(&format!("/api/assets/{pt2}/shares"), json!({ "principal_type": "user", "principal_id": worker_id, "permission": "manage" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    for (child, key) in [(&pt1, "k1"), (&pt2, "k2")] {
        let (s, r) = worker.post(&format!("/api/assets/{ph}/relations"), json!({ "child_id": child, "name": key, "child_key": key })).await;
        assert_eq!(s, StatusCode::OK, "{r}");
    }
    let (s, v) = admin
        .put(&format!("/api/assets/{pt2}/shares"), json!({ "principal_type": "user", "principal_id": worker_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // share with include_related reaches PT1, skips PT2
    let (s, r) = worker
        .put(
            &format!("/api/assets/{ph}/shares"),
            json!({ "principal_type": "user", "principal_id": viewer_id, "permission": "view", "include_related": true }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["related"]["applied"], json!([pt1]), "{r}");
    assert_eq!(r["related"]["skipped"][0]["id"], pt2.as_str(), "{r}");
    assert_eq!(r["related"]["skipped"][0]["title"], format!("PT2 {run}"), "{r}");
    let (s, _) = viewer.get(&format!("/api/assets/{pt1}")).await;
    assert_eq!(s, StatusCode::OK, "the shared user sees the related table");
    let (s, _) = viewer.get(&format!("/api/assets/{pt2}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "skipped table not shared");
    // removing it with include_related removes the child share too
    let (s, r) =
        worker.call(reqwest::Method::DELETE, &format!("/api/assets/{ph}/shares/user/{viewer_id}?include_related=true"), None).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["related"]["applied"], json!([pt1]), "{r}");
    let (s, _) = viewer.get(&format!("/api/assets/{pt1}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "child share removed");
    // visibility with include_related
    let (s, r) = worker.patch(&format!("/api/assets/{ph}"), json!({ "access": "org", "include_related": true })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["related"]["applied"], json!([pt1]), "{r}");
    let (_, a) = admin.get(&format!("/api/assets/{pt1}")).await;
    assert_eq!(a["access"], "org", "{a}");
    let (_, a) = admin.get(&format!("/api/assets/{pt2}")).await;
    assert_eq!(a["access"], "private", "skipped child unchanged: {a}");
    // delete with include_related removes PT1, keeps PT2 (its relation goes with the parent)
    let (s, r) = worker.call(reqwest::Method::DELETE, &format!("/api/assets/{ph}?include_related=true"), None).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, _) = admin.get(&format!("/api/assets/{pt1}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "related table deleted");
    let (s, _) = admin.get(&format!("/api/assets/{pt2}")).await;
    assert_eq!(s, StatusCode::OK, "table without manage kept");
    let (_, rels) = admin.get(&format!("/api/assets/{pt2}/relations")).await;
    assert!(rels.as_array().unwrap().is_empty(), "{rels}");
    // delete without the flag keeps the tables
    let ph2 = new_dataset(admin, &format!("PHydrants2 {run}"), vec![]).await;
    let pt3 = new_table(admin, &format!("PT3 {run}")).await;
    let (s, r) = admin.post(&format!("/api/assets/{ph2}/relations"), json!({ "child_id": pt3, "name": "k3" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    delete_asset(admin, &ph2).await;
    let (s, _) = admin.get(&format!("/api/assets/{pt3}")).await;
    assert_eq!(s, StatusCode::OK, "table kept without include_related");
    delete_asset(admin, &pt3).await;
    delete_asset(admin, &pt2).await;

    // ======== Final review fixes
    // review #1: include_related on an unchanged access value still needs the visibility privilege
    let fp = new_dataset(admin, &format!("FixParent {run}"), vec![point("f1", "Cikarang", json!(1))]).await;
    let (s, v) = admin.patch(&format!("/api/assets/{fp}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let ft = new_table(worker, &format!("FixTable {run}")).await;
    private(worker, ft.clone()).await;
    let (s, r) = admin.post(&format!("/api/assets/{fp}/relations"), json!({ "child_id": ft, "name": "Fix", "child_key": "k" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, v) = admin
        .put(&format!("/api/assets/{fp}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, r) = worker.patch(&format!("/api/assets/{fp}"), json!({ "access": "public", "include_related": true })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "member without share:public cannot publish related tables: {r}");
    let (_, a) = worker.get(&format!("/api/assets/{ft}")).await;
    assert_eq!(a["access"], "private", "table stays private: {a}");

    // review #2: a UUID key not in canonical form is refused (it would never link)
    let (f1, _) = feature_id(admin, &fp, "f1").await;
    let r = push(admin, &ft, json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "properties": { "k": f1.to_uppercase() } }])).await;
    assert_eq!(r["results"][0]["status"], "denied", "uppercase key: {r}");
    let r = push(admin, &ft, json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "properties": { "k": f1 } }])).await;
    assert_eq!(r["results"][0]["status"], "ok", "canonical key: {r}");

    // review #3: another dataset's history never counts as "unchanged"
    let elsewhere = new_dataset(admin, &format!("Elsewhere2 {run}"), vec![]).await;
    let foreign = uuid::Uuid::new_v4().to_string();
    let bogus = uuid::Uuid::new_v4().to_string();
    let r = push(
        admin,
        &elsewhere,
        json!([{ "op": "upsert", "id": foreign, "geometry": { "type": "Point", "coordinates": [107.0, -6.0] }, "properties": { "k": bogus } }]),
    )
    .await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let (_, before) = admin.get(&format!("/api/assets/{ft}/features")).await;
    let mut fc = before.clone();
    fc["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "type": "Feature", "id": foreign, "geometry": null, "properties": { "k": bogus } }));
    let n_rows = fc["features"].as_array().unwrap().len();
    let (s, r) = admin.put(&format!("/api/assets/{ft}/features"), fc).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "foreign history must not skip the check: {r}");
    // review #4: the layer-save error names the failing row
    assert!(r.to_string().contains(&format!("row {n_rows}")), "names the row: {r}");

    // review #5: the denial does not reveal the title of a parent the writer cannot see
    let hidden = new_dataset(admin, &format!("SecretParent {run}"), vec![]).await;
    private(admin, hidden.clone()).await;
    let ht = new_table(admin, &format!("HiddenChild {run}")).await;
    let (s, r) = admin.post(&format!("/api/assets/{hidden}/relations"), json!({ "child_id": ht, "name": "H", "child_key": "k" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, v) = admin
        .put(&format!("/api/assets/{ht}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let r =
        push(worker, &ht, json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "properties": { "k": uuid::Uuid::new_v4().to_string() } }]))
            .await;
    assert_eq!(r["results"][0]["status"], "denied", "{r}");
    assert!(!r.to_string().contains("SecretParent"), "parent title not leaked: {r}");

    for id in [&fp, &ft, &elsewhere, &hidden, &ht] {
        delete_asset(admin, id).await;
    }

    // @@NEXT_BLOCKS@@

    for id in [&t, &h, &h2, &map, &hy, &ti, &other, &rh, &rt] {
        delete_asset(admin, id).await;
    }
    eprintln!("asset_relations OK");

    // Runs here so it reuses this test's logins (the login limiter allows 10/min).
    data_sources(&c).await;
}

/// Waits (≤ 30 s) until the newest import run of `ds` has finished; returns it.
async fn wait_run(api: &Api, ds: &str) -> Value {
    for _ in 0..150 {
        let (s, r) = api.get(&format!("/api/assets/{ds}/import-runs?limit=1")).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        if let Some(run) = r["runs"].get(0) {
            if run["status"] == "ok" || run["status"] == "error" {
                return run.clone();
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    panic!("import run of {ds} did not finish");
}

fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

async fn data_sources(c: &HistoryCtx) {
    let HistoryCtx { admin, worker, viewer, viewer_id, team_id, run, .. } = c;

    // ---- datasource_item
    let (s, kinds) = admin.get("/api/datasources/kinds").await;
    assert_eq!(s, StatusCode::OK, "{kinds}");
    for k in ["postgres", "mysql", "mssql", "rest", "arcgis"] {
        assert!(kinds.as_array().unwrap().iter().any(|x| x["kind"] == k), "{k} missing: {kinds}");
    }
    let rest_cfg = json!({ "kind": "rest", "settings": { "base_url": "https://example.org/api", "auth_type": "bearer" } });
    let (s, ds) = admin
        .post(
            "/api/assets",
            json!({ "title": format!("Src {run}"), "type": "datasource", "access": "private", "config": rest_cfg, "secrets": { "token": "tok-SECRET-1" } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{ds}");
    assert!(!ds.to_string().contains("tok-SECRET-1"), "secret leaked: {ds}");
    assert_eq!(ds["secrets_set"], json!(["token"]));
    let src = uid(&ds);

    let (s, r) = admin
        .post(
            "/api/assets",
            json!({ "title": "x", "type": "datasource", "config": { "kind": "rest", "settings": { "base_url": "https://example.org", "token": "inline" } } }),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "secret inside config: {r}");
    let (s, r) = admin.post("/api/assets", json!({ "title": "x", "type": "datasource", "access": "public", "config": rest_cfg })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "public data source: {r}");
    let (s, r) =
        admin.post("/api/assets", json!({ "title": "x", "type": "datasource", "config": { "kind": "banana", "settings": {} } })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "unknown kind: {r}");
    let (s, r) = worker.post("/api/assets", json!({ "title": "x", "type": "datasource", "config": rest_cfg })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "member lacks content:publish: {r}");

    // A viewer with a view share sees the kind and host only.
    let (s, v) = admin
        .put(&format!("/api/assets/{src}/shares"), json!({ "principal_type": "user", "principal_id": viewer_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, seen) = viewer.get(&format!("/api/assets/{src}")).await;
    assert_eq!(s, StatusCode::OK, "{seen}");
    assert_eq!(seen["config"], json!({ "kind": "rest", "host": "example.org" }), "{seen}");
    assert!(seen.get("secrets_set").is_none_or(Value::is_null), "{seen}");
    let (_, list) = viewer.get(&format!("/api/assets?q={run}&type=datasource")).await;
    assert!(!list.to_string().contains("base_url"), "settings in listing: {list}");
    // `facet` is the type as shown: a REST source is a service there, and still a `datasource` for `type`.
    assert!(list.to_string().contains(&src), "{list}");
    let (_, list) = viewer.get("/api/assets?facet=service&limit=200").await;
    assert!(list.to_string().contains(&src), "{list}");
    let (_, list) = viewer.get("/api/assets?facet=datasource&limit=200").await;
    assert!(!list.to_string().contains(&src), "{list}");
    let (s, r) = viewer.put(&format!("/api/assets/{src}/secrets"), json!({ "token": "x" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");

    // Secrets: omitted names are kept, null clears.
    let (s, r) = admin.put(&format!("/api/assets/{src}/secrets"), json!({ "username": "u1" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["secrets_set"], json!(["token", "username"]), "{r}");
    let (s, r) = admin.put(&format!("/api/assets/{src}/secrets"), json!({ "token": null, "username": null })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["secrets_set"], json!([]), "{r}");
    let (s, full) = admin.get(&format!("/api/assets/{src}")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(full["config"]["settings"]["base_url"], "https://example.org/api", "{full}");
    // Pointing a source elsewhere drops its stored secrets; only publishers may change it.
    admin.put(&format!("/api/assets/{src}/secrets"), json!({ "token": "tok-SECRET-2" })).await;
    let same = json!({ "kind": "rest", "settings": { "base_url": "https://example.org/api", "auth_type": "bearer", "headers": "" } });
    let (s, r) = admin.patch(&format!("/api/assets/{src}"), json!({ "config": same })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, g) = admin.get(&format!("/api/assets/{src}")).await;
    assert_eq!(g["secrets_set"], json!(["token"]), "same origin keeps secrets: {g}");
    let moved = json!({ "kind": "rest", "settings": { "base_url": "https://attacker.example.net/api", "auth_type": "bearer" } });
    let (s, r) = admin.patch(&format!("/api/assets/{src}"), json!({ "config": moved })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, g) = admin.get(&format!("/api/assets/{src}")).await;
    assert_eq!(g["secrets_set"], json!([]), "a new origin clears secrets: {g}");
    let (s, v) = admin
        .put(&format!("/api/assets/{src}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "manage" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, r) = worker.patch(&format!("/api/assets/{src}"), json!({ "config": rest_cfg })).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "member without content:publish: {r}");
    admin.call(reqwest::Method::DELETE, &format!("/api/assets/{src}/shares/team/{team_id}"), None).await;
    let (s, r) = admin.patch(&format!("/api/assets/{src}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "data source cannot become public: {r}");

    // ---- postgres_source: a schema in the stack's own database, reached as host "db"
    // (allowlisted via GEOHUB_DATASOURCE_PRIVATE_HOSTS).
    let db_url = std::env::var("GEOHUB_E2E_DB_URL").expect("GEOHUB_E2E_DB_URL");
    let src_db = sqlx::PgPool::connect(&db_url).await.expect("connect fixture db");
    let schema = format!("e2e_src_{run}");
    for sql in [
        format!("CREATE SCHEMA {schema}"),
        format!("CREATE TABLE {schema}.hidran (id int PRIMARY KEY, nama text NOT NULL, tekanan numeric, aktif boolean, geom geometry(Point, 4326))"),
        format!(
            "INSERT INTO {schema}.hidran VALUES (1, 'H-1', 2.5, true, ST_SetSRID(ST_MakePoint(107.1, -6.3), 4326)),
             (2, 'H-2', 3.0, false, ST_SetSRID(ST_MakePoint(107.2, -6.3), 4326)), (3, 'H-3', NULL, true, NULL)"
        ),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&src_db).await.expect("fixture");
    }
    let u = url::Url::parse(&db_url).unwrap();
    let pg_cfg = |host: &str, tls: &str| json!({ "kind": "postgres", "settings": { "host": host, "port": 5432, "database": u.path().trim_start_matches('/'), "tls": tls } });
    let pg_secrets = json!({ "username": u.username(), "password": u.password().unwrap_or_default() });
    let (s, pg) = admin
        .post(
            "/api/assets",
            json!({ "title": format!("PG {run}"), "type": "datasource", "config": pg_cfg("db", "off"), "secrets": pg_secrets }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pg}");
    let pg = uid(&pg);
    let (s, r) = admin.post(&format!("/api/assets/{pg}/datasource/test"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["ok"], true, "{r}");
    let (s, roots) = admin.get(&format!("/api/assets/{pg}/datasource/resources")).await;
    assert_eq!(s, StatusCode::OK, "{roots}");
    let sch = roots.as_array().unwrap().iter().find(|x| x["name"] == schema.as_str()).unwrap_or_else(|| panic!("{roots}")).clone();
    assert_eq!(sch["has_children"], true);
    let (_, tables) = admin.get(&format!("/api/assets/{pg}/datasource/resources?parent={}", enc(sch["id"].as_str().unwrap()))).await;
    let table = tables.as_array().unwrap().iter().find(|x| x["name"] == "hidran").unwrap_or_else(|| panic!("{tables}")).clone();
    assert_eq!(table["selectable"], true);
    assert_eq!(table["geometry_type"], "Point", "{table}");
    let rid = table["id"].as_str().unwrap().to_string();
    let (s, info) = admin.get(&format!("/api/assets/{pg}/datasource/describe?resource={}", enc(&rid))).await;
    assert_eq!(s, StatusCode::OK, "{info}");
    assert_eq!(info["key_candidates"][0], "id", "{info}");
    assert_eq!(info["geometry"]["geometry_type"], "Point", "{info}");
    let types: Vec<(String, String)> = info["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["name"].as_str().unwrap().to_string(), f["data_type"].as_str().unwrap().to_string()))
        .collect();
    for want in [("id", "integer"), ("nama", "text"), ("tekanan", "decimal"), ("aktif", "boolean")] {
        assert!(types.contains(&(want.0.to_string(), want.1.to_string())), "{want:?} in {types:?}");
    }
    assert!(!types.iter().any(|(n, _)| n == "geom"), "geometry is not a property: {types:?}");
    let (s, pv) = admin.get(&format!("/api/assets/{pg}/datasource/preview?resource={}&limit=10", enc(&rid))).await;
    assert_eq!(s, StatusCode::OK, "{pv}");
    let rows = pv["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3, "{pv}");
    let (_, audit) = admin.get(&format!("/api/organization/audit?action=datasource.preview&target={pg}&limit=5")).await;
    let ev = &audit[0];
    assert_eq!(ev["details"]["kind"], "postgres", "{audit}");
    assert_eq!(ev["details"]["host"], "db", "{audit}");
    assert_eq!(ev["details"]["resource"], rid.as_str(), "{audit}");
    assert!(!audit.to_string().contains(u.password().unwrap_or("\0")), "no secrets in audit");
    assert_eq!(rows[0]["key"], "1");
    assert_eq!(rows[0]["geometry"]["type"], "Point", "{pv}");
    assert_eq!(rows[0]["properties"]["nama"], "H-1");
    assert!(rows[2]["geometry"].is_null());

    // Hosts outside the allowlist, and TLS off for a public host, are refused.
    let (s, far) = admin
        .post(
            "/api/assets",
            json!({ "title": "far", "type": "datasource", "config": pg_cfg("10.255.255.1", "verify-full"), "secrets": pg_secrets }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{far}");
    let far = uid(&far);
    // Only production keeps private hosts closed unless listed; development (CI runs in it) opens them,
    // which the unit tests of `net` cover from both sides.
    let (_, mode) = admin.get("/api/organization/sso").await;
    if mode["environment"] == "production" {
        let (s, r) = admin.post(&format!("/api/assets/{far}/datasource/test"), json!({})).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "private host not allowlisted: {r}");
        assert!(r.to_string().contains("not allowed"), "{r}");
    }
    let (s, r) = admin
        .post("/api/assets", json!({ "title": "x", "type": "datasource", "config": pg_cfg("example.org", "off"), "secrets": pg_secrets }))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "tls off for a public host: {r}");
    let (s, v) = admin
        .put(&format!("/api/assets/{pg}/shares"), json!({ "principal_type": "user", "principal_id": viewer_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, r) = viewer.get(&format!("/api/assets/{pg}/datasource/resources")).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "viewer cannot browse: {r}");
    delete_asset(admin, &far).await;

    // ---- import: hidran → read-only dataset D, refreshed from the source
    let exec = |sql: String| {
        let db = src_db.clone();
        async move { sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&db).await.expect("fixture sql") }
    };
    let (s, imp) = admin
        .post(
            &format!("/api/assets/{pg}/datasource/import"),
            json!({ "title": format!("Hidran impor {run}"), "resource": rid, "key_field": "id", "geometry_field": "geom", "schedule": "manual" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{imp}");
    let d = imp["dataset_id"].as_str().unwrap().to_string();
    let run1 = wait_run(admin, &d).await;
    assert_eq!(run1["status"], "ok", "{run1}");
    assert_eq!(
        (run1["rows_added"].as_i64(), run1["rows_updated"].as_i64(), run1["rows_deleted"].as_i64()),
        (Some(3), Some(0), Some(0)),
        "{run1}"
    );
    let (_, da) = admin.get(&format!("/api/assets/{d}")).await;
    assert_eq!(da["config"]["geometry_type"], "Point", "{da}");
    assert_eq!(da["config"]["import"]["key_field"], "id");
    let did = uuid::Uuid::parse_str(&d).unwrap();
    let fid = |k: &str| uuid::Uuid::new_v5(&did, k.as_bytes()).to_string();
    let ids = |fc: &Value| -> Vec<String> {
        let mut v: Vec<String> = fc["features"].as_array().unwrap().iter().map(|f| f["id"].as_str().unwrap().to_string()).collect();
        v.sort();
        v
    };
    let (_, fc) = admin.get(&format!("/api/assets/{d}/features")).await;
    let mut want = vec![fid("1"), fid("2"), fid("3")];
    want.sort();
    assert_eq!(ids(&fc), want, "stable ids: {fc}");

    exec(format!("UPDATE {schema}.hidran SET nama = 'H-2b' WHERE id = 2")).await;
    exec(format!("DELETE FROM {schema}.hidran WHERE id = 3")).await;
    exec(format!("INSERT INTO {schema}.hidran VALUES (4, 'H-4', 1, true, ST_SetSRID(ST_MakePoint(107.4, -6.3), 4326))")).await;
    let (s, r) = admin.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let run2 = wait_run(admin, &d).await;
    assert_eq!(
        (run2["rows_added"].as_i64(), run2["rows_updated"].as_i64(), run2["rows_deleted"].as_i64()),
        (Some(1), Some(1), Some(1)),
        "{run2}"
    );
    let (_, h1) = history(admin, &d, &fid("1")).await;
    assert_eq!(h1["versions"].as_array().map(Vec::len), Some(1), "unchanged row keeps one version: {h1}");
    let (_, h2) = history(admin, &d, &fid("2")).await;
    assert_eq!(h2["versions"].as_array().map(Vec::len), Some(2), "{h2}");
    assert!(h2["versions"][0]["actor"].is_null(), "{h2}");
    assert_eq!(h2["versions"][0]["actor_label"], format!("Sumber data: PG {run}"), "{h2}");
    admin.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    let run3 = wait_run(admin, &d).await;
    assert_eq!(
        (run3["rows_added"].as_i64(), run3["rows_updated"].as_i64(), run3["rows_deleted"].as_i64()),
        (Some(0), Some(0), Some(0)),
        "{run3}"
    );
    let (_, h2b) = history(admin, &d, &fid("2")).await;
    assert_eq!(h2b["versions"].as_array().map(Vec::len), Some(2), "no-op refresh adds no versions");

    // ---- live: view-only datasets read from the source each time, without a key
    exec(format!("CREATE TABLE {schema}.titik (nama text, gj jsonb, wkt text, wkb text, lon numeric, lat text)")).await;
    exec(format!(
        "INSERT INTO {schema}.titik
         SELECT 'T' || i, ST_AsGeoJSON(g)::jsonb, ST_AsText(g), ST_AsEWKB(ST_Transform(g, 32748))::text, ST_X(g), ST_Y(g)::text
           FROM (SELECT i, ST_SetSRID(ST_MakePoint(107 + i / 10.0, -6.3), 4326) g FROM generate_series(1, 2) i) s"
    ))
    .await;
    exec(format!(
        "INSERT INTO {schema}.titik VALUES ('rusak', '{{}}', 'Jl. Merdeka', 'zz', 107.1, 'x'), (NULL, NULL, NULL, NULL, NULL, NULL)"
    ))
    .await;
    let titik = format!("[\"{schema}\",\"titik\"]");
    let (s, pv) = admin.get(&format!("/api/assets/{pg}/datasource/preview?resource={}", enc(&titik))).await;
    assert_eq!(s, StatusCode::OK, "{pv}");
    assert_eq!(
        pv["geometry_candidates"],
        json!([
            { "mode": "geojson", "field": "gj", "srid": 4326, "geometry_type": "Point" },
            { "mode": "wkt", "field": "wkt", "srid": 4326, "geometry_type": "Point" },
            { "mode": "wkb", "field": "wkb", "srid": 32748, "geometry_type": "Point" },
            { "mode": "lonlat", "lon": "lon", "lat": "lat", "srid": 4326, "geometry_type": "Point" },
        ]),
        "{pv}"
    );
    let live_url = format!("/api/assets/{pg}/datasource/live");
    let live_in = |from: Value| json!({ "title": format!("Titik {run}"), "resource": titik, "geometry_from": from });
    let mut live = Vec::new();
    for from in [
        json!({ "mode": "geojson", "field": "gj" }),
        json!({ "mode": "wkt", "field": "wkt" }),
        json!({ "mode": "wkb", "field": "wkb" }),
        json!({ "mode": "lonlat", "lon": "lon", "lat": "lat" }),
    ] {
        let (s, r) = admin.post(&live_url, live_in(from.clone())).await;
        assert_eq!(s, StatusCode::OK, "{from}: {r}");
        let t = r["dataset_id"].as_str().unwrap().to_string();
        let (_, a) = admin.get(&format!("/api/assets/{t}")).await;
        assert_eq!(a["config"]["geometry_type"], "Point", "{a}");
        assert!(a["feature_count"].is_null() && a["extent"].is_array(), "{a}");
        let (s, fc) = admin.get(&format!("/api/assets/{t}/features")).await;
        assert_eq!((s, fc["features"].as_array().map(Vec::len)), (StatusCode::OK, Some(4)), "{from}: {fc}");
        let mut xs = Vec::new();
        for f in fc["features"].as_array().unwrap() {
            // The column that became the geometry is not a field too; longitude and latitude are.
            let col = from["field"].as_str().unwrap_or("none");
            assert!(f["properties"].get(col).is_none() && f["properties"].get("lon").is_some(), "{from}: {f}");
            if let Some(c) = f["geometry"]["coordinates"].as_array() {
                assert!((c[1].as_f64().unwrap() + 6.3).abs() < 1e-6, "{from}: {f}");
                xs.push((c[0].as_f64().unwrap() * 1e6).round() / 1e6);
            }
        }
        xs.sort_by(f64::total_cmp);
        assert_eq!(xs, [107.1, 107.2], "{from}: {fc}");
        live.push(t);
    }
    let v = live[3].clone();
    for bad in [
        json!({ "mode": "wkt", "field": "nope" }),
        json!({ "mode": "wkt", "field": "gj" }),
        json!({ "mode": "wkt", "field": "wkt", "srid": 1 }),
    ] {
        let (s, r) = admin.post(&live_url, live_in(bad.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}: {r}");
    }
    let vid = uuid::Uuid::parse_str(&v).unwrap();
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM features WHERE asset_id = $1").bind(vid).fetch_one(&src_db).await.unwrap();
    assert_eq!(stored, 0, "nothing is copied");
    let (s, st) = admin.get(&format!("/api/assets/{v}/live")).await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!((&st["rows"], &st["unreadable"], &st["truncated"], &st["source"]["id"]), (&json!(4), &json!(1), &json!(false), &json!(pg)));

    // The other readers: bbox, tiles, OGC items (paged) and one item, field statistics.
    let (_, fc) = admin.get(&format!("/api/assets/{v}/features?bbox=107.15,-7,107.25,-6")).await;
    assert_eq!(fc["features"].as_array().map(Vec::len), Some(1), "{fc}");
    let t2 = fc["features"][0]["id"].as_str().unwrap().to_string();
    let res = admin.req(reqwest::Method::GET, &format!("/api/tiles/{v}/6/51/33.pbf")).send().await.unwrap();
    let (s, tile) = (res.status(), res.bytes().await.unwrap());
    assert_eq!(s, StatusCode::OK);
    assert!(tile.windows(2).any(|w| w == b"T2"), "live rows in the tile");
    let (s, items) = admin.get(&format!("/ogc/collections/{v}/items?limit=3")).await;
    assert_eq!((s, &items["numberReturned"]), (StatusCode::OK, &json!(3)), "{items}");
    assert!(items["links"].as_array().unwrap().iter().any(|l| l["rel"] == "next"), "{items}");
    let (s, item) = admin.get(&format!("/ogc/collections/{v}/items/{t2}")).await;
    assert_eq!((s, &item["properties"]["nama"]), (StatusCode::OK, &json!("T2")), "{item}");
    let (s, sch) = admin.get(&format!("/api/assets/{v}/schema")).await;
    assert_eq!((s, &sch["feature_count"], &sch["stats"]["nama"]["distinct"]), (StatusCode::OK, &json!(4), &json!(3)), "{sch}");

    // Row and field policies hold for live rows, in every reader.
    let (s, r) = admin
        .put(&format!("/api/assets/{v}/shares"), json!({ "principal_type": "user", "principal_id": viewer_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let rule = json!({ "principal": { "kind": "user", "id": viewer_id }, "row_filter": { "op": "eq", "field": "nama", "value": "T2" }, "fields": ["nama"] });
    let (s, r) = admin.post(&format!("/api/assets/{v}/policies"), json!({ "name": "T2 saja", "rule": rule })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, fc) = viewer.get(&format!("/api/assets/{v}/features")).await;
    assert_eq!(fc["features"].as_array().map(Vec::len), Some(1), "{fc}");
    assert_eq!(fc["features"][0]["properties"], json!({ "nama": "T2" }), "{fc}");
    let res = viewer.req(reqwest::Method::GET, &format!("/api/tiles/{v}/6/51/33.pbf")).send().await.unwrap();
    let tile = res.bytes().await.unwrap();
    assert!(tile.windows(2).any(|w| w == b"T2") && !tile.windows(2).any(|w| w == b"T1"), "tile keeps the row policy");
    let (_, items) = viewer.get(&format!("/ogc/collections/{v}/items")).await;
    assert_eq!(items["numberReturned"], 1, "{items}");
    let (s, _) = viewer.get(&format!("/api/assets/{v}/live")).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "the source is for managers");

    // View-only, not offline, no related tables, and the link to the source is not set through the asset API.
    let (s, r) = admin.put(&format!("/api/assets/{v}/features"), json!({ "type": "FeatureCollection", "features": [] })).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    let (s, _) = admin.get(&format!("/api/assets/{v}/sync")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "no offline copy");
    let (_, a) = admin.get(&format!("/api/assets/{v}")).await;
    let mut cfg = a["config"].clone();
    cfg["live"]["resource"] = json!("[\"public\",\"users\"]");
    let (s, r) = admin.patch(&format!("/api/assets/{v}"), json!({ "config": cfg })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    let (s, r) = worker.post("/api/assets", json!({ "title": "x", "type": "dataset", "config": { "live": cfg["live"] } })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a live link needs Manage on the source: {r}");

    // A table without a location, and a change at the source that shows once the short memory is over.
    let (s, r) = admin.post(&live_url, json!({ "title": format!("Tabel {run}"), "resource": titik })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let tb = r["dataset_id"].as_str().unwrap().to_string();
    let (_, a) = admin.get(&format!("/api/assets/{tb}")).await;
    assert_eq!((&a["config"]["kind"], &a["config"]["geometry_type"]), (&json!("table"), &json!("none")), "{a}");
    let (_, fc) = admin.get(&format!("/api/assets/{tb}/features")).await;
    assert_eq!(fc["features"].as_array().map(Vec::len), Some(4), "{fc}");
    exec(format!("INSERT INTO {schema}.titik (nama) VALUES ('baru')")).await;
    tokio::time::sleep(std::time::Duration::from_secs(31)).await;
    let (_, fc) = admin.get(&format!("/api/assets/{tb}/features")).await;
    assert_eq!(fc["features"].as_array().map(Vec::len), Some(5), "read from the source again: {fc}");
    // Readers do not learn why the source fails; managers do.
    exec(format!("ALTER TABLE {schema}.titik RENAME TO titik_lama")).await;
    let (s, r) = viewer.get(&format!("/api/assets/{v}/features")).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{r}");
    assert!(!r.to_string().contains("table"), "{r}");
    let (_, st) = admin.get(&format!("/api/assets/{v}/live")).await;
    assert_eq!(st["error"], "table not found", "{st}");
    for t in live.iter().chain([&tb]) {
        delete_asset(admin, t).await;
    }

    // Duplicate keys fail the run and leave the dataset untouched.
    exec(format!("CREATE VIEW {schema}.dup AS SELECT id, nama FROM {schema}.hidran UNION ALL SELECT 1, 'x'")).await;
    let (s, imp2) = admin
        .post(
            &format!("/api/assets/{pg}/datasource/import"),
            json!({ "title": format!("Dup {run}"), "resource": format!("[\"{schema}\",\"dup\"]"), "key_field": "id", "schedule": "manual" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{imp2}");
    let d2 = imp2["dataset_id"].as_str().unwrap().to_string();
    let r = wait_run(admin, &d2).await;
    assert_eq!(r["status"], "error", "{r}");
    assert!(r["message"].as_str().unwrap_or_default().contains("more than once"), "{r}");
    let (_, fc2) = admin.get(&format!("/api/assets/{d2}/features")).await;
    assert_eq!(fc2["features"].as_array().map(Vec::len), Some(0), "{fc2}");
    let (_, d2a) = admin.get(&format!("/api/assets/{d2}")).await;
    assert_eq!(d2a["config"]["geometry_type"], "none", "no geometry → table: {d2a}");
    delete_asset(admin, &d2).await;
    exec(format!("DROP VIEW {schema}.dup")).await;

    // An empty source never wipes the dataset.
    exec(format!("CREATE TABLE {schema}.keep AS SELECT * FROM {schema}.hidran")).await;
    exec(format!("DELETE FROM {schema}.hidran")).await;
    admin.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    let r = wait_run(admin, &d).await;
    assert_eq!(r["status"], "error", "{r}");
    assert!(r["message"].as_str().unwrap_or_default().contains("no rows"), "{r}");
    let (_, fc) = admin.get(&format!("/api/assets/{d}/features")).await;
    assert_eq!(fc["features"].as_array().map(Vec::len), Some(3), "{fc}");
    exec(format!("INSERT INTO {schema}.hidran SELECT * FROM {schema}.keep")).await;

    // Schema drift: a new column is added; a dropped one stays in the schema.
    exec(format!("ALTER TABLE {schema}.hidran ADD COLUMN status text DEFAULT 'baik'")).await;
    exec(format!("ALTER TABLE {schema}.hidran DROP COLUMN nama")).await;
    admin.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    let r = wait_run(admin, &d).await;
    assert_eq!(r["status"], "ok", "{r}");
    let (_, sch) = admin.get(&format!("/api/assets/{d}/schema")).await;
    let names: Vec<&str> = sch["fields"].as_array().unwrap().iter().filter_map(|f| f["name"].as_str()).collect();
    assert!(names.contains(&"status") && names.contains(&"nama"), "{names:?}");

    // Read-only: every write path refuses with 409; display metadata stays editable.
    let ro = |s: StatusCode, r: &Value, what: &str| {
        assert_eq!(s, StatusCode::CONFLICT, "{what}: {r}");
        assert!(r.to_string().contains("read-only"), "{what}: {r}");
    };
    let (s, r) = admin
        .post(&format!("/api/assets/{d}/sync"), json!({ "ops": [{ "op": "upsert", "id": fid("1"), "properties": { "status": "x" } }] }))
        .await;
    ro(s, &r, "sync push");
    let (s, r) = admin.put(&format!("/api/assets/{d}/features"), json!({ "type": "FeatureCollection", "features": [] })).await;
    ro(s, &r, "layer save");
    let (s, r) = admin.post(&format!("/api/assets/{d}/features/{}/restore", fid("2")), json!({ "version": 1 })).await;
    ro(s, &r, "history restore");
    let (s, r) = admin.post(&format!("/api/assets/{d}/conflicts/{}/apply", uuid::Uuid::new_v4()), json!({})).await;
    ro(s, &r, "conflict apply");
    let (s, r) = admin
        .post(
            &format!("/api/assets/{d}/features/{}/attachments", fid("1")),
            json!({ "filename": "a.jpg", "content_type": "image/jpeg", "size": 10 }),
        )
        .await;
    ro(s, &r, "attachment");
    let mut fields = sch["fields"].as_array().unwrap().clone();
    let mut added = fields.clone();
    added.push(json!({ "name": "baru", "dataType": "text" }));
    let (s, r) = admin.put(&format!("/api/assets/{d}/schema"), json!({ "fields": added })).await;
    ro(s, &r, "schema add field");
    for f in fields.iter_mut().filter(|f| f["name"] == "status") {
        f["alias"] = json!("Kondisi");
    }
    let (s, r) = admin.put(&format!("/api/assets/{d}/schema"), json!({ "fields": fields })).await;
    assert_eq!(s, StatusCode::OK, "alias change allowed: {r}");

    // Relations: an imported dataset can be a parent, never a child.
    let tt = new_table(admin, &format!("Inspeksi impor {run}")).await;
    let (s, r) = admin.post(&format!("/api/assets/{d}/relations"), json!({ "child_id": tt, "name": "Inspeksi" })).await;
    assert_eq!(s, StatusCode::OK, "imported parent: {r}");
    let key = r["child_key"].as_str().unwrap().to_string();
    let r = push(
        admin,
        &tt,
        json!([{ "op": "upsert", "id": uuid::Uuid::new_v4(), "properties": { key.as_str(): fid("1"), "kondisi": "baik" } }]),
    )
    .await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let hp = new_dataset(admin, &format!("Induk {run}"), vec![]).await;
    let (s, r) = admin.post(&format!("/api/assets/{hp}/relations"), json!({ "child_id": d, "name": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "imported child: {r}");
    admin.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    assert_eq!(wait_run(admin, &d).await["status"], "ok");
    let (_, tfc) = admin.get(&format!("/api/assets/{tt}/features")).await;
    assert_eq!(tfc["features"].as_array().map(Vec::len), Some(1), "child rows survive a refresh: {tfc}");

    // config.import is set only by the import route: never forged or rewritten through /api/assets.
    let forged = json!({ "source_id": pg, "resource": rid, "key_field": "id", "schedule": "manual", "configured_by": viewer_id });
    let (s, r) = admin
        .post(
            "/api/assets",
            json!({ "title": "forged", "type": "dataset", "config": { "geometry_type": "none", "schema": [], "import": forged } }),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "import on create: {r}");
    let own = new_table(worker, &format!("Milik {run}")).await;
    let (s, r) =
        worker.put(&format!("/api/assets/{own}"), json!({ "config": { "geometry_type": "none", "schema": [], "import": forged } })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "import on update: {r}");
    delete_asset(admin, &own).await;
    let (s, v) = admin
        .put(&format!("/api/assets/{d}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "edit" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, dcur) = admin.get(&format!("/api/assets/{d}")).await;
    let mut cfg = dcur["config"].clone();
    cfg.as_object_mut().unwrap().remove("import");
    let (s, r) = worker.put(&format!("/api/assets/{d}"), json!({ "config": cfg })).await;
    assert_eq!(s, StatusCode::OK, "config without import keeps it: {r}");
    let (_, dnow) = admin.get(&format!("/api/assets/{d}")).await;
    assert_eq!(dnow["config"]["import"], dcur["config"]["import"], "import carried over: {dnow}");
    let mut moved = dcur["config"].clone();
    moved["import"]["resource"] = json!("[\"public\",\"users\"]");
    let (s, r) = worker.put(&format!("/api/assets/{d}"), json!({ "config": moved })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "import retargeted: {r}");
    let mut renamed = dcur["config"].clone();
    renamed["schema"][0]["name"] = json!("lain");
    let (s, r) = worker.put(&format!("/api/assets/{d}"), json!({ "config": renamed })).await;
    assert_eq!(s, StatusCode::CONFLICT, "imported schema via config: {r}");
    let (s, v) = admin
        .put(&format!("/api/assets/{d}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "manage" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, r) = worker.post(&format!("/api/assets/{d}/refresh"), json!({})).await;
    assert!(s == StatusCode::FORBIDDEN || s == StatusCode::NOT_FOUND, "refresh needs Manage on the source too: {s} {r}");
    admin.call(reqwest::Method::DELETE, &format!("/api/assets/{d}/shares/team/{team_id}"), None).await;

    // Key and resource are locked.
    let (s, r) = admin.put(&format!("/api/assets/{d}/import"), json!({ "key_field": "status" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    let (s, r) = admin.put(&format!("/api/assets/{d}/import"), json!({ "schedule": "24h" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");

    // A deleted data source: rows kept, refresh fails and pauses.
    let (_, pg3) = admin
        .post(
            "/api/assets",
            json!({ "title": format!("PG3 {run}"), "type": "datasource", "config": pg_cfg("db", "off"), "secrets": pg_secrets }),
        )
        .await;
    let pg3 = uid(&pg3);
    let (_, imp3) = admin
        .post(
            &format!("/api/assets/{pg3}/datasource/import"),
            json!({ "title": format!("Yatim {run}"), "resource": rid, "key_field": "id", "geometry_field": "geom", "schedule": "1h" }),
        )
        .await;
    let d3 = imp3["dataset_id"].as_str().unwrap_or_else(|| panic!("{imp3}")).to_string();
    assert_eq!(wait_run(admin, &d3).await["status"], "ok");
    delete_asset(admin, &pg3).await;
    let (s, r) = admin.post(&format!("/api/assets/{d3}/refresh"), json!({})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    assert!(r.to_string().contains("data source was deleted"), "{r}");
    // The scheduled run fails the same way and pauses the schedule.
    exec(format!("UPDATE import_schedule SET next_run_at = now() - interval '1 minute' WHERE dataset_id = '{d3}'")).await;
    let mut r = Value::Null;
    for _ in 0..75 {
        let (_, rr) = admin.get(&format!("/api/assets/{d3}/import-runs")).await;
        if rr["runs"].as_array().is_some_and(|v| v.len() >= 2 && v[0]["status"] == "error") {
            r = rr["runs"][0].clone();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(r["message"].as_str().unwrap_or_default().contains("data source was deleted"), "{r}");
    let (_, runs) = admin.get(&format!("/api/assets/{d3}/import-runs")).await;
    assert!(runs["source"].is_null(), "{runs}");
    assert_eq!(runs["schedule"]["paused"], true, "{runs}");
    let (_, fc3) = admin.get(&format!("/api/assets/{d3}/features")).await;
    assert_eq!(fc3["features"].as_array().map(Vec::len), Some(3), "{fc3}");

    // Detach: an ordinary editable dataset again.
    let (s, r) = admin.post(&format!("/api/assets/{d}/import/detach"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let r = push(admin, &d, json!([{ "op": "upsert", "id": fid("1"), "properties": { "status": "rusak" } }])).await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");

    for id in [&d, &d3, &tt, &hp] {
        delete_asset(admin, id).await;
    }

    // ---- scheduler: due imports run on their own; never two runs of one dataset
    let (_, imp) = admin
        .post(
            &format!("/api/assets/{pg}/datasource/import"),
            json!({ "title": format!("Terjadwal {run}"), "resource": rid, "key_field": "id", "geometry_field": "geom", "schedule": "15m" }),
        )
        .await;
    let ds = imp["dataset_id"].as_str().unwrap_or_else(|| panic!("{imp}")).to_string();
    assert_eq!(wait_run(admin, &ds).await["status"], "ok");
    exec(format!("UPDATE import_schedule SET next_run_at = now() - interval '1 minute' WHERE dataset_id = '{ds}'")).await;
    let mut second = false;
    for _ in 0..75 {
        let (_, r) = admin.get(&format!("/api/assets/{ds}/import-runs")).await;
        if r["runs"].as_array().is_some_and(|v| v.len() >= 2 && v[0]["status"] == "ok") {
            second = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(second, "the scheduler ran the due import");
    let (_, sched) = admin.get(&format!("/api/assets/{ds}/import-runs")).await;
    assert_eq!(sched["schedule"]["schedule"], "15m", "{sched}");
    exec(format!("INSERT INTO import_runs (dataset_id, status, started_at) VALUES ('{ds}', 'running', now())")).await;
    let (s, r) = admin.post(&format!("/api/assets/{ds}/refresh"), json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT, "a refresh while one runs: {r}");
    exec(format!("DELETE FROM import_runs WHERE dataset_id = '{ds}' AND status = 'running'")).await;
    // A run whose process died (no heartbeat for minutes) is reclaimed, so refresh works again.
    exec(format!("INSERT INTO import_runs (dataset_id, status, started_at) VALUES ('{ds}', 'running', now() - interval '10 minutes')"))
        .await;
    let mut reclaimed = Value::Null;
    for _ in 0..75 {
        let (_, r) = admin.get(&format!("/api/assets/{ds}/import-runs")).await;
        if r["runs"][0]["status"] == "error" {
            reclaimed = r["runs"][0].clone();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert_eq!(reclaimed["message"], "interrupted", "stale run reclaimed: {reclaimed}");
    let (s, r) = admin.post(&format!("/api/assets/{ds}/refresh"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(wait_run(admin, &ds).await["status"], "ok");
    delete_asset(admin, &ds).await;

    // The person who set up an import loses access → the run fails, the schedule pauses, the owner is told.
    let (s, v) = admin
        .put(&format!("/api/assets/{pg}/shares"), json!({ "principal_type": "team", "principal_id": team_id, "permission": "manage" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, wimp) = worker
        .post(
            &format!("/api/assets/{pg}/datasource/import"),
            json!({ "title": format!("Milik pekerja {run}"), "resource": rid, "key_field": "id", "geometry_field": "geom", "schedule": "1h" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{wimp}");
    let wd = wimp["dataset_id"].as_str().unwrap().to_string();
    assert_eq!(wait_run(worker, &wd).await["status"], "ok");
    let (s, r) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{pg}/shares/team/{team_id}"), None).await;
    assert!(s.is_success(), "{r}");
    exec(format!("UPDATE import_schedule SET next_run_at = now() - interval '1 minute' WHERE dataset_id = '{wd}'")).await;
    let mut failed = Value::Null;
    for _ in 0..75 {
        let (_, r) = worker.get(&format!("/api/assets/{wd}/import-runs")).await;
        if r["runs"][0]["status"] == "error" {
            failed = r;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(failed["runs"][0]["message"].as_str().unwrap_or_default().contains("no longer has access"), "{failed}");
    assert_eq!(failed["schedule"]["paused"], true, "{failed}");
    let (_, notes) = worker.get("/api/notifications").await;
    assert!(notes.to_string().contains(&wd), "owner notified: {notes}");
    delete_asset(admin, &wd).await;

    // @@DS_BLOCKS@@

    delete_asset(admin, &pg).await;
    sqlx::query(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE"))).execute(&src_db).await.ok();
    delete_asset(admin, &src).await;
    eprintln!("data_sources OK");
}

/// Logs in, retrying while the shared rate limiter is busy. Other tests in this
/// file log in as the same admin, so a single attempt can hit 429.
async fn login_retry(api: &mut Api, u: &str, pw: &str) -> Value {
    for _ in 0..30 {
        let (s, v) = api.post("/api/auth/login", json!({ "username": u, "password": pw })).await;
        if s == StatusCode::OK {
            api.token = v["access_token"].as_str().map(String::from);
            return v;
        }
        assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "login {u}: {v}");
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    panic!("login {u}: still rate limited after retries");
}

#[tokio::test]
async fn org_branding() {
    let Ok(base) = std::env::var("GEOHUB_E2E_URL") else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let admin_user = std::env::var("GEOHUB_E2E_ADMIN").unwrap_or_else(|_| "admin".into());
    let admin_pw = std::env::var("GEOHUB_E2E_PASSWORD").expect("GEOHUB_E2E_PASSWORD");
    let run = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut admin = Api::new(&base);
    login_retry(&mut admin, &admin_user, &admin_pw).await;

    // Keep whatever branding the instance had, and put it back at the end.
    let (s, before) = admin.get("/api/branding").await;
    assert_eq!(s, StatusCode::OK, "{before}");

    assert!(before["api_version"].as_str().is_some_and(|v| !v.is_empty()), "{before}");
    assert!(before.get("environment").is_some(), "{before}");

    // Text fields: trimmed, limited, admin-only.
    let (s, v) = admin
        .put(
            "/api/organization/branding",
            json!({ "app_name": "  Peta Kawasan ", "hero_title": "Selamat datang", "hero_subtitle": "Data spasial kawasan" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["app_name"], "Peta Kawasan");
    assert_eq!(v["show_app_name"], true, "defaults to showing the name");
    let (s, v) = admin.put("/api/organization/branding", json!({ "app_name": "Peta Kawasan", "show_app_name": false })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["show_app_name"], false);
    // The accent is one of the choices, and stays when a client leaves it out.
    let (s, v) = admin.put("/api/organization/branding", json!({ "app_name": "Peta Kawasan", "accent": "blue" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["accent"], "blue");
    let (s, v) = admin.put("/api/organization/branding", json!({ "app_name": "Peta Kawasan" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["accent"], "blue");
    let (s, _) = admin.put("/api/organization/branding", json!({ "accent": "#ff0000" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = admin.put("/api/organization/branding", json!({ "app_name": "x".repeat(41) })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Anonymous callers (the sign-in page) see the same brand.
    let anon = Api::new(&base);
    let (s, v) = anon.get("/api/branding").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["app_name"], "Peta Kawasan");
    let (s, _) = anon.put("/api/organization/branding", json!({ "app_name": "nope" })).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // A member cannot change it.
    let name = format!("brand{run}");
    let (s, m) = admin.post("/api/organization/members", json!({ "username": name, "email": format!("{name}@test.local"), "display_name": "Brand Member", "password": "member-password-1", "role": "member" })).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    let mut member = Api::new(&base);
    login_retry(&mut member, &name, "member-password-1").await;
    let (s, _) = member.put("/api/organization/branding", json!({ "app_name": "nope" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // Images: type comes from the bytes, not the header; served publicly.
    let svg = b"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><rect width='10' height='10'/></svg>".to_vec();
    let res = admin
        .req(reqwest::Method::PUT, "/api/organization/branding/logo")
        .header("content-type", "image/png")
        .body(svg.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v: Value = res.json().await.unwrap();
    let logo_url = v["logo_url"].as_str().expect("logo_url").to_string();
    let res = anon.req(reqwest::Method::GET, &logo_url).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["content-type"], "image/svg+xml");
    assert!(res.headers()["content-security-policy"].to_str().unwrap().contains("default-src 'none'"));
    assert_eq!(res.bytes().await.unwrap().as_ref(), svg.as_slice());

    let res = admin.req(reqwest::Method::PUT, "/api/organization/branding/logo").body(b"GIF89a....".to_vec()).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let res = admin
        .req(reqwest::Method::PUT, "/api/organization/branding/hero")
        .body(vec![0xFF, 0xD8, 0xFF].into_iter().chain(std::iter::repeat_n(0u8, 1536 * 1024)).collect::<Vec<u8>>())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let res = admin.req(reqwest::Method::PUT, "/api/organization/branding/banner").body(svg.clone()).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    // Favicon takes SVG but not JPEG.
    let res = admin
        .req(reqwest::Method::PUT, "/api/organization/branding/favicon")
        .body(vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0])
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let res = admin.req(reqwest::Method::PUT, "/api/organization/branding/favicon").body(svg.clone()).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let (s, v) = admin.call(reqwest::Method::DELETE, "/api/organization/branding/favicon", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["favicon_url"].is_null());

    let (s, v) = admin.call(reqwest::Method::DELETE, "/api/organization/branding/logo", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["logo_url"].is_null());
    let res = anon.req(reqwest::Method::GET, &logo_url).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);

    // Restore the text (images from before are not restored if the run replaced them).
    let (s, _) = admin.put("/api/organization/branding", json!({ "app_name": before["app_name"], "hero_title": before["hero_title"], "hero_subtitle": before["hero_subtitle"], "show_app_name": before["show_app_name"], "accent": before["accent"] })).await;
    assert_eq!(s, StatusCode::OK);
}

// ======================================================================== OGC API Features

fn link_rels(v: &Value) -> Vec<&str> {
    v["links"].as_array().unwrap().iter().filter_map(|l| l["rel"].as_str()).collect()
}

fn coll_ids(v: &Value) -> Vec<String> {
    v["collections"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_string()).collect()
}

fn bbox_close(v: &Value, want: [f64; 4]) {
    let got: Vec<f64> = v.as_array().unwrap_or_else(|| panic!("bbox missing: {v}")).iter().map(|x| x.as_f64().unwrap()).collect();
    assert_eq!(got.len(), 4, "{v}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() < 1e-9, "bbox {got:?} != {want:?}");
    }
}

#[tokio::test]
async fn ogc_features() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let base = std::env::var("GEOHUB_E2E_URL").unwrap();
    let anon = Api::new(&base);

    let fc = vec![point("A", "Cikarang", json!(10)), {
        let mut b = point("B", "Jakarta", json!(50));
        b["geometry"]["coordinates"] = json!([106.80, -6.20]);
        b
    }];
    let (s, d) = admin
        .post("/api/assets", json!({ "title": format!("Sites-ogc {run}"), "type": "dataset", "access": "private", "config": { "kind": "vector", "data": { "type": "FeatureCollection", "features": fc } } }))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let ds = uid(&d);
    let table = new_table(admin, &format!("Tabel-ogc {run}")).await;
    let (s, v) = admin
        .put(&format!("/api/assets/{ds}/shares"), json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = admin
        .post(
            &format!("/api/assets/{ds}/policies"),
            json!({ "name": "Cikarang only", "rule": {
                "principal": { "kind": "team", "id": c.team_id },
                "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
                "fields": ["name", "district"]
            }}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // landing + conformance (anonymous)
    let (s, l) = anon.get("/ogc").await;
    assert_eq!(s, StatusCode::OK, "{l}");
    assert!(link_rels(&l).contains(&"conformance") && link_rels(&l).contains(&"data"));
    let (_, cf) = anon.get("/ogc/conformance").await;
    let conf = cf["conformsTo"].as_array().unwrap();
    assert!(conf.contains(&json!("http://www.opengis.net/spec/ogcapi-features-1/1.0/conf/core")));
    assert!(conf.contains(&json!("http://www.opengis.net/spec/ogcapi-features-1/1.0/conf/geojson")));
    assert!(conf.contains(&json!("http://www.opengis.net/spec/ogcapi-features-1/1.0/conf/oas30")));

    // OpenAPI service description (anonymous), advertised from the landing page
    let desc = l["links"].as_array().unwrap().iter().find(|k| k["rel"] == "service-desc").expect("service-desc link");
    assert!(desc["href"].as_str().unwrap().ends_with("/ogc/api"), "{desc}");
    assert_eq!(desc["type"], "application/vnd.oai.openapi+json;version=3.0");
    let res = anon.req(reqwest::Method::GET, "/ogc/api").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let ct = res.headers()["content-type"].to_str().unwrap().to_string();
    assert!(ct.starts_with("application/vnd.oai.openapi+json"), "{ct}");
    let oas: Value = res.json().await.unwrap();
    assert!(oas["openapi"].as_str().unwrap().starts_with("3.0"));
    assert_eq!(oas["info"]["title"], "GeoHub OGC API Features");
    // paths are relative to servers[0].url, which already ends in /ogc
    assert!(oas["servers"][0]["url"].as_str().unwrap().ends_with("/ogc"), "{}", oas["servers"]);
    for p in [
        "/",
        "/conformance",
        "/api",
        "/collections",
        "/collections/{collectionId}",
        "/collections/{collectionId}/items",
        "/collections/{collectionId}/items/{featureId}",
    ] {
        assert!(oas["paths"].get(p).is_some(), "missing path {p}");
    }
    assert!(oas["paths"].as_object().unwrap().keys().all(|k| !k.starts_with("/ogc")), "{}", oas["paths"]);

    // admin sees the dataset with the full extent, never the table
    let ids = coll_ids(&admin.get("/ogc/collections").await.1);
    assert!(ids.contains(&ds) && !ids.contains(&table));
    let (_, full) = admin.get(&format!("/ogc/collections/{ds}")).await;
    bbox_close(&full["extent"]["spatial"]["bbox"][0], [106.8, -6.3, 107.15, -6.2]);
    assert_eq!(full["extent"]["spatial"]["crs"], "http://www.opengis.net/def/crs/OGC/1.3/CRS84");
    assert_eq!(full["itemType"], "feature");
    for p in [format!("/ogc/collections/{ds}"), "/ogc/collections".to_string(), "/ogc".to_string()] {
        let res = admin.req(reqwest::Method::GET, &p).send().await.unwrap();
        assert_eq!(res.headers()["cache-control"], "private, no-cache", "{p}");
    }

    // row-restricted worker: extent of Cikarang only
    let (_, wl) = worker.get("/ogc/collections").await;
    assert!(coll_ids(&wl).contains(&ds));
    let wc = wl["collections"].as_array().unwrap().iter().find(|c| c["id"] == ds.as_str()).expect("ds in worker list");
    bbox_close(&wc["extent"]["spatial"]["bbox"][0], [107.15, -6.3, 107.15, -6.3]);
    let (_, w) = worker.get(&format!("/ogc/collections/{ds}")).await;
    bbox_close(&w["extent"]["spatial"]["bbox"][0], [107.15, -6.3, 107.15, -6.3]);

    // anonymous: private dataset is 404, absent from list; tables are never collections
    assert_eq!(anon.get(&format!("/ogc/collections/{ds}")).await.0, StatusCode::NOT_FOUND);
    assert_eq!(anon.get(&format!("/ogc/collections/{table}")).await.0, StatusCode::NOT_FOUND);
    assert_eq!(admin.get(&format!("/ogc/collections/{table}")).await.0, StatusCode::NOT_FOUND);
    assert!(!coll_ids(&anon.get("/ogc/collections").await.1).contains(&ds));
    // ---- items: policies, paging, bbox
    let other_ds = new_dataset(admin, &format!("Other-ogc {run}"), vec![point("Z", "Bekasi", json!(1))]).await;
    let (s, fc) = worker.get(&format!("/ogc/collections/{ds}/items")).await;
    assert_eq!(s, StatusCode::OK, "{fc}");
    assert_eq!(fc["type"], "FeatureCollection");
    assert_eq!(fc["numberReturned"], 1);
    assert!(fc.get("numberMatched").is_none());
    let f0 = &fc["features"][0];
    assert_eq!(f0["properties"]["name"], "A");
    assert!(f0["properties"].get("pop").is_none(), "hidden column");
    let (_, all) = admin.get(&format!("/api/assets/{ds}/features")).await;
    let b_id =
        all["features"].as_array().unwrap().iter().find(|f| f["properties"]["name"] == "B").unwrap()["id"].as_str().unwrap().to_string();
    let a_id = f0["id"].as_str().unwrap();
    assert_eq!(worker.get(&format!("/ogc/collections/{ds}/items/{a_id}")).await.0, StatusCode::OK);
    assert_eq!(worker.get(&format!("/ogc/collections/{ds}/items/{b_id}")).await.0, StatusCode::NOT_FOUND, "out of policy");
    assert_eq!(admin.get(&format!("/ogc/collections/{ds}/items/{b_id}")).await.0, StatusCode::OK);
    assert_eq!(admin.get(&format!("/ogc/collections/{ds}/items/{}", uuid::Uuid::new_v4())).await.0, StatusCode::NOT_FOUND);
    assert_eq!(admin.get(&format!("/ogc/collections/{other_ds}/items/{b_id}")).await.0, StatusCode::NOT_FOUND, "fid of another asset");
    assert_eq!(anon.get(&format!("/ogc/collections/{ds}/items")).await.0, StatusCode::NOT_FOUND);

    let next_href =
        |v: &Value| v["links"].as_array().unwrap().iter().find(|l| l["rel"] == "next").map(|l| l["href"].as_str().unwrap().to_string());
    let (_, p1) = admin.get(&format!("/ogc/collections/{ds}/items?limit=1")).await;
    assert_eq!(p1["numberReturned"], 1);
    assert!(next_href(&p1).unwrap().contains("offset=1"));
    let (_, p3) = admin.get(&format!("/ogc/collections/{ds}/items?limit=1&offset=2")).await;
    assert_eq!(p3["numberReturned"], 0);
    assert!(next_href(&p3).is_none());
    let (_, bb) = admin.get(&format!("/ogc/collections/{ds}/items?bbox=106.7,-6.25,106.9,-6.15")).await;
    assert_eq!(bb["numberReturned"], 1);
    assert_eq!(bb["features"][0]["properties"]["name"], "B");
    assert_eq!(admin.get(&format!("/ogc/collections/{ds}/items?bbox=1,2,3")).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(admin.get(&format!("/ogc/collections/{ds}/items?limit=999999")).await.0, StatusCode::OK);

    // a read-only API key can read
    let (s, key) = worker.post("/api/me/api-keys", json!({ "name": format!("ogc-{run}"), "read_only": true, "expires_in_days": 1 })).await;
    assert_eq!(s, StatusCode::OK, "{key}");
    let mut k = Api::new(&base);
    k.token = key["key"].as_str().map(String::from);
    assert_eq!(k.get(&format!("/ogc/collections/{ds}/items")).await.0, StatusCode::OK);
    eprintln!("ogc_features OK");
}

/// Status, headers and text of a WFS request.
async fn wfs(req: reqwest::RequestBuilder) -> (StatusCode, reqwest::header::HeaderMap, String) {
    let res = req.send().await.unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    (status, headers, res.text().await.unwrap())
}

#[tokio::test]
async fn wfs_output() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let base = std::env::var("GEOHUB_E2E_URL").unwrap();
    let anon = Api::new(&base);
    let get = |api: &Api, path: &str| wfs(api.req(reqwest::Method::GET, path));

    // B has an awkward name; the dataset has no schema, so its fields come from the rows.
    let mut b = point("B <&> \"C\"", "Jakarta", json!(50));
    b["geometry"]["coordinates"] = json!([106.80, -6.20]);
    let (s, d) = admin
        .post("/api/assets", json!({ "title": format!("Sites & wfs {run}"), "type": "dataset", "access": "private", "config": { "kind": "vector", "data": { "type": "FeatureCollection", "features": [point("A", "Cikarang", json!(10)), b] } } }))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let ds = uid(&d);
    let name = format!("ds_{}", ds.replace('-', ""));
    let table = new_table(admin, &format!("Tabel-wfs {run}")).await;
    let (s, v) = admin
        .put(&format!("/api/assets/{ds}/shares"), json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = admin
        .post(
            &format!("/api/assets/{ds}/policies"),
            json!({ "name": "Cikarang only", "rule": {
                "principal": { "kind": "team", "id": c.team_id },
                "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
                "fields": ["name", "district"]
            }}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // ---- capabilities: readable spatial datasets, with the extent the caller may know
    let caps = "service=WFS&request=GetCapabilities";
    let (s, h, all) = get(admin, &format!("/ogc/wfs?{caps}")).await;
    assert_eq!(s, StatusCode::OK, "{all}");
    assert!(h["content-type"].to_str().unwrap().starts_with("text/xml"));
    assert_eq!(h["cache-control"], "private, no-cache");
    assert!(all.contains(&format!("<wfs:Name>geohub:{name}</wfs:Name>")) && all.contains(&format!("Sites &amp; wfs {run}")));
    assert!(!all.contains(&table.replace('-', "")), "tables are not feature types");
    let (_, _, own) = get(worker, &format!("/ogc/wfs/{ds}?{caps}")).await;
    assert_eq!(own.matches("<wfs:FeatureType>").count(), 1);
    assert!(own.contains(&format!("/ogc/wfs/{ds}\"")) && own.contains("<ows:LowerCorner>107.15 -6.3<"), "{own}");
    let (s, _, public) = get(&anon, &format!("/ogc/wfs?{caps}")).await;
    assert!(s == StatusCode::OK && !public.contains(&name));

    // ---- anonymous on a private, missing or table dataset: the same request for a login
    for id in [ds.clone(), uuid::Uuid::new_v4().to_string(), table.clone()] {
        let (s, h, body) = get(&anon, &format!("/ogc/wfs/{id}?{caps}")).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{body}");
        assert!(h["www-authenticate"].to_str().unwrap().starts_with("Basic"), "{h:?}");
        assert!(body.contains("ExceptionReport"));
    }

    // ---- an API key as the password; on this route only
    let (s, key) = worker.post("/api/me/api-keys", json!({ "name": format!("wfs-{run}"), "datasets": [ds], "expires_in_days": 1 })).await;
    assert_eq!(s, StatusCode::OK, "{key}");
    let key = key["key"].as_str().unwrap();
    let basic = |path: &str, pw: &str| wfs(anon.http.get(format!("{base}{path}")).basic_auth("anyone", Some(pw)));
    assert_eq!(basic(&format!("/ogc/wfs/{ds}?{caps}"), key).await.0, StatusCode::OK);
    assert_eq!(basic(&format!("/ogc/wfs?{caps}"), "ghk_wrong").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(basic(&format!("/ogc/wfs?{caps}"), "worker-password-1").await.0, StatusCode::UNAUTHORIZED, "not the account password");
    assert_eq!(basic("/api/me", key).await.0, StatusCode::UNAUTHORIZED, "Basic is for WFS only");
    let session = worker.token.as_deref().unwrap();
    assert_eq!(basic(&format!("/ogc/wfs?{caps}"), session).await.0, StatusCode::UNAUTHORIZED, "not the token of a session");
    for read_only in [true, false] {
        let body = json!({ "name": format!("wfs-personal-{read_only}-{run}"), "read_only": read_only, "expires_in_days": 1 });
        let (s, personal) = worker.post("/api/me/api-keys", body).await;
        assert_eq!(s, StatusCode::OK, "{personal}");
        let personal = personal["key"].as_str().unwrap();
        let (s, _, body) = basic(&format!("/ogc/wfs/{ds}?{caps}"), personal).await;
        assert!(s == StatusCode::FORBIDDEN && body.contains("integration key"), "a personal key opens too much: {s} {body}");
        let bearer = anon.http.get(format!("{base}/ogc/wfs/{ds}?{caps}")).bearer_auth(personal);
        assert_eq!(wfs(bearer).await.0, StatusCode::OK, "as a Bearer token it still reads");
    }

    // ---- schema: hidden columns are not named
    let op = |r: &str| format!("/ogc/wfs?service=WFS&version=2.0.0&request={r}&typeNames=geohub:{name}");
    let (s, _, xsd) = get(admin, &op("DescribeFeatureType")).await;
    assert_eq!(s, StatusCode::OK, "{xsd}");
    assert!(xsd.contains("name=\"geom\" type=\"gml:PointPropertyType\"") && xsd.contains("name=\"pop\""), "{xsd}");
    let (_, _, xsd) = get(worker, &op("DescribeFeatureType")).await;
    assert!(xsd.contains("name=\"district\"") && !xsd.contains("name=\"pop\""), "{xsd}");

    // ---- features: policies, hits, paging, bbox, coordinate systems
    let features = op("GetFeature");
    let (s, h, fc) = get(worker, &features).await;
    assert_eq!(s, StatusCode::OK, "{fc}");
    assert_eq!(h["content-type"], "application/gml+xml; version=3.2");
    assert!(fc.contains("numberMatched=\"1\" numberReturned=\"1\"") && fc.contains("<geohub:name>A</geohub:name>"), "{fc}");
    assert!(!fc.contains("Jakarta") && !fc.contains("geohub:pop"), "{fc}");
    assert!(fc.contains("<gml:pos>-6.3 107.15</gml:pos>"), "latitude first by default: {fc}");
    let (_, _, hits) = get(worker, &format!("{features}&resultType=hits")).await;
    assert!(hits.contains("numberMatched=\"1\" numberReturned=\"0\"") && !hits.contains("<wfs:member>"), "{hits}");
    let (_, _, p1) = get(admin, &format!("{features}&count=1&access_token=")).await;
    assert!(p1.contains("numberMatched=\"2\" numberReturned=\"1\" next=\""), "{p1}");
    let next = p1.split("next=\"").nth(1).unwrap().split('"').next().unwrap().replace("&amp;", "&");
    assert!(!next.contains("access_token"), "{next}");
    let (_, _, p2) = get(admin, &next[next.find("/ogc/").unwrap()..]).await;
    assert!(p2.contains("numberReturned=\"1\"") && !p2.contains("next="), "{p2}");
    assert!(format!("{p1}{p2}").contains("<geohub:name>B &lt;&amp;&gt; &quot;C&quot;</geohub:name>"));
    for bbox in ["-6.25,106.7,-6.15,106.9", "106.7,-6.25,106.9,-6.15,EPSG:4326"] {
        let (_, _, r) = get(admin, &format!("{features}&bbox={bbox}&srsName=EPSG:4326")).await;
        assert!(r.contains("numberMatched=\"1\"") && r.contains("<gml:pos>106.8 -6.2</gml:pos>"), "{bbox}: {r}");
    }
    // GDAL sends its box as a filter
    let filter = "<Filter><BBOX><ValueReference>geom</ValueReference><gml:Envelope><gml:lowerCorner>-6.25 106.7</gml:lowerCorner><gml:upperCorner>-6.15 106.9</gml:upperCorner></gml:Envelope></BBOX></Filter>";
    let (_, _, r) = get(admin, &format!("{features}&filter={filter}")).await;
    assert!(r.contains("numberMatched=\"1\"") && r.contains("Jakarta"), "{r}");
    let (_, _, r) = get(worker, &format!("{features}&filter={filter}")).await;
    assert!(r.contains("numberMatched=\"0\""), "a filter only narrows the policy: {r}");
    let (_, _, r) = get(admin, &format!("{features}&propertyName=geohub:pop")).await;
    assert!(r.contains("<geohub:pop>") && !r.contains("<geohub:name>") && !r.contains("<geohub:geom>"), "{r}");

    // ---- one feature; one outside the policy is like one that does not exist
    let (_, all) = admin.get(&format!("/api/assets/{ds}/features")).await;
    let id = |n: &str| {
        let f = all["features"].as_array().unwrap().iter().find(|f| f["properties"]["district"] == n).unwrap();
        format!("{name}.{}", f["id"].as_str().unwrap())
    };
    let by_id = "/ogc/wfs?service=WFS&version=2.0.0&request=GetFeature&storedQuery_id=urn:ogc:def:query:OGC-WFS::GetFeatureById&id=";
    let (s, _, f) = get(worker, &format!("{by_id}{}", id("Cikarang"))).await;
    assert!(s == StatusCode::OK && f.contains(&format!("<geohub:{name} gml:id=\"{}\"", id("Cikarang"))), "{f}");
    assert_eq!(get(worker, &format!("{by_id}{}", id("Jakarta"))).await.0, StatusCode::NOT_FOUND);
    let (_, _, r) = get(worker, &format!("/ogc/wfs?service=WFS&request=GetFeature&resourceId={}", id("Jakarta"))).await;
    assert!(r.contains("numberMatched=\"0\""), "{r}");
    let other = new_dataset(admin, &format!("Other-wfs {run}"), vec![point("Z", "Bekasi", json!(1))]).await;
    let (s, _, _) = get(admin, &features.replace("/ogc/wfs?", &format!("/ogc/wfs/{other}?"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "a dataset service has one dataset");

    // ---- what is not supported is refused, not ignored
    for (extra, code) in [
        ("&filter=<Filter><PropertyIsNull/></Filter>", "OptionNotSupported"),
        ("&filter=<Filter/>&bbox=1,2,3,4", "InvalidParameterValue"),
        ("&sortBy=name", "OptionNotSupported"),
        ("&bbox=1,2,3", "InvalidParameterValue"),
        ("&srsName=EPSG:1", "InvalidParameterValue"),
        ("&propertyName=nope", "InvalidParameterValue"),
        ("&outputFormat=application/json", "InvalidParameterValue"),
    ] {
        let (s, _, r) = get(admin, &format!("{features}{extra}")).await;
        assert!(s == StatusCode::BAD_REQUEST && r.contains(code), "{extra}: {s} {r}");
    }
    let (s, _, r) = get(admin, "/ogc/wfs?service=WFS&request=Transaction").await;
    assert!(s == StatusCode::BAD_REQUEST && r.contains("OperationNotSupported"), "{r}");
    let (_, _, r) = get(admin, &format!("/ogc/wfs?{caps}&acceptVersions=1.1.0")).await;
    assert!(r.contains("VersionNegotiationFailed"), "{r}");
    eprintln!("wfs_output OK");
}

#[tokio::test]
async fn rejected_api_keys() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let base = std::env::var("GEOHUB_E2E_URL").unwrap();
    let http = Client::new();
    // Addresses of its own: the other tests share one, and some send wrong keys too.
    let ip = |n: u8| {
        let r = uuid::Uuid::new_v4().into_bytes();
        format!("10.{}.{}.{n}", r[0], r[1])
    };
    let (office, elsewhere) = (ip(1), ip(2));
    let me = |key: &str, ip: &str| http.get(format!("{base}/api/me")).bearer_auth(key).header("x-forwarded-for", ip).send();
    let new_key = |name: String| async move {
        let (s, k) = worker.post("/api/me/api-keys", json!({ "name": name, "read_only": true, "expires_in_days": 1 })).await;
        assert_eq!(s, StatusCode::OK, "{k}");
        (uid(&k), k["key"].as_str().unwrap().to_string())
    };
    let (_, good) = new_key(format!("good-{run}")).await;
    let (old_id, old) = new_key(format!("old-{run}")).await;

    // ---- a key in the URL is refused, also a valid one; the token of a session is not
    for path in ["/api/me", "/ogc/collections", "/ogc/wfs"] {
        let res = http.get(format!("{base}{path}?access_token={good}&request=GetCapabilities")).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{path}");
        assert!(res.text().await.unwrap().contains("Authorization header"), "{path}");
    }
    let session = worker.token.as_deref().unwrap();
    assert_eq!(http.get(format!("{base}/api/me?access_token={session}")).send().await.unwrap().status(), StatusCode::OK);
    assert_eq!(me(&good, &office).await.unwrap().status(), StatusCode::OK);

    // ---- a revoked key: refused, and one audit entry per address however often it is tried
    let (s, _) = worker.call(reqwest::Method::DELETE, &format!("/api/me/api-keys/{old_id}"), None).await;
    assert!(s.is_success());
    for ip in [&office, &office, &office, &elsewhere] {
        assert_eq!(me(&old, ip).await.unwrap().status(), StatusCode::UNAUTHORIZED);
    }
    let (_, profile) = worker.get("/api/me").await;
    let owner = profile["user"]["id"].as_str().or(profile["id"].as_str()).unwrap().to_string();
    let (s, log) = admin.get(&format!("/api/organization/audit?action=apikey.rejected&target={owner}")).await;
    assert_eq!(s, StatusCode::OK, "{log}");
    let entries = log.as_array().unwrap();
    assert_eq!(entries.len(), 2, "{log}");
    assert_eq!((&entries[1]["ip"], &entries[1]["details"]["reason"]), (&json!(office), &json!("revoked")), "{log}");
    assert_eq!(entries[1]["details"]["key_id"], old_id.as_str());
    assert!(!log.to_string().contains(&old), "the key itself is not written down");

    // ---- too many wrong keys: this address waits, but a key that works goes through
    let mut last = StatusCode::OK;
    for _ in 0..21 {
        last = me("ghk_wrong", &office).await.unwrap().status();
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(me(&good, &office).await.unwrap().status(), StatusCode::OK, "a colleague behind the same address");
    assert_eq!(me("ghk_wrong", &elsewhere).await.unwrap().status(), StatusCode::UNAUTHORIZED);
    // On WFS too, where the password of an account counts as a wrong key.
    let wfs_login = http.get(format!("{base}/ogc/wfs?request=GetCapabilities")).basic_auth("x", Some("password"));
    assert_eq!(wfs_login.header("x-forwarded-for", &office).send().await.unwrap().status(), StatusCode::TOO_MANY_REQUESTS);
    eprintln!("rejected_api_keys OK");
}

#[tokio::test]
async fn integration_keys() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let base = std::env::var("GEOHUB_E2E_URL").unwrap();
    let rows = || vec![point("A", "Cikarang", json!(10)), point("B", "Jakarta", json!(50))];
    let shared = new_dataset(admin, &format!("Key shared {run}"), rows()).await;
    let second = new_dataset(admin, &format!("Key second {run}"), rows()).await;
    let public = new_dataset(admin, &format!("Key public {run}"), rows()).await;
    let hidden = new_dataset(admin, &format!("Key hidden {run}"), rows()).await;
    let table = new_table(admin, &format!("Key table {run}")).await;
    let (s, v) = admin.put(&format!("/api/assets/{public}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    for ds in [&shared, &second, &hidden] {
        let (s, v) = admin.put(&format!("/api/assets/{ds}"), json!({ "access": "private" })).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    for ds in [&shared, &second] {
        let body = json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "edit" });
        let (s, v) = admin.put(&format!("/api/assets/{ds}/shares"), body).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let rule = json!({ "name": "Cikarang only", "rule": {
        "principal": { "kind": "team", "id": c.team_id },
        "row_filter": { "op": "eq", "field": "district", "value": "Cikarang" },
        "fields": ["name", "district"]
    }});
    let (s, v) = admin.post(&format!("/api/assets/{shared}/policies"), rule).await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // ---- what a key can be made for
    let make = |body: Value| async move { worker.post("/api/me/api-keys", body).await };
    let many: Vec<_> = (0..51).map(|_| uuid::Uuid::new_v4()).collect();
    for datasets in [json!([]), json!(many), json!([shared, hidden]), json!([table])] {
        let (s, v) = make(json!({ "name": "no", "datasets": datasets })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{datasets}: {v}");
    }
    let (s, v) = make(json!({ "name": "no", "datasets": [shared], "read_only": false })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let name = format!("integration-{run}");
    let (s, made) = make(json!({ "name": name, "datasets": [shared, second, shared], "expires_in_days": 1 })).await;
    assert_eq!(s, StatusCode::OK, "{made}");
    let mut key = Api::new(&base);
    key.token = made["key"].as_str().map(String::from);
    let listed = || async {
        let (_, keys) = worker.get("/api/me/api-keys").await;
        keys.as_array().unwrap().iter().find(|k| k["name"] == name.as_str()).unwrap()["datasets"].clone()
    };
    let titled = |id: &str, title: &str| json!({ "id": id, "title": format!("Key {title} {run}") });
    assert_eq!(listed().await, json!([titled(&second, "second"), titled(&shared, "shared")]));

    // ---- it opens nothing outside /ogc, not even what is public or what its owner may do
    for path in [
        "/api/me".to_string(),
        "/api/me/api-keys".into(),
        "/api/assets".into(),
        format!("/api/assets/{shared}"),
        format!("/api/assets/{shared}/features"),
        format!("/api/assets/{public}"),
        format!("/api/tiles/{shared}/0/0/0"),
        "/api/teams".into(),
        "/api/organization/audit".into(),
    ] {
        let (s, v) = key.get(&path).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{path}: {v}");
    }
    let (s, _) = key.post("/api/assets", json!({ "title": "no", "type": "dataset" })).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // ---- under /ogc: its datasets with the policies of its owner, and no other
    let ids = || async {
        let (s, v) = key.get("/ogc/collections").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v["collections"].as_array().unwrap().iter().map(uid).collect::<Vec<_>>()
    };
    assert_eq!(ids().await, [second.clone(), shared.clone()]);
    let (s, v) = key.get(&format!("/ogc/collections/{shared}/items")).await;
    assert_eq!((s, v["features"].as_array().map(Vec::len)), (StatusCode::OK, Some(1)), "{v}");
    assert!(v["features"][0]["properties"].get("pop").is_none(), "{v}");
    for other in [&public, &hidden, &table] {
        let (s, v) = key.get(&format!("/ogc/collections/{other}/items")).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{v}");
    }
    let (s, _, caps) = wfs(key.req(reqwest::Method::GET, "/ogc/wfs?request=GetCapabilities")).await;
    assert_eq!((s, caps.matches("<wfs:FeatureType>").count()), (StatusCode::OK, 2), "{caps}");

    // ---- the list gives no rights: gone with those of the owner, and with the dataset
    let (s, v) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{shared}/shares/team/{}", c.team_id), None).await;
    assert!(s.is_success(), "{v}");
    assert_eq!(ids().await, std::slice::from_ref(&second));
    assert_eq!(key.get(&format!("/ogc/collections/{shared}")).await.0, StatusCode::NOT_FOUND);
    let lost = listed().await;
    assert!(lost.as_array().unwrap().contains(&json!({ "id": shared, "title": null })), "{lost}");
    for ds in [&shared, &second] {
        let (s, v) = admin.call(reqwest::Method::DELETE, &format!("/api/assets/{ds}"), None).await;
        assert!(s.is_success(), "{v}");
    }
    assert!(ids().await.is_empty(), "a key without datasets does not turn into one for everything");
    assert_eq!(listed().await, json!([]));
    assert_eq!(key.get("/api/me").await.0, StatusCode::FORBIDDEN);
    eprintln!("integration_keys OK");
}

// ======================================================================== file import

fn fixture(name: &str) -> Vec<u8> {
    let path = format!("{}/../ingest/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// Creates an upload slot and PUTs `body` to it; `None` when storage is not configured.
async fn upload_file(api: &Api, filename: &str, body: Vec<u8>) -> Option<String> {
    let (s, slot) = api.post("/api/imports/files", json!({ "filename": filename, "size": body.len() })).await;
    if s == StatusCode::SERVICE_UNAVAILABLE {
        return None;
    }
    assert_eq!(s, StatusCode::OK, "slot for {filename}: {slot}");
    let mut put = Client::new().put(slot["upload_url"].as_str().unwrap());
    for (k, v) in slot["headers"].as_object().unwrap() {
        put = put.header(k.as_str(), v.as_str().unwrap());
    }
    let res = put.body(body).send().await.unwrap();
    assert!(res.status().is_success(), "presigned PUT of {filename}: {}", res.status());
    Some(uid(&slot))
}

/// Polls an upload until its job is `ok` or `error`.
async fn wait_file(api: &Api, id: &str) -> Value {
    for _ in 0..600 {
        let (s, r) = api.get(&format!("/api/imports/files/{id}")).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        if r["status"] == "ok" || r["status"] == "error" {
            return r;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    panic!("file import {id} did not finish");
}

/// Runs inspect on an upload and returns its finished row.
async fn inspect_file(api: &Api, id: &str, body: Value) -> Value {
    let (s, r) = api.post(&format!("/api/imports/files/{id}/inspect"), body).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    assert_eq!(r["status"], "queued");
    wait_file(api, id).await
}

/// Runs an import on an upload and returns its finished row.
async fn import_file(api: &Api, id: &str, body: Value) -> Value {
    let (s, r) = api.post(&format!("/api/imports/files/{id}/import"), body).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let done = wait_file(api, id).await;
    assert_eq!(done["job"], "import", "{done}");
    done
}

/// A zip whose only entry climbs out of the extraction folder.
fn zip_slip() -> Vec<u8> {
    use std::io::Write;
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    w.start_file("../../evil.shp", opts).unwrap();
    w.write_all(b"not a shapefile").unwrap();
    w.finish().unwrap().into_inner()
}

#[tokio::test]
async fn file_import() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let (admin, run) = (&c.admin, &c.run);

    // An extension outside the list is refused before upload.
    let (s, r) = admin.post("/api/imports/files", json!({ "filename": "x.exe", "size": 10 })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");

    // ---- zipped Shapefile in UTM, under a Unicode and spaced filename
    let filename = "Jalan Lokal – 2026.zip";
    let Some(roads) = upload_file(admin, filename, fixture("roads_utm.zip")).await else {
        eprintln!("storage not configured; skipping file import checks");
        return;
    };
    // Importing before inspect has succeeded is refused.
    let line_import = json!({ "layer": "roads", "geometry": { "mode": "native" }, "family": "line", "title": format!("Jalan {run}"), "access": "private" });
    let (s, r) = admin.post(&format!("/api/imports/files/{roads}/import"), line_import.clone()).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    let done = inspect_file(admin, &roads, json!({})).await;
    assert_eq!(done["status"], "ok", "{done}");
    assert_eq!(done["filename"], filename);
    let layers = done["inspect"]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 1, "{done}");
    assert_eq!(layers[0]["name"], "roads");
    assert_eq!(layers[0]["crs"]["epsg"], 32748);

    // Only the uploader sees or acts on an upload.
    let (s, _) = c.worker.get(&format!("/api/imports/files/{roads}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = c.worker.post(&format!("/api/imports/files/{roads}/inspect"), json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = c.worker.post(&format!("/api/imports/files/{roads}/import"), line_import.clone()).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let done = import_file(admin, &roads, line_import.clone()).await;
    assert_eq!(done["status"], "ok", "{done}");
    assert_eq!(done["result"]["added"], 3, "{done}");
    let ds = done["result"]["dataset_id"].as_str().unwrap().to_string();
    let (s, detail) = admin.get(&format!("/api/assets/{ds}")).await;
    assert_eq!(s, StatusCode::OK, "{detail}");
    assert_eq!(detail["feature_count"], 3);
    assert_eq!(detail["title"], format!("Jalan {run}"));
    assert_eq!(detail["config"]["geometry_type"], "MultiLineString", "{detail}");
    let schema = detail["config"]["schema"].as_array().unwrap();
    assert!(schema.iter().any(|f| f["name"] == "nama"), "{detail}");
    let (_, fc) = admin.get(&format!("/api/assets/{ds}/features")).await;
    let fid = fc["features"][0]["id"].as_str().unwrap().to_string();
    assert!(fc["features"][0]["geometry"]["coordinates"][0][0][0].as_f64().unwrap() > 100.0, "stored in lon/lat: {fc}");
    let (s, h) = history(admin, &ds, &fid).await;
    assert_eq!(s, StatusCode::OK, "{h}");
    let label = h["versions"][0]["actor_label"].as_str().unwrap_or_default();
    assert!(label.starts_with("Berkas: "), "{h}");
    assert_eq!(h["versions"][0]["actor"]["username"], c.admin_user.as_str(), "{h}");

    // Retry: the same upload imports again.
    let done = import_file(admin, &roads, line_import).await;
    assert_eq!(done["status"], "ok", "{done}");
    let ds_again = done["result"]["dataset_id"].as_str().unwrap().to_string();
    assert_ne!(ds_again, ds);

    // ---- CSV: X/Y columns give points; no geometry gives a table
    let csv = upload_file(admin, "points_xy.csv", fixture("points_xy.csv")).await.unwrap();
    let done = inspect_file(admin, &csv, json!({ "s_srs": "EPSG:4326" })).await;
    assert_eq!(done["status"], "ok", "{done}");
    let csv_layer = done["inspect"]["layers"][0]["name"].as_str().unwrap().to_string();
    let done = import_file(
        admin,
        &csv,
        json!({ "layer": csv_layer, "s_srs": "EPSG:4326", "geometry": { "mode": "xy", "x": "lon", "y": "lat" }, "title": format!("Titik {run}"), "access": "private" }),
    )
    .await;
    assert_eq!(done["status"], "ok", "{done}");
    let ds_points = done["result"]["dataset_id"].as_str().unwrap().to_string();
    let (_, detail) = admin.get(&format!("/api/assets/{ds_points}")).await;
    assert_eq!(detail["config"]["geometry_type"], "Point", "{detail}");
    assert_eq!(detail["feature_count"], 3);
    let done = import_file(
        admin,
        &csv,
        json!({ "layer": csv_layer, "geometry": { "mode": "none" }, "title": format!("Tabel {run}"), "access": "private" }),
    )
    .await;
    assert_eq!(done["status"], "ok", "{done}");
    let ds_table = done["result"]["dataset_id"].as_str().unwrap().to_string();
    let (_, detail) = admin.get(&format!("/api/assets/{ds_table}")).await;
    assert_eq!(detail["config"]["kind"], "table", "{detail}");
    assert_eq!(detail["config"]["geometry_type"], "none", "{detail}");
    assert_eq!(detail["feature_count"], 3);

    // A run that fails in the child leaves nothing behind.
    let failed_title = format!("Gagal{run}");
    let done = import_file(
        admin,
        &csv,
        json!({ "layer": csv_layer, "s_srs": "EPSG:4326", "geometry": { "mode": "xy", "x": "nope", "y": "lat" }, "title": failed_title, "access": "private" }),
    )
    .await;
    assert_eq!(done["status"], "error", "{done}");
    assert!(!done["message"].as_str().unwrap_or_default().is_empty(), "{done}");
    let (_, list) = admin.get(&format!("/api/assets?q={failed_title}")).await;
    assert!(list.as_array().unwrap().is_empty(), "no dataset after a failed run: {list}");

    // ---- KML with mixed families: points only, the line is skipped with a warning
    let kml = upload_file(admin, "places.kml", fixture("places.kml")).await.unwrap();
    let done = inspect_file(admin, &kml, json!({})).await;
    assert_eq!(done["status"], "ok", "{done}");
    let kml_layer = done["inspect"]["layers"][0]["name"].as_str().unwrap().to_string();
    let done = import_file(
        admin,
        &kml,
        json!({ "layer": kml_layer, "geometry": { "mode": "native" }, "family": "point", "title": format!("Tempat {run}"), "access": "private" }),
    )
    .await;
    assert_eq!(done["status"], "ok", "{done}");
    assert_eq!(done["result"]["added"], 2, "{done}");
    let warnings = done["result"]["warnings"].as_array().unwrap();
    assert!(warnings.iter().any(|w| w.as_str().unwrap().contains('1')), "a warning about the skipped line: {done}");
    let ds_kml = done["result"]["dataset_id"].as_str().unwrap().to_string();

    // ---- a zip-slip archive fails at inspect
    let evil = upload_file(admin, "evil.zip", zip_slip()).await.unwrap();
    let done = inspect_file(admin, &evil, json!({})).await;
    assert_eq!(done["status"], "error", "{done}");

    for id in [ds, ds_again, ds_points, ds_table, ds_kml] {
        delete_asset(admin, &id).await;
    }
}

/// A job whose process died (no heartbeat for minutes) is failed, and the upload can be retried.
#[tokio::test]
async fn file_import_stale_job_is_failed() {
    let Ok(db_url) = std::env::var("GEOHUB_E2E_DB_URL") else {
        eprintln!("GEOHUB_E2E_DB_URL not set; skipping");
        return;
    };
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let db = sqlx::PgPool::connect(&db_url).await.expect("connect GEOHUB_E2E_DB_URL");
    let Some(id) = upload_file(&c.admin, "points_xy.csv", fixture("points_xy.csv")).await else {
        eprintln!("storage not configured; skipping");
        return;
    };
    let set = |sql: &'static str| {
        let (db, id) = (db.clone(), id.clone());
        async move { sqlx::query(sql).bind(uuid::Uuid::parse_str(&id).unwrap()).execute(&db).await.unwrap() }
    };
    // A live job holds the upload.
    set("UPDATE file_imports SET job = 'inspect', status = 'running', heartbeat_at = now() WHERE id = $1").await;
    let (s, r) = c.admin.post(&format!("/api/imports/files/{id}/inspect"), json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    // Its process died: the heartbeat stopped minutes ago.
    set("UPDATE file_imports SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1").await;
    let (s, r) = c.admin.get(&format!("/api/imports/files/{id}")).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "error", "{r}");
    assert_eq!(r["message"], "pemrosesan terhenti; coba lagi", "{r}");
    // Retry on the same upload.
    let done = inspect_file(&c.admin, &id, json!({ "s_srs": "EPSG:4326" })).await;
    assert_eq!(done["status"], "ok", "{done}");
}

/// A run that fails after some batches were staged (one row over `GEOHUB_IMPORT_MAX_ROWS`, which
/// the child only finds at its end) creates no dataset and leaves the staging table empty.
#[tokio::test]
async fn file_import_failing_after_staging_leaves_nothing() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    // The stack's limit (docker-compose.yml default).
    let max_rows: usize = std::env::var("GEOHUB_E2E_IMPORT_MAX_ROWS").ok().and_then(|v| v.parse().ok()).unwrap_or(500_000);
    let mut csv = String::with_capacity((max_rows + 1) * 24 + 16);
    csv.push_str("lon,lat\n");
    for i in 0..=max_rows {
        csv.push_str(&format!("106.{:06},-6.2\n", i % 1_000_000));
    }
    let Some(id) = upload_file(&c.admin, "terlalu_banyak.csv", csv.into_bytes()).await else {
        eprintln!("storage not configured; skipping");
        return;
    };
    let done = inspect_file(&c.admin, &id, json!({})).await;
    assert_eq!(done["status"], "ok", "{done}");
    let layer = done["inspect"]["layers"][0]["name"].as_str().unwrap().to_string();
    let title = format!("Terlalu banyak {}", c.run);
    let done = import_file(
        &c.admin,
        &id,
        json!({ "layer": layer, "s_srs": "EPSG:4326", "geometry": { "mode": "xy", "x": "lon", "y": "lat" }, "title": title, "access": "private" }),
    )
    .await;
    assert_eq!(done["status"], "error", "{done}");
    assert!(done["message"].as_str().unwrap_or_default().contains(&max_rows.to_string()), "{done}");
    let (_, list) = c.admin.get(&format!("/api/assets?q={}", title.replace(' ', "%20"))).await;
    assert!(list.as_array().unwrap().is_empty(), "no dataset after a failed run: {list}");
    if let Ok(db_url) = std::env::var("GEOHUB_E2E_DB_URL") {
        let db = sqlx::PgPool::connect(&db_url).await.expect("connect GEOHUB_E2E_DB_URL");
        let (staged,): (i64,) = sqlx::query_as("SELECT count(*) FROM import_staging WHERE run_id = $1")
            .bind(uuid::Uuid::parse_str(&id).unwrap())
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(staged, 0, "staging is emptied after a failed run");
    }
}

// ======================================================================== file export

const EXPORT_FORMATS: [&str; 6] = ["shp", "gpkg", "kml", "csv", "xlsx", "dxf"];

/// A line dataset of three roads: `kelas` x, x, y; `rahasia` is meant to be hidden by policies.
async fn export_roads(api: &Api, run: &str) -> String {
    let road = |nama: &str, kelas: &str, x: f64| {
        json!({ "type": "Feature", "geometry": { "type": "LineString", "coordinates": [[x, -6.2], [x + 0.01, -6.21]] },
                "properties": { "nama": nama, "kelas": kelas, "rahasia": format!("r-{nama}") } })
    };
    new_dataset(
        api,
        &format!("Jalan Ekspor {run}"),
        vec![road("Kenari ä", "x", 106.8), road("Melati", "x", 106.9), road("Mawar", "y", 107.0)],
    )
    .await
}

/// Requests an export and returns its id.
async fn request_export(api: &Api, ds: &str, format: &str) -> String {
    let (s, r) = api.post(&format!("/api/assets/{ds}/exports"), json!({ "format": format })).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{format}: {r}");
    uid(&r)
}

/// Polls an export until it is `ok` or `error`.
async fn wait_export(api: &Api, id: &str) -> Value {
    for _ in 0..600 {
        let (s, r) = api.get(&format!("/api/exports/{id}")).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        if r["status"] == "ok" || r["status"] == "error" {
            return r;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    panic!("export {id} did not finish");
}

/// The download response, without following its redirect.
async fn download_export(api: &Api, id: &str) -> reqwest::Response {
    let http = Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let mut r = http.get(format!("{}/api/exports/{id}/download", api.base));
    if let Some(t) = &api.token {
        r = r.bearer_auth(t);
    }
    r.send().await.unwrap()
}

/// Downloads a finished export and reads it back with `geohub-ingest inspect`: the first
/// layer's feature count and field names.
async fn read_export(api: &Api, id: &str, format: &str) -> (u64, Vec<String>) {
    let res = download_export(api, id).await;
    assert_eq!(res.status(), StatusCode::FOUND, "{format}");
    let url = res.headers()["location"].to_str().unwrap().to_string();
    let bytes = Client::new().get(&url).send().await.unwrap().error_for_status().unwrap().bytes().await.unwrap();
    let dir = std::env::temp_dir().join(format!("geohub-e2e-export-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = if format == "shp" {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec())).unwrap();
        zip.extract(&dir).unwrap();
        let names: Vec<String> = zip.file_names().map(|n| n.unwrap().into_owned()).collect();
        assert!(names.iter().any(|n| n.ends_with(".shp")) && names.iter().any(|n| n == "fields.txt"), "{names:?}");
        // inspect reads a Shapefile from its folder, as file import does.
        dir.clone()
    } else {
        let p = dir.join(format!("export.{format}"));
        std::fs::write(&p, &bytes).unwrap();
        p
    };
    let out = ingest_inspect(&path);
    assert!(out.status.success(), "{format}: {}", String::from_utf8_lossy(&out.stderr));
    let doc: Value = serde_json::from_slice(&out.stdout).unwrap();
    std::fs::remove_dir_all(&dir).ok();
    let layer = &doc["layers"][0];
    let fields = layer["fields"].as_array().into_iter().flatten().filter_map(|f| f["name"].as_str()).map(str::to_string).collect();
    (layer["count"].as_u64().unwrap_or(0), fields)
}

/// `geohub-ingest inspect <path>`: the workspace's debug build when it exists, else the one in
/// the stack's API container (`GEOHUB_E2E_API_CONTAINER`, default `geohub-api`), after copying
/// the file into its export scratch volume. CI's e2e job builds no host `geohub-ingest`.
/// shortcut: the copies stay in the scratch volume (the image has no shell to remove them); they are a few KB per run.
fn ingest_inspect(path: &std::path::Path) -> std::process::Output {
    let bin = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/debug")
        .join(format!("geohub-ingest{}", std::env::consts::EXE_SUFFIX));
    if bin.is_file() {
        return std::process::Command::new(&bin).arg("inspect").arg(path).output().expect("run geohub-ingest");
    }
    let container = std::env::var("GEOHUB_E2E_API_CONTAINER").unwrap_or_else(|_| "geohub-api".into());
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let target = format!("/var/tmp/geohub-export/e2e-{}{ext}", uuid::Uuid::new_v4().simple());
    let cp = std::process::Command::new("docker").arg("cp").arg(path).arg(format!("{container}:{target}")).output().expect("run docker cp");
    assert!(cp.status.success(), "docker cp: {}", String::from_utf8_lossy(&cp.stderr));
    std::process::Command::new("docker")
        .args(["exec", &container, "/usr/local/bin/geohub-ingest", "inspect", &target])
        .output()
        .expect("run docker exec")
}

#[tokio::test]
async fn export_each_format() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let admin = &c.admin;
    let ds = export_roads(admin, &c.run).await;
    for format in EXPORT_FORMATS {
        let id = request_export(admin, &ds, format).await;
        let done = wait_export(admin, &id).await;
        if done["status"] == "error" && done["message"] == "object storage is not configured" {
            eprintln!("storage not configured; skipping");
            return;
        }
        assert_eq!(done["status"], "ok", "{format}: {done}");
        assert_eq!(done["feature_count"], 3, "{format}: {done}");
        let (count, fields) = read_export(admin, &id, format).await;
        assert_eq!(count, 3, "{format}");
        if matches!(format, "shp" | "gpkg" | "csv" | "xlsx") {
            assert!(fields.iter().any(|f| f == "kelas"), "{format}: {fields:?}");
        }
    }
    // Bad requests.
    let (s, r) = admin.post(&format!("/api/assets/{ds}/exports"), json!({ "format": "geojson" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    let (s, r) = admin.post(&format!("/api/assets/{ds}/exports"), json!({ "format": "gpkg", "crs": "+proj=utm" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    // A UTM GeoPackage.
    let (s, r) = admin.post(&format!("/api/assets/{ds}/exports"), json!({ "format": "gpkg", "crs": "EPSG:32748" })).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    assert_eq!(wait_export(admin, &uid(&r)).await["status"], "ok");

    // A table: no Shapefile or DXF; CSV works.
    let Some(csv) = upload_file(admin, "points_xy.csv", fixture("points_xy.csv")).await else {
        delete_asset(admin, &ds).await;
        return;
    };
    let done = inspect_file(admin, &csv, json!({})).await;
    let layer = done["inspect"]["layers"][0]["name"].as_str().unwrap().to_string();
    let done = import_file(
        admin,
        &csv,
        json!({ "layer": layer, "geometry": { "mode": "none" }, "title": format!("Tabel Ekspor {}", c.run), "access": "private" }),
    )
    .await;
    let table = done["result"]["dataset_id"].as_str().unwrap().to_string();
    for format in ["shp", "dxf"] {
        let (s, r) = admin.post(&format!("/api/assets/{table}/exports"), json!({ "format": format })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{format}: {r}");
    }
    let id = request_export(admin, &table, "csv").await;
    assert_eq!(wait_export(admin, &id).await["status"], "ok");
    assert_eq!(read_export(admin, &id, "csv").await.0, 3);
    for id in [ds, table] {
        delete_asset(admin, &id).await;
    }
}

async fn export_respects_policies(c: &HistoryCtx) {
    let ds = export_roads(&c.admin, &c.run).await;
    let (s, v) = c
        .admin
        .put(&format!("/api/assets/{ds}/shares"), json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, pol) = c
        .admin
        .post(
            &format!("/api/assets/{ds}/policies"),
            json!({ "name": "Kelas x", "rule": { "principal": { "kind": "team", "id": c.team_id },
                    "row_filter": { "op": "eq", "field": "kelas", "value": "x" }, "fields": ["nama", "kelas"] } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    for format in EXPORT_FORMATS {
        let id = request_export(&c.worker, &ds, format).await;
        let done = wait_export(&c.worker, &id).await;
        if done["message"] == "object storage is not configured" {
            break;
        }
        assert_eq!(done["status"], "ok", "{format}: {done}");
        assert_eq!(done["feature_count"], 2, "{format}: the y row is hidden");
        let (count, fields) = read_export(&c.worker, &id, format).await;
        assert_eq!(count, 2, "{format}");
        assert!(!fields.iter().any(|f| f.starts_with("rahasia")), "{format}: {fields:?}");
    }
    delete_asset(&c.admin, &ds).await;
}

async fn export_other_user_404(c: &HistoryCtx) {
    let ds = export_roads(&c.admin, &c.run).await;
    let id = request_export(&c.admin, &ds, "csv").await;
    wait_export(&c.admin, &id).await;
    let (s, _) = c.viewer.get(&format!("/api/exports/{id}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(download_export(&c.viewer, &id).await.status(), StatusCode::NOT_FOUND);
    // A dataset the user cannot read.
    let (s, r) = c.admin.post("/api/assets", json!({ "title": format!("Privat {}", c.run), "type": "dataset", "access": "private", "config": { "kind": "vector", "data": { "type": "FeatureCollection", "features": [] } } })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let private = uid(&r);
    let (s, r) = c.viewer.post(&format!("/api/assets/{private}/exports"), json!({ "format": "csv" })).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{r}");
    for id in [ds, private] {
        delete_asset(&c.admin, &id).await;
    }
}

async fn export_anonymous_401(c: &HistoryCtx) {
    let ds = export_roads(&c.admin, &c.run).await;
    let anon = Api::new(&c.admin.base);
    let (s, _) = anon.post(&format!("/api/assets/{ds}/exports"), json!({ "format": "csv" })).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _) = anon.get(&format!("/api/exports/{}", uuid::Uuid::new_v4())).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    delete_asset(&c.admin, &ds).await;
}

/// Direct database access for the export checks that age or stall rows.
async fn export_db() -> Option<sqlx::PgPool> {
    let Ok(url) = std::env::var("GEOHUB_E2E_DB_URL") else {
        eprintln!("GEOHUB_E2E_DB_URL not set; skipping");
        return None;
    };
    Some(sqlx::PgPool::connect(&url).await.expect("connect GEOHUB_E2E_DB_URL"))
}

async fn set_export(db: &sqlx::PgPool, id: &str, sql: &'static str) {
    sqlx::query(sql).bind(uuid::Uuid::parse_str(id).unwrap()).execute(db).await.unwrap();
}

async fn export_limit_429(c: &HistoryCtx, db: &sqlx::PgPool) {
    let ds = export_roads(&c.admin, &c.run).await;
    let mut ids = Vec::new();
    for _ in 0..3 {
        let id = request_export(&c.worker, &ds, "csv").await;
        wait_export(&c.worker, &id).await;
        // Held active, as if still running.
        set_export(db, &id, "UPDATE file_exports SET status = 'running', heartbeat_at = now() WHERE id = $1").await;
        ids.push(id);
    }
    let (s, r) = c.worker.post(&format!("/api/assets/{ds}/exports"), json!({ "format": "csv" })).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{r}");
    assert_eq!(r["error"]["message"], "tunggu ekspor sebelumnya selesai");
    for id in &ids {
        set_export(db, id, "UPDATE file_exports SET status = 'error' WHERE id = $1").await;
    }
    delete_asset(&c.admin, &ds).await;
}

async fn download_refused_after_policy_change(c: &HistoryCtx) {
    let ds = export_roads(&c.admin, &c.run).await;
    let (s, v) = c
        .admin
        .put(&format!("/api/assets/{ds}/shares"), json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = request_export(&c.worker, &ds, "gpkg").await;
    let done = wait_export(&c.worker, &id).await;
    if done["status"] != "ok" {
        eprintln!("export did not run ({done}); skipping");
        delete_asset(&c.admin, &ds).await;
        return;
    }
    assert_eq!(download_export(&c.worker, &id).await.status(), StatusCode::FOUND);
    let (s, pol) = c
        .admin
        .post(&format!("/api/assets/{ds}/policies"), json!({ "name": "Kelas y", "rule": { "principal": { "kind": "team", "id": c.team_id }, "row_filter": { "op": "eq", "field": "kelas", "value": "y" } } }))
        .await;
    assert_eq!(s, StatusCode::OK, "{pol}");
    let res = download_export(&c.worker, &id).await;
    assert_eq!(res.status(), StatusCode::GONE);
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["error"]["message"], "kebijakan berubah; ekspor ulang");
    delete_asset(&c.admin, &ds).await;
}

async fn export_stale_job_is_failed(c: &HistoryCtx, db: &sqlx::PgPool) {
    let ds = export_roads(&c.admin, &c.run).await;
    let id = request_export(&c.admin, &ds, "csv").await;
    wait_export(&c.admin, &id).await;
    // Its process died: running, with a heartbeat minutes old.
    set_export(db, &id, "UPDATE file_exports SET status = 'running', heartbeat_at = now() - interval '10 minutes' WHERE id = $1").await;
    let (s, r) = c.admin.get(&format!("/api/exports/{id}")).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "error", "{r}");
    assert_eq!(r["message"], "pemrosesan terhenti; coba lagi");
    delete_asset(&c.admin, &ds).await;
}

/// An export older than a day is gone for its owner; hourly housekeeping deletes its row and file.
async fn export_housekeeping_removes_old(c: &HistoryCtx, db: &sqlx::PgPool) {
    let ds = export_roads(&c.admin, &c.run).await;
    let id = request_export(&c.admin, &ds, "csv").await;
    wait_export(&c.admin, &id).await;
    set_export(db, &id, "UPDATE file_exports SET created_at = now() - interval '25 hours' WHERE id = $1").await;
    let (s, _) = c.admin.get(&format!("/api/exports/{id}")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(download_export(&c.admin, &id).await.status(), StatusCode::NOT_FOUND);
    delete_asset(&c.admin, &ds).await;
}

/// The export, raster and field deployment checks share one context: each context logs in three users, and
/// the login rate limit is per IP.
#[tokio::test]
async fn file_export_access() {
    let Some(c) = history_ctx().await else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    export_respects_policies(&c).await;
    export_other_user_404(&c).await;
    export_anonymous_401(&c).await;
    download_refused_after_policy_change(&c).await;
    raster_cog_flow(&c).await;
    model_flow(&c).await;
    field_deployments(&c).await;
    form_publishing(&c).await;
    form_and_its_dataset(&c).await;
    form_bindings(&c).await;
    attachment_retry(&c).await;
    let Some(db) = export_db().await else { return };
    form_publish_is_one_transaction(&c, &db).await;
    export_limit_429(&c, &db).await;
    export_stale_job_is_failed(&c, &db).await;
    export_housekeeping_removes_old(&c, &db).await;
}

/// A GeoTIFF becomes a COG in EPSG:3857 that range requests read, under the asset's access.
async fn raster_cog_flow(c: &HistoryCtx) {
    let admin = &c.admin;
    let tif = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/utm48s-64.tif")).unwrap();
    let (s, a) = admin.post("/api/assets", json!({ "title": format!("Raster {}", c.run), "type": "raster", "access": "private" })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let id = uid(&a);
    // Not processed yet: nothing to serve, and nothing to process.
    let (s, _) = admin.post(&format!("/api/assets/{id}/raster"), json!({})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, slot) = admin
        .post(&format!("/api/assets/{id}/upload"), json!({ "filename": "ortho.tif", "content_type": "image/tiff", "size": tif.len() }))
        .await;
    if s == StatusCode::SERVICE_UNAVAILABLE {
        eprintln!("storage not configured; skipping");
        return;
    }
    assert_eq!(s, StatusCode::OK, "{slot}");
    let res = Client::new().put(slot["upload_url"].as_str().unwrap()).header("content-type", "image/tiff").body(tif).send().await.unwrap();
    assert!(res.status().is_success(), "presigned PUT: {}", res.status());
    let (s, r) = admin
        .post(
            &format!("/api/assets/{id}/upload/complete"),
            json!({ "key": slot["key"], "content_type": "image/tiff", "filename": "ortho.tif" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, _) = admin.get(&format!("/api/assets/{id}/raster/cog")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "an unprocessed upload is not served");

    let (s, r) = admin.post(&format!("/api/assets/{id}/raster"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let mut raster = Value::Null;
    for _ in 0..300 {
        let (_, a) = admin.get(&format!("/api/assets/{id}")).await;
        raster = a["config"]["raster"].clone();
        if raster["status"] != "processing" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert_eq!(raster["status"], "ready", "{raster}");
    assert!(raster["width"].as_u64().unwrap() > 0);
    assert_eq!(raster["source_epsg"], 32748);

    // A range of the COG: a TIFF header, 206 with Content-Range.
    let res = admin.req(reqwest::Method::GET, &format!("/api/assets/{id}/raster/cog")).header("range", "bytes=0-7").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert!(res.headers().get("content-range").unwrap().to_str().unwrap().starts_with("bytes 0-7/"));
    let head = res.bytes().await.unwrap();
    assert!(head.starts_with(b"II") || head.starts_with(b"MM"), "{head:?}");

    // Access follows the asset: the viewer has none while it is private, anonymous neither.
    let (s, _) = c.viewer.get(&format!("/api/assets/{id}/raster/cog")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let anon = Api::new(&admin.base);
    let (s, _) = anon.get(&format!("/api/assets/{id}/raster/cog")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, r) = admin.call(reqwest::Method::PATCH, &format!("/api/assets/{id}"), Some(json!({ "access": "org" }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let res =
        c.viewer.req(reqwest::Method::GET, &format!("/api/assets/{id}/raster/cog")).header("range", "bytes=0-7").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);

    // A file that is not a raster ends in `error`, not a hung `processing`.
    let (s, a) = admin.post("/api/assets", json!({ "title": format!("Bukan raster {}", c.run), "type": "raster" })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let bad = uid(&a);
    let (_, slot) =
        admin.post(&format!("/api/assets/{bad}/upload"), json!({ "filename": "x.tif", "content_type": "image/tiff", "size": 17 })).await;
    Client::new()
        .put(slot["upload_url"].as_str().unwrap())
        .header("content-type", "image/tiff")
        .body("not a tiff at all")
        .send()
        .await
        .unwrap();
    admin
        .post(
            &format!("/api/assets/{bad}/upload/complete"),
            json!({ "key": slot["key"], "content_type": "image/tiff", "filename": "x.tif" }),
        )
        .await;
    let (s, _) = admin.post(&format!("/api/assets/{bad}/raster"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let mut raster = Value::Null;
    for _ in 0..300 {
        let (_, a) = admin.get(&format!("/api/assets/{bad}")).await;
        raster = a["config"]["raster"].clone();
        if raster["status"] != "processing" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert_eq!(raster["status"], "error", "{raster}");
    for a in [&id, &bad] {
        admin.call(reqwest::Method::DELETE, &format!("/api/assets/{a}"), None).await;
    }
}

/// Uploads `body` as the file of the asset and starts `/model`; the outcome in `config.model`.
async fn upload_model(api: &Api, id: &str, body: Vec<u8>) -> Value {
    let (s, slot) = api
        .post(&format!("/api/assets/{id}/upload"), json!({ "filename": "m.zip", "content_type": "application/zip", "size": body.len() }))
        .await;
    assert_eq!(s, StatusCode::OK, "{slot}");
    let res =
        Client::new().put(slot["upload_url"].as_str().unwrap()).header("content-type", "application/zip").body(body).send().await.unwrap();
    assert!(res.status().is_success(), "presigned PUT: {}", res.status());
    let done = json!({ "key": slot["key"], "content_type": "application/zip", "filename": "m.zip" });
    let (s, r) = api.post(&format!("/api/assets/{id}/upload/complete"), done).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, _) = api.get(&format!("/api/assets/{id}/model/tileset.json")).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "an upload that is not read yet is not served");
    let (s, r) = api.post(&format!("/api/assets/{id}/model"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    for _ in 0..300 {
        let (_, a) = api.get(&format!("/api/assets/{id}")).await;
        if a["config"]["model"]["status"] != "processing" {
            return a["config"]["model"].clone();
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    panic!("the model is still processing");
}

/// A 3D Tiles archive is served file by file, under the asset's access.
async fn model_flow(c: &HistoryCtx) {
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod};

    let admin = &c.admin;
    let tileset = r#"{"asset":{"version":"1.1"},"geometricError":10,"root":{"geometricError":0,"refine":"ADD",
        "boundingVolume":{"region":[1.8703,-0.1102,1.8704,-0.1101,20,60]},"content":{"uri":"data/a b.glb"}}}"#;
    let zipped = |files: &[(&str, &[u8], CompressionMethod)]| {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, body, method) in files {
            w.start_file(*name, SimpleFileOptions::default().compression_method(*method)).unwrap();
            w.write_all(body).unwrap();
        }
        w.finish().unwrap().into_inner()
    };
    let (s, a) = admin.post("/api/assets", json!({ "title": format!("Model {}", c.run), "type": "model", "access": "private" })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let id = uid(&a);
    let (s, _) = admin.post(&format!("/api/assets/{id}/model"), json!({})).await;
    if s == StatusCode::SERVICE_UNAVAILABLE {
        eprintln!("storage not configured; skipping");
        return;
    }
    assert_eq!(s, StatusCode::BAD_REQUEST, "nothing uploaded yet");

    let glb = b"glTF not really a model";
    let model = upload_model(
        admin,
        &id,
        zipped(&[
            ("kawasan/tileset.json", tileset.as_bytes(), CompressionMethod::Deflated),
            ("kawasan/data/a b.glb", glb, CompressionMethod::Stored),
            ("kawasan/halaman.html", b"<script>alert(1)</script>", CompressionMethod::Stored),
        ]),
    )
    .await;
    assert_eq!(model["status"], "ready", "{model}");
    assert_eq!(model["files"], 3);
    assert_eq!(model["heights"], json!([20.0, 60.0]));
    let (_, a) = admin.get(&format!("/api/assets/{id}")).await;
    assert!(a["config"]["model"]["bounds"][0].as_f64().is_some_and(|w| (w - 107.16).abs() < 0.01), "{a}");

    // A file the archive holds as it is.
    let url = format!("/api/assets/{id}/model/data/a%20b.glb");
    let res = admin.req(reqwest::Method::GET, &url).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["content-type"], "model/gltf-binary");
    let etag = res.headers()["etag"].clone();
    assert_eq!(res.bytes().await.unwrap().as_ref(), glb);
    let res = admin.req(reqwest::Method::GET, &url).header("if-none-match", etag).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_MODIFIED);

    // One the archive compressed is passed on as gzip: header, the deflate data, checksum and size.
    let res = admin.req(reqwest::Method::GET, &format!("/api/assets/{id}/model/tileset.json")).send().await.unwrap();
    assert_eq!(res.headers()["content-encoding"], "gzip");
    let gz = res.bytes().await.unwrap();
    assert!(gz.starts_with(&[0x1f, 0x8b, 8]));
    assert!(gz.ends_with(&(tileset.len() as u32).to_le_bytes()));

    // Never a page a browser would run.
    let res = admin.req(reqwest::Method::GET, &format!("/api/assets/{id}/model/halaman.html")).send().await.unwrap();
    assert_eq!(res.headers()["content-type"], "application/octet-stream");
    assert_eq!(res.headers()["x-content-type-options"], "nosniff");
    let (s, _) = admin.get(&format!("/api/assets/{id}/model/data/none.glb")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Access follows the asset.
    let anon = Api::new(&admin.base);
    for api in [&c.viewer, &anon] {
        let (s, _) = api.get(&url).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
        let (s, _) = api.post(&format!("/api/assets/{id}/model"), json!({})).await;
        assert!(s.is_client_error(), "{s}");
    }
    let (s, r) = admin.call(reqwest::Method::PATCH, &format!("/api/assets/{id}"), Some(json!({ "access": "org" }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let res = c.viewer.req(reqwest::Method::GET, &url).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Replacing the archive drops what was known about the old one; a bad one ends in `error`.
    let model = upload_model(admin, &id, zipped(&[("a.glb", glb, CompressionMethod::Stored)])).await;
    assert_eq!(model["status"], "error", "{model}");
    assert!(model["message"].as_str().unwrap().contains("tileset.json"), "{model}");
    let (s, _) = admin.get(&url).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let model = upload_model(admin, &id, b"not a zip at all".to_vec()).await;
    assert_eq!(model["status"], "error", "{model}");
    admin.call(reqwest::Method::DELETE, &format!("/api/assets/{id}"), None).await;
}

// ---------------------------------------------------------------- two-step verification

/// POST that waits out the shared login rate limit (the sign-in calls count per IP).
async fn post_retry(api: &Api, path: &str, body: Value) -> (StatusCode, Value) {
    for _ in 0..25 {
        let (s, v) = api.post(path, body.clone()).await;
        if s != StatusCode::TOO_MANY_REQUESTS {
            return (s, v);
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    panic!("{path}: still rate limited after retries");
}

fn base32_decode(s: &str) -> Vec<u8> {
    let (mut out, mut buf, mut bits) = (Vec::new(), 0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'2'..=b'7' => c - b'2' + 26,
            _ => continue,
        };
        buf = (buf << 5) | v as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    out
}

/// The 6-digit code of `step` (30-second windows since the epoch), as an authenticator app computes it.
fn totp_code(secret: &[u8], step: i64) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(secret).unwrap();
    mac.update(&(step as u64).to_be_bytes());
    let h = mac.finalize().into_bytes();
    let o = (h[19] & 0xf) as usize;
    let n = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]);
    format!("{:06}", n % 1_000_000)
}

fn now_step() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64 / 30
}

#[tokio::test]
async fn mfa_flow() {
    let Ok(base) = std::env::var("GEOHUB_E2E_URL") else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let admin_user = std::env::var("GEOHUB_E2E_ADMIN").unwrap_or_else(|_| "admin".into());
    let admin_pw = std::env::var("GEOHUB_E2E_PASSWORD").expect("GEOHUB_E2E_PASSWORD");
    let run = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut admin = Api::new(&base);
    login_retry(&mut admin, &admin_user, &admin_pw).await;

    let (s, provs) = admin.get("/api/auth/providers").await;
    assert_eq!(s, StatusCode::OK, "{provs}");
    assert!(provs.get("oidc").is_some(), "{provs}");

    let name = format!("mfa{run}");
    let pw = "mfa-password-12345";
    let (s, m) = admin
        .post("/api/organization/members", json!({ "username": name, "email": format!("{name}@test.local"), "display_name": "Two Step", "password": pw, "role": "member" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{m}");
    let user_id = uid(&m);

    let mut user = Api::new(&base);
    login_retry(&mut user, &name, pw).await;
    let (s, st) = user.get("/api/me/mfa").await;
    assert_eq!(s, StatusCode::OK, "{st}");
    if st["available"] != true {
        eprintln!("GEOHUB_SECRETS_KEY not set on the stack; skipping the two-step checks");
        return;
    }
    assert_eq!(st["enabled"], false);

    // Enrollment: the secret is not active until a code from the app proves it.
    let (s, setup) = user.post("/api/me/mfa/setup", json!({})).await;
    assert_eq!(s, StatusCode::OK, "{setup}");
    let secret = base32_decode(setup["secret"].as_str().unwrap());
    assert!(setup["otpauth_url"].as_str().unwrap().starts_with("otpauth://totp/"), "{setup}");
    let (s, _) = user.post("/api/me/mfa/enable", json!({ "code": "000000" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, on) = user.post("/api/me/mfa/enable", json!({ "code": totp_code(&secret, now_step()) })).await;
    assert_eq!(s, StatusCode::OK, "{on}");
    let recovery: Vec<String> = on["recovery_codes"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect();
    assert_eq!(recovery.len(), 10);
    let (s, _) = user.post("/api/me/mfa/setup", json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT, "setup again while on");
    let (_, me) = user.get("/api/me").await;
    assert_eq!(me["mfa_enabled"], true);

    // Sign in: the password alone gives no session.
    let anon = Api::new(&base);
    let (s, step1) = post_retry(&anon, "/api/auth/login", json!({ "username": name, "password": pw })).await;
    assert_eq!(s, StatusCode::OK, "{step1}");
    assert_eq!(step1["mfa_required"], true);
    assert!(step1.get("access_token").is_none(), "{step1}");
    let mfa_token = step1["mfa_token"].as_str().unwrap().to_string();
    let mut probe = Api::new(&base);
    probe.token = Some(mfa_token.clone());
    assert_eq!(probe.get("/api/me").await.0, StatusCode::UNAUTHORIZED, "the step-one token is not an access token");

    let (s, _) = post_retry(&anon, "/api/auth/mfa", json!({ "mfa_token": mfa_token, "code": "000000" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a wrong code");
    // The enrollment used this step; the next one is inside the accepted window.
    let next = totp_code(&secret, now_step() + 1);
    let (s, ok) = post_retry(&anon, "/api/auth/mfa", json!({ "mfa_token": mfa_token, "code": next })).await;
    assert_eq!(s, StatusCode::OK, "{ok}");
    assert_eq!(ok["user"]["username"], name);
    let (s, _) = post_retry(&anon, "/api/auth/mfa", json!({ "mfa_token": mfa_token, "code": next })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a code works once");

    // A recovery code works once too.
    let anon2 = Api::new(&base);
    let (_, step1) = post_retry(&anon2, "/api/auth/login", json!({ "username": name, "password": pw })).await;
    let t2 = step1["mfa_token"].as_str().unwrap().to_string();
    let (s, r) = post_retry(&anon2, "/api/auth/mfa", json!({ "mfa_token": t2, "code": recovery[0].to_uppercase() })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, _) = post_retry(&anon2, "/api/auth/mfa", json!({ "mfa_token": t2, "code": recovery[0] })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a recovery code works once");
    let (_, st) = user.get("/api/me/mfa").await;
    assert_eq!(st["recovery_codes_left"], 9);

    // Turning it off needs the password and a code.
    let (s, _) = user.post("/api/me/mfa/disable", json!({ "password": "wrong-password-1", "code": recovery[1] })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, d) = user.post("/api/me/mfa/disable", json!({ "password": pw, "code": recovery[1] })).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let (s, plain) = post_retry(&anon, "/api/auth/login", json!({ "username": name, "password": pw })).await;
    assert_eq!(s, StatusCode::OK);
    assert!(plain["access_token"].is_string(), "no second step once off: {plain}");

    // An admin can clear it for someone who lost the device.
    let (s, setup) = user.post("/api/me/mfa/setup", json!({})).await;
    assert_eq!(s, StatusCode::OK, "{setup}");
    let secret = base32_decode(setup["secret"].as_str().unwrap());
    let (s, _) = user.post("/api/me/mfa/enable", json!({ "code": totp_code(&secret, now_step()) })).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = admin.patch(&format!("/api/organization/members/{user_id}"), json!({ "reset_mfa": true })).await;
    assert_eq!(s, StatusCode::OK);
    let (s, after) = post_retry(&anon, "/api/auth/login", json!({ "username": name, "password": pw })).await;
    assert_eq!(s, StatusCode::OK);
    assert!(after["access_token"].is_string(), "reset by an admin: {after}");
    let (s, _) = user.get("/api/me").await;
    assert_eq!(s, StatusCode::UNAUTHORIZED, "the reset signs the user out");

    // Members cannot be deleted; deactivate the test user.
    let (s, _) = admin.patch(&format!("/api/organization/members/{user_id}"), json!({ "is_active": false })).await;
    assert_eq!(s, StatusCode::OK);
    eprintln!("mfa_flow OK");
}

/// Single sign-on settings in the admin UI: validation, a secret that never comes back, the effect on
/// the sign-in page, and the way back to the environment.
#[tokio::test]
async fn sso_settings() {
    let Ok(base) = std::env::var("GEOHUB_E2E_URL") else {
        eprintln!("GEOHUB_E2E_URL not set; skipping");
        return;
    };
    let admin_user = std::env::var("GEOHUB_E2E_ADMIN").unwrap_or_else(|_| "admin".into());
    let admin_pw = std::env::var("GEOHUB_E2E_PASSWORD").expect("GEOHUB_E2E_PASSWORD");
    let mut admin = Api::new(&base);
    login_retry(&mut admin, &admin_user, &admin_pw).await;

    let (s, before) = admin.get("/api/organization/sso").await;
    assert_eq!(s, StatusCode::OK, "{before}");
    if before["source"] == "database" {
        eprintln!("single sign-on is already set up here; leaving it alone");
        return;
    }
    if before["secrets_available"] != true || before["redirect_uri"].is_null() {
        eprintln!("needs GEOHUB_SECRETS_KEY and GEOHUB_PUBLIC_URL; skipping");
        return;
    }
    let anon = Api::new(&base);
    assert_eq!(anon.get("/api/organization/sso").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(anon.put("/api/organization/sso", json!({})).await.0, StatusCode::UNAUTHORIZED);

    let good = |extra: Value| {
        let mut b = json!({
            "enabled": true, "issuer": "https://idp.example.invalid/realms/org", "client_id": "geohub",
            "client_secret": "s3cret-value-42", "scopes": "openid email profile", "label": "Akun kantor",
            "provision_org": "", "link_by_email": true
        });
        for (k, v) in extra.as_object().unwrap() {
            b[k] = v.clone();
        }
        b
    };

    // Rejected: no secret the first time, bad issuers, no openid scope, an unknown organization.
    let (s, _) = admin.put("/api/organization/sso", good(json!({ "client_secret": "" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "the first save needs a secret");
    for issuer in ["javascript:alert(1)", "https://user:pw@idp.example.invalid", "https://idp.example.invalid/?x=1", "not a url"] {
        let (s, v) = admin.put("/api/organization/sso", good(json!({ "issuer": issuer }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{issuer}: {v}");
    }
    assert_eq!(admin.put("/api/organization/sso", good(json!({ "scopes": "email profile" }))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(admin.put("/api/organization/sso", good(json!({ "provision_org": "no-such-org" }))).await.0, StatusCode::BAD_REQUEST);

    // Saved: the secret is never returned, and the sign-in page now offers the button.
    let (s, v) = admin.put("/api/organization/sso", good(json!({}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["source"], "database");
    assert_eq!(v["has_secret"], true);
    assert!(!v.to_string().contains("s3cret"), "the client secret must never be returned: {v}");
    let (_, p) = anon.get("/api/auth/providers").await;
    assert_eq!(p["oidc"]["label"], "Akun kantor");

    // Changing something else keeps the stored secret; turning it off hides the button.
    let (s, v) = admin.put("/api/organization/sso", good(json!({ "client_secret": "", "enabled": false, "label": "Lain" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["enabled"], false);
    assert_eq!(v["has_secret"], true);
    let (_, p) = anon.get("/api/auth/providers").await;
    assert!(p["oidc"].is_null(), "a disabled provider is not offered: {p}");

    // The connection test never reaches cloud metadata, whatever the mode.
    let (s, v) = admin.post("/api/organization/sso/test", json!({ "issuer": "http://169.254.169.254/latest" })).await;
    assert!(s == StatusCode::FORBIDDEN || s == StatusCode::BAD_REQUEST, "{s}: {v}");

    // Removing the saved settings goes back to the environment.
    let (s, v) = admin.call(reqwest::Method::DELETE, "/api/organization/sso", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, after) = admin.get("/api/organization/sso").await;
    assert_eq!(after["source"], before["source"], "back to where it was");
    let (_, p) = anon.get("/api/auth/providers").await;
    assert_eq!(p["oidc"].is_null(), before["source"] == "none");
}

// ======================================================================== field deployments

/// A deployment needs a map its author can view, and gives nobody access to that map.
/// Runs from `file_export_access`, which shares its logins.
async fn field_deployments(c: &HistoryCtx) {
    const BAD_MAP: &str = "mapId must be a map you can view";
    let deploy =
        |map: Value| json!({ "title": format!("Deployment {}", c.run), "type": "field", "config": { "version": 1, "mapId": map } });
    let (s, m) =
        c.admin.post("/api/assets", json!({ "title": format!("Field map {}", c.run), "type": "map", "config": { "layers": [] } })).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    let map = uid(&m);
    let ds = new_dataset(&c.admin, &format!("Field data {}", c.run), vec![point("a", "x", json!(1))]).await;

    let (s, d) = c.admin.post("/api/assets", deploy(json!(map))).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let dep = uid(&d);

    // Only a map the caller can view; the reason never tells which check failed.
    for bad in [json!("x"), Value::Null, json!(ds), json!(uuid::Uuid::new_v4())] {
        let (s, e) = c.admin.post("/api/assets", deploy(bad.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}: {e}");
        assert!(e.to_string().contains(BAD_MAP), "{bad}: {e}");
    }
    let (s, e) = c.admin.post("/api/assets", json!({ "title": "no config", "type": "field" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let (s, e) = c.worker.post("/api/assets", deploy(json!(map))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    assert!(e.to_string().contains(BAD_MAP), "{e}");

    // Field needs a sign-in, so a deployment is never public.
    let mut public = deploy(json!(map));
    public["access"] = json!("public");
    let (s, e) = c.admin.post("/api/assets", public).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let (s, e) = c.admin.put(&format!("/api/assets/{dep}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");

    // Sharing a deployment gives no access to its map.
    let share = json!({ "principal_type": "user", "principal_id": c.viewer_id, "permission": "view" });
    let (s, e) = c.admin.put(&format!("/api/assets/{dep}/shares"), share).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    assert_eq!(c.viewer.get(&format!("/api/assets/{dep}")).await.0, StatusCode::OK);
    assert_eq!(c.viewer.get(&format!("/api/assets/{map}")).await.0, StatusCode::NOT_FOUND);
    let (_, seen) = c.viewer.get("/api/assets?type=field&limit=100").await;
    assert!(seen.to_string().contains(&dep), "{seen}");
    let (_, unseen) = c.worker.get("/api/assets?type=field&limit=100").await;
    assert!(!unseen.to_string().contains(&dep), "{unseen}");

    // A changed map is checked; an unchanged one is not, so the rest stays editable once it is gone.
    let (s, e) = c.admin.put(&format!("/api/assets/{dep}"), json!({ "config": { "version": 1, "mapId": ds } })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    delete_asset(&c.admin, &map).await;
    let same = json!({ "title": "Renamed", "config": { "version": 1, "mapId": map } });
    let (s, e) = c.admin.put(&format!("/api/assets/{dep}"), same).await;
    assert_eq!(s, StatusCode::OK, "{e}");

    delete_asset(&c.admin, &dep).await;
    delete_asset(&c.admin, &ds).await;
}

// ======================================================================== forms

fn question(id: &str, kind: &str, column: Value) -> Value {
    json!({ "id": id, "type": kind, "label": format!("Q {id}"), "column": column })
}

async fn new_form(api: &Api, title: &str, dataset: Option<&str>, questions: Value) -> String {
    let (s, f) = api.post("/api/forms", json!({ "title": title, "dataset_id": dataset, "questions": questions })).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    uid(&f)
}

async fn publish_form(api: &Api, form: &str, revision: i64, title: Option<&str>) -> (StatusCode, Value) {
    let dataset = title.map(|t| json!({ "title": t }));
    api.post(&format!("/api/assets/{form}/form/publish"), json!({ "revision": revision, "dataset": dataset })).await
}

async fn save_form(api: &Api, form: &str, revision: i64, questions: Value) -> (StatusCode, Value) {
    api.put(&format!("/api/assets/{form}/form/draft"), json!({ "revision": revision, "questions": questions })).await
}

async fn share(api: &Api, asset: &str, user: &str, permission: &str) {
    let body = json!({ "principal_type": "user", "principal_id": user, "permission": permission });
    let (s, e) = api.put(&format!("/api/assets/{asset}/shares"), body).await;
    assert_eq!(s, StatusCode::OK, "{e}");
}

/// How many datasets have this title.
async fn titled(api: &Api, title: &str) -> usize {
    let (_, l) = api.get(&format!("/api/assets?type=dataset&limit=200&q={}", title.replace(' ', "%20"))).await;
    l.as_array().unwrap().iter().filter(|a| a["title"] == title).count()
}

/// From an empty draft to a dataset, and on to a second version. Runs from `file_export_access`.
async fn form_publishing(c: &HistoryCtx) {
    let title = format!("Laporan {}", c.run);
    let kondisi = json!({ "id": "q_kondisi", "type": "choice", "label": "Kondisi", "required": true, "column": "kondisi",
                          "domain": { "type": "coded", "values": [{ "code": "baik", "label": "Baik" }, { "code": "rusak", "label": "Rusak" }] } });
    let lokasi = json!({ "id": "q_lokasi", "type": "location", "label": "Lokasi", "required": true, "geometry": "LineString" });
    let foto = json!({ "id": "q_foto", "type": "photo", "label": "Foto" });

    // Forms have their own way in, and are never public.
    let (s, e) = c.admin.post("/api/assets", json!({ "title": "x", "type": "form" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let form = new_form(&c.admin, &title, None, json!([])).await;
    let (s, _) = c.admin.put(&format!("/api/assets/{form}"), json!({ "access": "public" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = c.admin.put(&format!("/api/assets/{form}"), json!({ "config": { "a": 1 } })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = c.admin.get(&format!("/api/assets/{form}/features")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a form holds no data");

    let (s, r) = save_form(&c.admin, &form, 1, json!([kondisi, lokasi, foto])).await;
    assert_eq!((s, r["revision"].as_i64()), (StatusCode::OK, Some(2)), "{r}");
    let (s, _) = save_form(&c.admin, &form, 1, json!([])).await;
    assert_eq!(s, StatusCode::CONFLICT, "a draft based on an older one");

    // Viewers do not see drafts, and only managers publish the first time.
    share(&c.admin, &form, &c.viewer_id, "view").await;
    let (s, v) = c.viewer.get(&format!("/api/assets/{form}/form")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v.get("draft").is_none() && v["published"].is_null(), "{v}");
    assert_eq!(save_form(&c.viewer, &form, 2, json!([])).await.0, StatusCode::FORBIDDEN);
    assert_eq!(publish_form(&c.viewer, &form, 2, Some("x")).await.0, StatusCode::FORBIDDEN);
    assert_eq!(c.worker.get(&format!("/api/assets/{form}/form")).await.0, StatusCode::NOT_FOUND);

    let (s, e) = publish_form(&c.admin, &form, 2, None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "the new dataset needs a title: {e}");
    let (s, _) = publish_form(&c.admin, &form, 1, Some(&title)).await;
    assert_eq!(s, StatusCode::CONFLICT, "not the draft that was looked at");
    // Twice at the same time, and once more: one dataset, one version.
    let (a, b) = tokio::join!(publish_form(&c.admin, &form, 2, Some(&title)), publish_form(&c.admin, &form, 2, Some(&title)));
    let again = publish_form(&c.admin, &form, 2, Some(&title)).await;
    for (s, f) in [&a, &b, &again] {
        assert_eq!(*s, StatusCode::OK, "{f}");
        assert_eq!((&f["published"]["version"], &f["dataset_id"]), (&json!(1), &a.1["dataset_id"]), "{f}");
    }
    assert_eq!(titled(&c.admin, &title).await, 1);
    let ds = a.1["dataset_id"].as_str().unwrap().to_string();
    let (_, d) = c.admin.get(&format!("/api/assets/{ds}")).await;
    assert_eq!((&d["access"], &d["config"]["geometry_type"]), (&json!("private"), &json!("LineString")), "{d}");
    assert_eq!(d["config"]["schema"][0]["domain"]["values"][1]["code"], "rusak");
    assert_eq!(d["config"]["schema"].as_array().unwrap().len(), 1, "no column for a photo or the location");
    // The dataset now holds the choices; the form does not repeat them.
    assert!(a.1["published"]["definition"]["questions"][0].get("domain").is_none(), "{}", a.1);

    // The version is for everybody who sees the form; the dataset is not shared along.
    let (_, v) = c.viewer.get(&format!("/api/assets/{form}/form")).await;
    assert_eq!((&v["published"]["version"], &v["dataset_state"], &v["dataset_title"]), (&json!(1), &json!("no_access"), &Value::Null));
    assert_eq!(c.viewer.get(&format!("/api/assets/{ds}")).await.0, StatusCode::NOT_FOUND);

    // Answers go through the sync protocol, also those of an older version.
    let fid = uuid::Uuid::new_v4().to_string();
    let line = json!({ "type": "LineString", "coordinates": [[107.1, -6.3], [107.2, -6.3]] });
    let answer =
        json!([{ "op": "upsert", "id": fid, "geometry": line, "properties": { "kondisi": "baik", "_form_id": form, "_form_version": 1 } }]);

    // Version 2 removes a question and adds one: the old column and its data stay.
    let catatan = question("q_catatan", "longtext", json!("catatan"));
    let (s, r) = save_form(&c.admin, &form, 2, json!([catatan, lokasi])).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, f) = publish_form(&c.admin, &form, 3, None).await;
    assert_eq!((s, &f["published"]["version"]), (StatusCode::OK, &json!(2)), "{f}");
    assert!(schema_field(&c.admin, &ds, "catatan").await.is_some() && schema_field(&c.admin, &ds, "kondisi").await.is_some());
    assert_eq!(push(&c.admin, &ds, answer).await["results"][0]["status"], "ok");
    let (_, fc) = c.admin.get(&format!("/api/assets/{ds}/features")).await;
    assert_eq!(fc["features"][0]["properties"], json!({ "kondisi": "baik", "_form_id": form, "_form_version": 1 }));

    // The id of a removed question only comes back as that question.
    let (s, e) = save_form(&c.admin, &form, 3, json!([question("q_foto", "text", json!("foto")), lokasi])).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    assert!(e.to_string().contains("removed question"), "{e}");
    let (s, _) = save_form(&c.admin, &form, 3, json!([kondisi, foto, lokasi])).await;
    assert_eq!(s, StatusCode::OK);
    let (_, log) = c.admin.get(&format!("/api/organization/audit?target={form}")).await;
    assert!(log.as_array().unwrap().iter().filter(|e| e["action"] == "form.published").count() == 2, "{log}");

    // Without its dataset the form says so, and cannot be published.
    delete_asset(&c.admin, &ds).await;
    let (_, f) = c.admin.get(&format!("/api/assets/{form}/form")).await;
    assert_eq!((&f["dataset_state"], &f["dataset_id"]), (&json!("deleted"), &Value::Null), "{f}");
    assert_eq!(publish_form(&c.admin, &form, 4, Some(&title)).await.0, StatusCode::CONFLICT);
    delete_asset(&c.admin, &form).await;
}

/// A form for a dataset that exists: permissions, renamed and deleted columns, and column policies.
async fn form_and_its_dataset(c: &HistoryCtx) {
    let (_, me) = c.worker.get("/api/me").await;
    let worker_id = me["id"].as_str().or(me["user"]["id"].as_str()).expect("worker id").to_string();
    let schema = json!([
        { "name": "kode", "dataType": "text", "nullable": false },
        { "name": "nama", "dataType": "text" },
        { "name": "rahasia", "dataType": "text" }
    ]);
    let (s, d) = c
        .admin
        .post(
            "/api/assets",
            json!({ "title": format!("Tabel {}", c.run), "type": "dataset", "config": { "geometry_type": "none", "schema": schema } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let ds = uid(&d);
    let mut kode = question("q1", "text", json!("kode"));
    kode["required"] = json!(true);
    let nama = question("q2", "text", json!("nama"));

    // Not visible, only visible, or not a dataset: the same answer.
    let start = |dataset: &str| json!({ "title": "F", "dataset_id": dataset, "questions": [kode, nama] });
    let (_, unseen) = c.worker.post("/api/forms", start(&ds)).await;
    share(&c.admin, &ds, &worker_id, "view").await;
    let (s, viewed) = c.worker.post("/api/forms", start(&ds)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(unseen["error"], viewed["error"]);

    // An editor of the dataset can publish a form for it, but not add columns.
    share(&c.admin, &ds, &worker_id, "edit").await;
    let form = new_form(&c.worker, "F", Some(&ds), json!([nama])).await;
    let (s, e) = publish_form(&c.worker, &form, 1, None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "nothing fills the required column: {e}");
    assert!(e.to_string().contains("kode"), "{e}");
    save_form(&c.worker, &form, 1, json!([kode, nama])).await;
    let (s, f) = publish_form(&c.worker, &form, 2, None).await;
    assert_eq!((s, &f["dataset_state"]), (StatusCode::OK, &json!("ok")), "{f}");
    save_form(&c.worker, &form, 2, json!([kode, nama, question("q3", "date", json!("tgl"))])).await;
    let (s, e) = publish_form(&c.worker, &form, 3, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{e}");
    assert!(schema_field(&c.admin, &ds, "tgl").await.is_none());

    // The forms of a dataset, as far as the caller sees them.
    let (_, l) = c.worker.get(&format!("/api/assets/{ds}/forms")).await;
    assert_eq!(l, json!([{ "id": form, "title": "F", "version": 1 }]));

    // Renaming a column is followed; an open draft with the old name cannot be saved over it.
    let put = |fields: Value, renames: Value, drops: Value| json!({ "fields": fields, "renames": renames, "drops": drops });
    let mut next = schema.clone();
    next[1]["name"] = json!("nama_lengkap");
    let body = put(next.clone(), json!([{ "from": "nama", "to": "nama_lengkap" }]), json!([]));
    let (s, e) = c.admin.put(&format!("/api/assets/{ds}/schema"), body).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (_, f) = c.worker.get(&format!("/api/assets/{form}/form")).await;
    assert_eq!(f["draft"]["questions"][1]["column"], "nama_lengkap");
    assert_eq!(f["published"]["definition"]["questions"][1]["column"], "nama_lengkap");
    assert_eq!(save_form(&c.worker, &form, 3, json!([kode, nama])).await.0, StatusCode::CONFLICT);

    // A deleted column is not quietly added again.
    let body = put(json!([next[0], next[2]]), json!([]), json!(["nama_lengkap"]));
    let (s, e) = c.admin.put(&format!("/api/assets/{ds}/schema"), body).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    share(&c.admin, &form, &c.viewer_id, "view").await;
    let revision = f["revision"].as_i64().unwrap();
    let (s, e) = publish_form(&c.worker, &form, revision, None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    assert!(e.to_string().contains("was deleted"), "{e}");

    // With a column policy, how a record was collected is still stored; hidden columns are not.
    let rule = json!({ "principal": { "kind": "user", "id": worker_id }, "fields": ["kode"], "editable": true });
    let (s, e) = c.admin.post(&format!("/api/assets/{ds}/policies"), json!({ "name": "k", "rule": rule })).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let fid = uuid::Uuid::new_v4().to_string();
    let props =
        json!({ "kode": "a", "rahasia": "x", "_form_id": form, "_form_version": 1, "_gps_accuracy_m": 3.5, "_collected_at": { "no": 1 } });
    let r = push(&c.worker, &ds, json!([{ "op": "upsert", "id": fid, "properties": props }])).await;
    assert_eq!(r["results"][0]["status"], "ok", "{r}");
    let (_, fc) = c.admin.get(&format!("/api/assets/{ds}/features")).await;
    assert_eq!(fc["features"][0]["properties"], json!({ "kode": "a", "_form_id": form, "_form_version": 1, "_gps_accuracy_m": 3.5 }));

    // Deleting the form leaves the dataset and its data.
    delete_asset(&c.admin, &form).await;
    let (_, fc) = c.admin.get(&format!("/api/assets/{ds}/features")).await;
    assert_eq!(fc["features"].as_array().unwrap().len(), 1);
    delete_asset(&c.admin, &ds).await;
}

/// Deployments without a map, and forms bound to the datasets of any deployment.
async fn form_bindings(c: &HistoryCtx) {
    let deploy = |config: Value| json!({ "title": format!("Koleksi {}", c.run), "type": "field", "config": config });
    let targets = |ids: &[&str]| json!({ "version": 1, "targets": ids.iter().map(|i| json!({ "datasetId": i })).collect::<Vec<_>>() });
    let refused = async |api: &Api, config: Value, why: &str| {
        let (s, e) = api.post("/api/assets", deploy(config.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{config}: {e}");
        assert!(e.to_string().contains(why), "{config}: {e}");
    };
    let (_, m) = c.admin.post("/api/assets", json!({ "title": "m", "type": "map", "config": { "layers": [] } })).await;
    let map = uid(&m);
    let parent = new_dataset(&c.admin, &format!("Induk {}", c.run), vec![point("a", "x", json!(1))]).await;
    let child = new_table(&c.admin, &format!("Anak {}", c.run)).await;
    let (s, r) = c
        .admin
        .post(&format!("/api/assets/{parent}/relations"), json!({ "child_id": child, "name": "Anak", "child_key": "induk_id" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");

    // Datasets the author can edit, each once.
    const TARGET: &str = "targets must be datasets you can edit";
    refused(&c.admin, json!({ "version": 1, "mapId": map, "targets": [{ "datasetId": child }] }), "not both").await;
    let gone = uuid::Uuid::new_v4().to_string();
    for bad in [targets(&[]), targets(&[&child, &child]), targets(&[&map]), targets(&[&gone]), targets(&["x"]), json!({ "targets": "x" })] {
        refused(&c.admin, bad, TARGET).await;
    }
    refused(&c.worker, targets(&[&parent]), TARGET).await; // the organization can only view it

    // A table whose key may be empty stands alone; otherwise its parent must be there.
    let (s, d) = c.admin.post("/api/assets", deploy(targets(&[&child]))).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let dep = uid(&d);
    let strict =
        json!({ "fields": [{ "name": "kondisi", "dataType": "text" }, { "name": "induk_id", "dataType": "text", "nullable": false }] });
    let (s, e) = c.admin.put(&format!("/api/assets/{child}/schema"), strict).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    refused(&c.admin, targets(&[&child]), TARGET).await;
    let (s, both) = c.admin.post("/api/assets", deploy(targets(&[&parent, &child]))).await;
    assert_eq!(s, StatusCode::OK, "{both}");

    // A published form, for its own dataset, that the author can see: one message for all of it.
    const BINDING: &str = "formBindings must name published forms";
    let bind = |form: &str, ds: &str| json!({ "version": 1, "mapId": map, "formBindings": { ds: form } });
    let form = new_form(&c.admin, "Form anak", Some(&child), json!([question("q1", "text", json!("kondisi"))])).await;
    refused(&c.admin, bind(&form, &child), BINDING).await; // a draft
    assert_eq!(publish_form(&c.admin, &form, 1, None).await.0, StatusCode::OK);
    refused(&c.admin, bind(&form, &parent), BINDING).await;
    refused(&c.admin, bind(&gone, &child), BINDING).await;
    refused(&c.admin, bind(&map, &child), BINDING).await;
    refused(&c.admin, json!({ "version": 1, "mapId": map, "formBindings": [form] }), BINDING).await;
    let (s, e) = c.admin.post("/api/assets", deploy(bind(&form, &child))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let bound = uid(&e);

    // Once the form is gone the rest stays editable, and the binding can be taken out.
    delete_asset(&c.admin, &form).await;
    let (s, e) = c.admin.put(&format!("/api/assets/{bound}"), json!({ "title": "Baru", "config": bind(&form, &child) })).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (s, e) = c.admin.put(&format!("/api/assets/{bound}"), json!({ "config": { "version": 1, "mapId": map } })).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (s, _) = c.admin.put(&format!("/api/assets/{bound}"), json!({ "config": bind(&form, &child) })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    for id in [&dep, &uid(&both), &bound, &child, &parent, &map] {
        delete_asset(&c.admin, id).await;
    }
}

/// An upload that is sent again after its answer was lost gives one attachment.
async fn attachment_retry(c: &HistoryCtx) {
    let ds = new_dataset(&c.admin, &format!("Lampiran {}", c.run), vec![point("a", "x", json!(1)), point("b", "x", json!(1))]).await;
    let (fid, _) = feature_id(&c.admin, &ds, "a").await;
    let (other, _) = feature_id(&c.admin, &ds, "b").await;
    let path = format!("/api/assets/{ds}/features/{fid}/attachments");
    let id = uuid::Uuid::new_v4().to_string();
    let png = b"\x89PNG\r\n\x1a\nx".to_vec();
    let body = json!({ "id": id, "question_id": "q_ttd", "filename": "ttd.png", "content_type": "image/png", "size": png.len() });
    let (s, first) = c.admin.post(&path, body.clone()).await;
    if s == StatusCode::SERVICE_UNAVAILABLE {
        eprintln!("storage not configured; skipping attachments");
        return delete_asset(&c.admin, &ds).await;
    }
    assert_eq!((s, &first["id"]), (StatusCode::OK, &json!(id)), "{first}");
    let (s, second) = c.admin.post(&path, body.clone()).await;
    assert_eq!((s, &second["id"]), (StatusCode::OK, &json!(id)), "{second}");
    let put = Client::new().put(second["upload_url"].as_str().unwrap()).header("content-type", "image/png").body(png).send().await.unwrap();
    assert!(put.status().is_success(), "{}", put.status());
    let done = format!("/api/attachments/{id}/complete");
    let used = async || c.admin.get("/api/organization").await.1["storage_used_bytes"].as_i64();
    let (s, a) = c.admin.post(&done, json!({})).await;
    assert_eq!((s, &a["question_id"]), (StatusCode::OK, &json!("q_ttd")), "{a}");
    let size = used().await;
    let (s, b) = c.admin.post(&done, json!({})).await;
    assert_eq!((s, &b), (StatusCode::OK, &a));
    assert_eq!(used().await, size, "counted once");
    let (s, again) = c.admin.post(&path, body.clone()).await;
    assert_eq!((s, again), (StatusCode::OK, json!({ "id": id, "status": "ready" })));
    let (_, l) = c.admin.get(&path).await;
    assert_eq!(l.as_array().unwrap().len(), 1, "{l}");

    // On a shared device the next person finishes what the last one started.
    let (_, me) = c.worker.get("/api/me").await;
    share(&c.admin, &ds, me["id"].as_str().or(me["user"]["id"].as_str()).unwrap(), "edit").await;
    let left = json!({ "id": uuid::Uuid::new_v4(), "filename": "b.png", "content_type": "image/png", "size": 9 });
    assert_eq!(c.admin.post(&path, left.clone()).await.0, StatusCode::OK);
    let (s, t) = c.worker.post(&path, left.clone()).await;
    assert_eq!((s, &t["status"]), (StatusCode::OK, &json!("pending")), "{t}");
    let put = Client::new().put(t["upload_url"].as_str().unwrap()).header("content-type", "image/png").body("123456789").send().await;
    assert!(put.unwrap().status().is_success());
    let (s, r) = c.worker.post(&format!("/api/attachments/{}/complete", t["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(c.admin.post(&path, left).await.1["status"], "ready");

    // The id stays with that feature, and clients that send none still work.
    let (s, _) = c.admin.post(&format!("/api/assets/{ds}/features/{other}/attachments"), body).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let plain = json!({ "filename": "a.png", "content_type": "image/png", "size": 10 });
    let (s, p) = c.admin.post(&path, plain.clone()).await;
    assert!(s == StatusCode::OK && p["id"] != json!(id), "{p}");
    let mut bad = plain;
    bad["question_id"] = json!("a b");
    assert_eq!(c.admin.post(&path, bad).await.0, StatusCode::BAD_REQUEST);
    delete_asset(&c.admin, &ds).await;
}

/// The version cannot be stored: the dataset created just before it is not there either.
async fn form_publish_is_one_transaction(c: &HistoryCtx, db: &sqlx::PgPool) {
    let title = format!("Gagal {}", c.run);
    let form = new_form(&c.admin, &title, None, json!([question("q1", "text", json!("a"))])).await;
    let block = "INSERT INTO form_versions (form_id, version, definition) VALUES ($1::uuid, 1, '{\"questions\": []}')";
    sqlx::query(block).bind(&form).execute(db).await.unwrap();
    let (s, e) = publish_form(&c.admin, &form, 1, Some(&title)).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(titled(&c.admin, &title).await, 0);
    let (_, f) = c.admin.get(&format!("/api/assets/{form}/form")).await;
    assert_eq!((&f["dataset_state"], &f["changed"]), (&json!("none"), &json!(true)), "{f}");
    sqlx::query("DELETE FROM form_versions WHERE form_id = $1::uuid").bind(&form).execute(db).await.unwrap();
    let (s, f) = publish_form(&c.admin, &form, 1, Some(&title)).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    delete_asset(&c.admin, f["dataset_id"].as_str().unwrap()).await;
    delete_asset(&c.admin, &form).await;
}

// ======================================================================== spatial analysis

/// Runs an analysis and returns its row once it is `ok` or `error`.
async fn analyse(api: &Api, body: Value) -> Value {
    let (s, r) = api.post("/api/analyses", body).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let id = uid(&r);
    for _ in 0..300 {
        let (s, r) = api.get(&format!("/api/analyses/{id}")).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        if r["status"] == "ok" || r["status"] == "error" {
            return r;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    panic!("analysis {id} did not finish");
}

/// The features of a finished analysis, by their `nama`.
async fn analysed(api: &Api, r: &Value) -> Vec<Value> {
    assert_eq!(r["status"], "ok", "{r}");
    let ds = r["result"]["dataset_id"].as_str().unwrap();
    let (s, fc) = api.get(&format!("/api/assets/{ds}/features")).await;
    assert_eq!(s, StatusCode::OK, "{fc}");
    let mut fs = fc["features"].as_array().unwrap().clone();
    fs.sort_by_key(|f| f["properties"]["nama"].as_str().unwrap_or_default().to_string());
    fs
}

#[tokio::test]
async fn analysis_reads_what_the_caller_may_read() {
    let Some(c) = history_ctx().await else { return };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let feature = |t: &str, coords: Value, props: Value| json!({ "type": "Feature", "geometry": { "type": t, "coordinates": coords }, "properties": props });
    let square = |x: f64| json!([[[x, 0.0], [x + 0.01, 0.0], [x + 0.01, 0.01], [x, 0.01], [x, 0.0]]]);
    let schema =
        |fields: &[(&str, &str)]| -> Value { fields.iter().map(|(n, t)| json!({ "name": n, "dataType": t, "nullable": true })).collect() };
    let make = async |title: &str, geometry: &str, fields: Value, features: Vec<Value>| -> String {
        let config = json!({ "kind": "vector", "geometry_type": geometry, "schema": fields,
                             "data": { "type": "FeatureCollection", "features": features } });
        let body = json!({ "title": format!("{title} {run}"), "type": "dataset", "access": "private", "tags": [], "config": config });
        let (s, r) = admin.post("/api/assets", body).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        uid(&r)
    };
    // Block A holds two lamps and block B one; a fourth lamp is outside both. `jumlah` is taken.
    let blocks = make(
        "Blok",
        "Polygon",
        schema(&[("nama", "text"), ("jumlah", "integer")]),
        vec![
            feature("Polygon", square(107.0), json!({ "nama": "A", "jumlah": 7 })),
            feature("Polygon", square(107.02), json!({ "nama": "B", "jumlah": 8 })),
            feature("Polygon", square(107.04), json!({ "nama": "C", "jumlah": 9 })),
        ],
    )
    .await;
    let lamp = |x: f64, nama: &str, tim: &str, daya: Value| {
        feature("Point", json!([x, 0.005]), json!({ "nama": nama, "tim": tim, "daya": daya, "rahasia": "r" }))
    };
    let lamps = make(
        "Lampu",
        "Point",
        schema(&[("nama", "text"), ("tim", "text"), ("daya", "decimal"), ("rahasia", "text")]),
        vec![
            lamp(107.004, "l1", "utara", json!(100)),
            lamp(107.006, "l2", "selatan", json!(50.5)),
            lamp(107.025, "l3", "utara", json!(null)),
            lamp(107.5, "l4", "utara", json!(70)),
        ],
    )
    .await;
    // Half of the line is in A; the other touches nothing.
    let pipes = make(
        "Pipa",
        "LineString",
        schema(&[("nama", "text")]),
        vec![feature("LineString", json!([[107.005, 0.005], [107.015, 0.005]]), json!({ "nama": "p" }))],
    )
    .await;

    // ---- summary: counts, statistics, and a result field next to the one that has its name
    let summary = json!({ "tool": "summarize", "areas": blocks, "features": lamps, "title": "Ringkasan",
                          "stats": [{ "field": "daya", "op": "sum" }, { "field": "daya", "op": "avg" }] });
    let r = analyse(admin, summary.clone()).await;
    let fs = analysed(admin, &r).await;
    let p = |i: usize, k: &str| fs[i]["properties"][k].clone();
    assert_eq!(fs.len(), 3, "an area without features stays");
    assert_eq!((p(0, "jumlah"), p(0, "jumlah_2"), p(1, "jumlah_2"), p(2, "jumlah_2")), (json!(7), json!(2), json!(1), json!(0)));
    assert_eq!((p(0, "total_daya").as_f64(), p(0, "rata_daya").as_f64()), (Some(150.5), Some(75.25)));
    assert_eq!((p(1, "total_daya").as_f64(), p(1, "rata_daya")), (Some(0.0), Value::Null), "a lamp without a value");

    // ---- the result: private, with its schema and how it was made, which nobody can rewrite
    let ds = r["result"]["dataset_id"].as_str().unwrap();
    let (_, a) = admin.get(&format!("/api/assets/{ds}")).await;
    assert_eq!((&a["access"], &a["config"]["geometry_type"]), (&json!("private"), &json!("MultiPolygon")));
    assert_eq!(a["config"]["schema"].as_array().unwrap().len(), 5, "{a}");
    assert_eq!(a["config"]["analysis"]["settings"]["areas"], json!(blocks));
    let mut config = a["config"].clone();
    config["analysis"] = json!({ "settings": {} });
    let (s, _) = admin.patch(&format!("/api/assets/{ds}"), json!({ "config": config })).await;
    assert_eq!(s, StatusCode::OK);
    let (_, b) = admin.get(&format!("/api/assets/{ds}")).await;
    assert_eq!(a["config"]["analysis"], b["config"]["analysis"]);

    // ---- a line counts with its length inside the area only
    let r = analyse(admin, json!({ "tool": "summarize", "areas": blocks, "features": pipes, "title": "Pipa per blok" })).await;
    let fs = analysed(admin, &r).await;
    let m = fs[0]["properties"]["panjang_m"].as_f64().unwrap();
    assert!((m - 556.6).abs() < 2.0, "0.005 degree at the equator, not {m}");
    assert_eq!(fs[1]["properties"]["jumlah_2"], 0);

    // ---- buffer: metres, attributes kept, or merged where areas overlap
    let r = analyse(admin, json!({ "tool": "buffer", "input": lamps, "distance_m": 150, "title": "Jangkauan" })).await;
    let fs = analysed(admin, &r).await;
    assert_eq!(fs.len(), 4);
    assert_eq!((&fs[0]["properties"]["daya"], fs[0]["properties"]["jarak_m"].as_f64()), (&json!(100), Some(150.0)));
    let area = fs[0]["properties"]["luas_m2"].as_f64().unwrap();
    assert!((area - 70_686.0).abs() < 1_000.0, "a circle of 150 m, not {area}");
    let ring = fs[0]["geometry"]["coordinates"][0][0].as_array().unwrap();
    let east = ring.iter().map(|c| c[0].as_f64().unwrap()).fold(0.0, f64::max);
    assert!(((east - 107.004) * 111_319.5 - 150.0).abs() < 1.5, "150 m to the east, not {east}");
    let r = analyse(admin, json!({ "tool": "buffer", "input": lamps, "distance_m": 150, "dissolve": true, "title": "Gabungan" })).await;
    let mut fs = analysed(admin, &r).await;
    fs.sort_by_key(|f| (f["properties"]["jumlah"].as_i64(), f["properties"]["nama"].to_string()));
    let n: Vec<i64> = fs.iter().map(|f| f["properties"]["jumlah"].as_i64().unwrap()).collect();
    assert_eq!(n, [1, 1, 2], "l1 and l2 are 222 m apart");
    // One lamp in the area: all its attributes. Two: only what both have.
    let p = |i: usize, k: &str| fs[i]["properties"].get(k).cloned();
    assert_eq!((p(1, "nama"), p(1, "tim"), p(1, "daya")), (Some(json!("l4")), Some(json!("utara")), Some(json!(70))));
    assert_eq!((p(2, "nama"), p(2, "daya"), p(2, "rahasia")), (None, None, Some(json!("r"))));
    let a = admin.get(&format!("/api/assets/{}", r["result"]["dataset_id"].as_str().unwrap())).await.1;
    let names: Vec<&str> = a["config"]["schema"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["nama", "tim", "daya", "rahasia", "jarak_m", "jumlah", "luas_m2"]);

    // ---- row and field policies: the worker counts only what the worker may see
    let bad = |v: Value| async { worker.post("/api/analyses", v).await };
    assert_eq!(bad(summary.clone()).await.0, StatusCode::NOT_FOUND, "not shared");
    for d in [&blocks, &lamps] {
        let share = json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" });
        assert_eq!(admin.put(&format!("/api/assets/{d}/shares"), share).await.0, StatusCode::OK);
    }
    let rule = json!({ "name": "utara", "rule": { "principal": { "kind": "team", "id": c.team_id },
        "row_filter": { "op": "eq", "field": "tim", "value": "utara" }, "fields": ["nama", "daya"], "editable": false } });
    assert_eq!(admin.post(&format!("/api/assets/{lamps}/policies"), rule).await.0, StatusCode::OK);
    let r = analyse(worker, summary.clone()).await;
    let fs = analysed(worker, &r).await;
    assert_eq!((&fs[0]["properties"]["jumlah_2"], fs[0]["properties"]["total_daya"].as_f64()), (&json!(1), Some(100.0)));
    let r = analyse(worker, json!({ "tool": "buffer", "input": lamps, "distance_m": 10, "title": "Punya petugas" })).await;
    let fs = analysed(worker, &r).await;
    assert_eq!(fs.len(), 3, "only the rows of utara");
    assert!(fs.iter().all(|f| f["properties"].get("rahasia").is_none() && f["properties"].get("tim").is_none()));
    let r2 =
        analyse(worker, json!({ "tool": "buffer", "input": lamps, "distance_m": 10, "dissolve": true, "title": "Gabungan petugas" })).await;
    let fs = analysed(worker, &r2).await;
    assert!(fs.iter().all(|f| f["properties"].get("rahasia").is_none() && f["properties"].get("tim").is_none()), "{fs:?}");
    let hidden =
        json!({ "tool": "summarize", "areas": blocks, "features": lamps, "title": "x", "stats": [{ "field": "rahasia", "op": "max" }] });
    let (s, e) = bad(hidden).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(e["error"]["message"].as_str().unwrap().contains("tidak ditemukan"), "a hidden field looks unknown: {e}");
    let (s, _) = admin.get(&format!("/api/analyses/{}", r["id"].as_str().unwrap())).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "a job belongs to who started it");

    // ---- refused before or by the job, without leaving a dataset
    let viewer = c.viewer.post("/api/analyses", json!({ "tool": "buffer", "input": lamps, "distance_m": 10, "title": "x" })).await;
    assert_eq!(viewer.0, StatusCode::FORBIDDEN);
    let (s, _) = admin.post("/api/analyses", json!({ "tool": "buffer", "input": lamps, "distance_m": 0, "title": "x" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let r = analyse(admin, json!({ "tool": "summarize", "areas": lamps, "features": blocks, "title": format!("Gagal{run}") })).await;
    assert_eq!(r["status"], "error", "{r}");
    assert!(r["message"].as_str().unwrap().contains("poligon"), "{r}");
    let (_, left) = admin.get(&format!("/api/assets?q=Gagal{run}")).await;
    assert_eq!(left.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn analysis_overlays_and_joins() {
    let Some(c) = history_ctx().await else { return };
    let (admin, worker, run) = (&c.admin, &c.worker, &c.run);
    let feature = |t: &str, coords: Value, props: Value| json!({ "type": "Feature", "geometry": { "type": t, "coordinates": coords }, "properties": props });
    let rect = |x0: f64, x1: f64| json!([[[x0, 0.0], [x1, 0.0], [x1, 0.01], [x0, 0.01], [x0, 0.0]]]);
    let make = async |title: &str, geometry: &str, fields: &[(&str, &str)], features: Vec<Value>| -> String {
        let schema: Value = fields.iter().map(|(n, t)| json!({ "name": n, "dataType": t, "nullable": true })).collect();
        let config = json!({ "kind": "vector", "geometry_type": geometry, "schema": schema,
                             "data": { "type": "FeatureCollection", "features": features } });
        let body = json!({ "title": format!("{title} {run}"), "type": "dataset", "access": "private", "tags": [], "config": config });
        let (s, r) = admin.post("/api/assets", body).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        uid(&r)
    };
    // Two zones side by side, and parcels: one inside zona A, one across both (three quarters in
    // B), one outside.
    let zones = make(
        "Zona",
        "Polygon",
        &[("nama", "text"), ("kelas", "text")],
        vec![
            feature("Polygon", rect(107.0, 107.01), json!({ "nama": "A", "kelas": "industri" })),
            feature("Polygon", rect(107.01, 107.02), json!({ "nama": "B", "kelas": "hunian" })),
        ],
    )
    .await;
    let parcels = make(
        "Persil",
        "Polygon",
        &[("nama", "text"), ("pemilik", "text"), ("luas", "decimal")],
        vec![
            feature("Polygon", rect(107.002, 107.004), json!({ "nama": "p1", "pemilik": "x", "luas": 10 })),
            feature("Polygon", rect(107.009, 107.013), json!({ "nama": "p2", "pemilik": "x", "luas": 5.5 })),
            feature("Polygon", rect(107.03, 107.04), json!({ "nama": "p3", "pemilik": "y", "luas": 1 })),
        ],
    )
    .await;
    let points = make(
        "Titik",
        "Point",
        &[("nama", "text")],
        vec![
            feature("Point", json!([107.005, 0.005]), json!({ "nama": "t1" })),
            feature("Point", json!([107.0215, 0.005]), json!({ "nama": "t2" })),
            feature("Point", json!([107.2, 0.005]), json!({ "nama": "t3" })),
        ],
    )
    .await;
    let lines = make(
        "Pipa",
        "LineString",
        &[("nama", "text")],
        vec![
            feature("LineString", json!([[107.005, 0.005], [107.015, 0.005]]), json!({ "nama": "l1" })),
            feature("LineString", json!([[107.015, 0.005], [107.03, 0.005]]), json!({ "nama": "l2" })),
        ],
    )
    .await;
    let xs = |f: &Value| -> (f64, f64) {
        fn walk(v: &Value, out: &mut Vec<f64>) {
            let a = v.as_array().unwrap();
            if a[0].is_number() {
                out.push(a[0].as_f64().unwrap());
            } else {
                a.iter().for_each(|v| walk(v, out));
            }
        }
        let mut out = vec![];
        walk(&f["geometry"]["coordinates"], &mut out);
        (out.iter().copied().fold(f64::MAX, f64::min), out.iter().copied().fold(f64::MIN, f64::max))
    };
    let near = |a: (f64, f64), b: (f64, f64)| assert!((a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6, "{a:?} is not {b:?}");
    let kind = async |r: &Value| -> Value {
        admin.get(&format!("/api/assets/{}", r["result"]["dataset_id"].as_str().unwrap())).await.1["config"]["geometry_type"].clone()
    };

    // ---- clip: cut at the outer edge of the zones, not between them; attributes stay
    let r = analyse(admin, json!({ "tool": "clip", "input": lines, "areas": zones, "title": "Clip" })).await;
    let fs = analysed(admin, &r).await;
    assert_eq!((fs.len(), kind(&r).await), (2, json!("MultiLineString")));
    near(xs(&fs[0]), (107.005, 107.015));
    near(xs(&fs[1]), (107.015, 107.02));
    let m = fs[1]["properties"]["panjang_m"].as_f64().unwrap();
    assert!((m - 556.6).abs() < 1.0 && fs[1]["properties"]["nama"] == "l2", "the length of the part inside, not {m}");
    let r = analyse(admin, json!({ "tool": "clip", "input": points, "areas": zones, "title": "Clip titik" })).await;
    let fs = analysed(admin, &r).await;
    assert_eq!((fs.len(), &fs[0]["properties"]["nama"], &fs[0]["geometry"]["type"]), (1, &json!("t1"), &json!("Point")));
    assert_eq!(kind(&r).await, "Point");

    // ---- intersect: a piece per zone, with both attributes and the second `nama` renamed
    let r = analyse(admin, json!({ "tool": "intersect", "input": parcels, "areas": zones, "title": "Intersect" })).await;
    let mut fs = analysed(admin, &r).await;
    fs.sort_by_key(|f| format!("{}{}", f["properties"]["nama"], f["properties"]["nama_2"]));
    let got: Vec<(&str, &str, &str)> = fs
        .iter()
        .map(|f| {
            let p = |k: &str| f["properties"][k].as_str().unwrap();
            (p("nama"), p("nama_2"), p("kelas"))
        })
        .collect();
    assert_eq!(got, [("p1", "A", "industri"), ("p2", "A", "industri"), ("p2", "B", "hunian")]);
    near(xs(&fs[1]), (107.009, 107.01));
    near(xs(&fs[2]), (107.01, 107.013));
    let area = |f: &Value| f["properties"]["luas_m2"].as_f64().unwrap();
    assert!((area(&fs[2]) / area(&fs[1]) - 3.0).abs() < 0.01, "three quarters are in B");

    // ---- dissolve: by a field, and everything into one line
    let body = json!({ "tool": "dissolve", "input": parcels, "field": "pemilik", "title": "Dissolve", "stats": [{ "field": "luas", "op": "sum" }] });
    let r = analyse(admin, body).await;
    let mut fs = analysed(admin, &r).await;
    fs.sort_by_key(|f| f["properties"]["pemilik"].to_string());
    assert_eq!(fs.len(), 2);
    assert_eq!((&fs[0]["properties"]["jumlah"], fs[0]["properties"]["total_luas"].as_f64()), (&json!(2), Some(15.5)));
    // What the parcels of one owner share stays; the one parcel of y keeps everything.
    assert_eq!((&fs[0]["properties"]["pemilik"], fs[0]["properties"].get("nama")), (&json!("x"), None));
    assert_eq!((&fs[1]["properties"]["nama"], fs[1]["properties"]["luas"].as_f64()), (&json!("p3"), Some(1.0)));
    near(xs(&fs[0]), (107.002, 107.013));
    let r = analyse(admin, json!({ "tool": "dissolve", "input": lines, "title": "Satu garis" })).await;
    let fs = analysed(admin, &r).await;
    assert_eq!((fs.len(), &fs[0]["properties"]["jumlah"], fs[0]["properties"].get("nama")), (1, &json!(2), None));
    assert!((fs[0]["properties"]["panjang_m"].as_f64().unwrap() - 2_783.0).abs() < 2.0, "{}", fs[0]);
    assert_eq!(fs[0]["geometry"]["coordinates"].as_array().unwrap().len(), 1, "lines that meet become one: {}", fs[0]);

    // ---- join: the zone with the larger part, and features without a match stay
    let r = analyse(admin, json!({ "tool": "join", "input": parcels, "source": zones, "title": "Join" })).await;
    let fs = analysed(admin, &r).await;
    let got: Vec<(&Value, &Value)> = fs.iter().map(|f| (&f["properties"]["kelas"], &f["properties"]["jumlah"])).collect();
    assert_eq!(got, [(&json!("industri"), &json!(1)), (&json!("hunian"), &json!(2)), (&Value::Null, &json!(0))]);
    // t2 is 0.0015 degree (167 m) from zona B, t3 too far from anything.
    let r = analyse(admin, json!({ "tool": "join", "input": points, "source": zones, "distance_m": 200, "title": "Terdekat" })).await;
    let fs = analysed(admin, &r).await;
    assert_eq!((&fs[0]["properties"]["kelas"], fs[0]["properties"]["jarak_m"].as_f64()), (&json!("industri"), Some(0.0)));
    assert_eq!(fs[1]["properties"]["kelas"], "hunian");
    assert!((fs[1]["properties"]["jarak_m"].as_f64().unwrap() - 167.0).abs() < 1.0, "{}", fs[1]);
    assert!(fs[2]["properties"].get("kelas").is_none(), "{}", fs[2]);
    let r = analyse(admin, json!({ "tool": "join", "input": points, "source": zones, "distance_m": 160, "title": "Terlalu jauh" })).await;
    assert!(analysed(admin, &r).await[1]["properties"].get("kelas").is_none());

    // ---- policies hold for the second input as well: the worker sees zona A without its class
    for d in [&zones, &parcels] {
        let share = json!({ "principal_type": "team", "principal_id": c.team_id, "permission": "view" });
        assert_eq!(admin.put(&format!("/api/assets/{d}/shares"), share).await.0, StatusCode::OK);
    }
    let rule = json!({ "name": "A", "rule": { "principal": { "kind": "team", "id": c.team_id },
        "row_filter": { "op": "eq", "field": "nama", "value": "A" }, "fields": ["nama"], "editable": false } });
    assert_eq!(admin.post(&format!("/api/assets/{zones}/policies"), rule).await.0, StatusCode::OK);
    for tool in [
        json!({ "tool": "intersect", "input": parcels, "areas": zones, "title": "w" }),
        json!({ "tool": "clip", "input": parcels, "areas": zones, "title": "w" }),
        json!({ "tool": "join", "input": parcels, "source": zones, "title": "w" }),
    ] {
        let r = analyse(worker, tool.clone()).await;
        let fs = analysed(worker, &r).await;
        assert!(fs.iter().all(|f| f["properties"].get("kelas").is_none()), "{tool}");
        assert!(fs.iter().all(|f| f["properties"]["nama_2"] != "B"), "{tool}");
        if tool["tool"] != "join" {
            assert_eq!(fs.len(), 2, "{tool}");
            near(xs(&fs[1]), (107.009, 107.01));
        }
    }
    let hidden = json!({ "tool": "dissolve", "input": zones, "field": "kelas", "title": "w" });
    let (s, e) = worker.post("/api/analyses", hidden).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(e["error"]["message"].as_str().unwrap().contains("tidak ditemukan"), "{e}");

    // ---- areas have to be polygons
    let r = analyse(admin, json!({ "tool": "clip", "input": parcels, "areas": lines, "title": "x" })).await;
    assert!(r["status"] == "error" && r["message"].as_str().unwrap().contains("poligon"), "{r}");
}
