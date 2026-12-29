//! The questions of a form and the rules they follow. No database here: see `routes::forms`.
//!
//! A form is a layer over a dataset. Each answer goes to one column (`column`), the answer of the
//! location question to the geometry, and photos and signatures to the attachments. Pick-lists,
//! ranges and defaults belong to the dataset schema: a draft carries them only until it is published.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::error::{AppError, Result};
use crate::routes::schema::{valid_new_name, Domain, FieldDef};

pub const MAX_QUESTIONS: usize = 200;
const MAX_LABEL: usize = 200;
const MAX_HINT: usize = 1000;
const MAX_CONDITIONS: usize = 20;
/// The same limits as a field alias and description in the dataset schema.
const MAX_ALIAS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    LongText,
    Number,
    Choice,
    YesNo,
    Date,
    Photo,
    Signature,
    Location,
    Section,
}

impl Kind {
    /// Its answer is stored in a column of the dataset.
    pub fn has_column(self) -> bool {
        matches!(self, Kind::Text | Kind::LongText | Kind::Number | Kind::Choice | Kind::YesNo | Kind::Date)
    }
    pub fn is_file(self) -> bool {
        matches!(self, Kind::Photo | Kind::Signature)
    }
    /// The answers of one can be read as answers of the other.
    fn same_answers(self, other: Kind) -> bool {
        let text = |k| matches!(k, Kind::Text | Kind::LongText);
        self == other || text(self) && text(other)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Eq,
    Ne,
    Filled,
    Empty,
}

/// What a date question starts with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Autofill {
    Now,
    Today,
}

/// The type of the column of a new choice question.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CodeType {
    Text,
    Integer,
    Decimal,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Condition {
    pub question: String,
    pub op: Op,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub value: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShowIf {
    All(Vec<Condition>),
    Any(Vec<Condition>),
}

impl ShowIf {
    fn conditions(&self) -> &[Condition] {
        match self {
            ShowIf::All(c) | ShowIf::Any(c) => c,
        }
    }
}

/// Tells `null` (remove it) from a missing key (leave it as it is in the dataset).
fn given<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    /// Never changes, also when the label or the order does.
    pub id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub hint: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_if: Option<ShowIf>,
    /// A date question that asks for the time too.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub time: bool,
    /// Filled in when the form opens. Kept in the form: the schema only holds fixed defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autofill: Option<Autofill>,

    // ---- only in a draft: settings that publishing moves to the dataset
    /// A new number column: whole numbers only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub integer: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_type: Option<CodeType>,
    #[serde(default, deserialize_with = "given", skip_serializing_if = "Option::is_none")]
    pub domain: Option<Option<Domain>>,
    #[serde(default, deserialize_with = "given", skip_serializing_if = "Option::is_none")]
    pub default_value: Option<Option<Value>>,
    /// The location question, before there is a dataset: Point, LineString or Polygon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry: Option<String>,
}

impl Question {
    fn name(&self) -> String {
        format!("question {:?}", self.label)
    }
    fn refuse<T>(&self, why: impl std::fmt::Display) -> Result<T> {
        Err(AppError::bad(format!("{}: {why}", self.name())))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Definition {
    pub questions: Vec<Question>,
}

/// Removed questions: id → type.
pub type Retired = BTreeMap<String, Kind>;

pub fn valid_question_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// What every saved draft must satisfy. It may still be incomplete.
pub fn check_draft(d: &Definition, retired: &Retired) -> Result<()> {
    if d.questions.len() > MAX_QUESTIONS {
        return Err(AppError::bad(format!("a form has at most {MAX_QUESTIONS} questions")));
    }
    let mut ids = HashSet::new();
    for q in &d.questions {
        if !valid_question_id(&q.id) || !ids.insert(q.id.as_str()) {
            return Err(AppError::bad(format!("invalid or duplicate question id: {:?}", q.id)));
        }
        if q.label.chars().count() > MAX_LABEL || q.hint.chars().count() > MAX_HINT {
            return q.refuse(format!("label max {MAX_LABEL}, hint max {MAX_HINT} characters"));
        }
        if q.show_if.as_ref().is_some_and(|s| s.conditions().len() > MAX_CONDITIONS) {
            return q.refuse(format!("at most {MAX_CONDITIONS} conditions"));
        }
        if retired.get(&q.id).is_some_and(|k| !k.same_answers(q.kind)) {
            return q.refuse("this id belonged to a removed question of another type; use a new id");
        }
    }
    Ok(())
}

/// The questions that depend on each other in a circle, if any: whether one shows would depend on itself.
pub fn cycle(d: &Definition) -> Option<Vec<&Question>> {
    fn visit<'a>(
        id: &'a str,
        all: &HashMap<&'a str, &'a Question>,
        done: &mut HashSet<&'a str>,
        path: &mut Vec<&'a str>,
    ) -> Option<Vec<&'a Question>> {
        if let Some(i) = path.iter().position(|p| *p == id) {
            return Some(path[i..].iter().map(|p| all[p]).collect());
        }
        if done.contains(id) {
            return None;
        }
        let q = *all.get(id)?;
        path.push(id);
        for c in q.show_if.iter().flat_map(|s| s.conditions()) {
            if let Some(found) = visit(&c.question, all, done, path) {
                return Some(found);
            }
        }
        path.pop();
        done.insert(id);
        None
    }
    let all: HashMap<&str, &Question> = d.questions.iter().map(|q| (q.id.as_str(), q)).collect();
    let mut done = HashSet::new();
    d.questions.iter().find_map(|q| visit(&q.id, &all, &mut done, &mut Vec::new()))
}

/// The dataset a form is published to.
pub struct Target<'a> {
    pub fields: &'a [FieldDef],
    /// `None` for a table.
    pub geometry: Option<&'a str>,
}

/// Checks a complete form against its dataset (`None`: publishing creates it) and against the
/// version published before. Returns the schema the dataset must have.
pub fn plan(d: &Definition, target: Option<&Target>, before: Option<&Definition>, retired: &Retired) -> Result<Vec<FieldDef>> {
    check_draft(d, retired)?;
    if !d.questions.iter().any(|q| q.kind != Kind::Section) {
        return Err(AppError::bad("the form has no questions"));
    }
    let by_id: HashMap<&str, &Question> = d.questions.iter().map(|q| (q.id.as_str(), q)).collect();
    let was: HashMap<&str, &Question> = before.iter().flat_map(|b| &b.questions).map(|q| (q.id.as_str(), q)).collect();
    for q in &d.questions {
        if q.label.trim().is_empty() {
            return Err(AppError::bad(format!("question {:?} has no label", q.id)));
        }
        if was.get(q.id.as_str()).is_some_and(|w| !w.kind.same_answers(q.kind)) {
            return q.refuse("the type of a published question cannot change; add a new question");
        }
        if q.kind != Kind::Date && (q.time || q.autofill.is_some()) {
            return q.refuse("only a date question can have a time or fill in the date");
        }
        check_conditions(q, &by_id)?;
    }
    if let Some(circle) = cycle(d) {
        let names: Vec<String> = circle.iter().map(|q| format!("{:?}", q.label)).collect();
        return Err(AppError::bad(format!("these questions depend on each other in a circle: {}", names.join(", "))));
    }
    check_location(d, target)?;
    plan_columns(d, target.map_or(&[], |t| t.fields), &was)
}

fn check_conditions(q: &Question, all: &HashMap<&str, &Question>) -> Result<()> {
    let Some(show) = &q.show_if else { return Ok(()) };
    if matches!(q.kind, Kind::Section | Kind::Location) {
        return q.refuse("this type is always shown");
    }
    if show.conditions().is_empty() {
        return q.refuse("a condition is missing");
    }
    for c in show.conditions() {
        let Some(other) = all.get(c.question.as_str()) else {
            return q.refuse("a condition uses a question that is not on the form");
        };
        let by_value = matches!(c.op, Op::Eq | Op::Ne);
        if matches!(other.kind, Kind::Section | Kind::Location) || other.kind.is_file() && by_value {
            return q.refuse(format!("a condition cannot use {}", other.name()));
        }
        if by_value && (c.value.is_null() || c.value.is_object() || c.value.is_array()) {
            return q.refuse("a condition has no value to compare with");
        }
    }
    Ok(())
}

fn check_location(d: &Definition, target: Option<&Target>) -> Result<()> {
    let mut found = d.questions.iter().filter(|q| q.kind == Kind::Location);
    let (location, second) = (found.next(), found.next());
    if second.is_some() {
        return Err(AppError::bad("a form has at most one location question"));
    }
    if location.is_some_and(|q| !q.required) {
        return Err(AppError::bad("the location question is always required"));
    }
    match (target, location) {
        (Some(t), None) if t.geometry.is_some() => Err(AppError::bad("the dataset has a geometry, so the form needs a location question")),
        (Some(t), Some(_)) if t.geometry.is_none() => {
            Err(AppError::bad("the dataset is a table, so the form cannot have a location question"))
        }
        _ => Ok(()),
    }
}

fn plan_columns(d: &Definition, current: &[FieldDef], was: &HashMap<&str, &Question>) -> Result<Vec<FieldDef>> {
    let mut fields = current.to_vec();
    let mut used = HashSet::new();
    for q in d.questions.iter().filter(|q| q.kind.has_column()) {
        let Some(column) = q.column.as_deref().filter(|c| !c.is_empty()) else {
            return q.refuse("it has no column");
        };
        if !used.insert(column.to_lowercase()) {
            return q.refuse(format!("another question already uses the column {column:?}"));
        }
        if let Some(f) = fields.iter_mut().find(|f| f.name == column) {
            if f.relation.is_some() {
                return q.refuse(format!("{column:?} is the key of a relation and is filled in automatically"));
            }
            if !f.nullable && (!q.required || q.show_if.is_some()) {
                return q.refuse(format!("the dataset requires {column:?}, so it must be required and always shown"));
            }
            if let Some(domain) = &q.domain {
                f.domain = domain.clone();
            }
            if let Some(v) = &q.default_value {
                f.default_value = v.clone();
            }
            check_type(q, f)?;
            continue;
        }
        // Dropped from the dataset since: adding it again silently would hide that.
        if was.get(q.id.as_str()).is_some_and(|w| w.column.as_deref() == Some(column)) {
            return q.refuse(format!("the column {column:?} was deleted from the dataset; choose another one or remove the question"));
        }
        if !valid_new_name(column) || column.starts_with('_') {
            return q.refuse(format!("invalid column name {column:?}: use letters, digits and _ (starting with a letter)"));
        }
        if fields.iter().any(|f| f.name.eq_ignore_ascii_case(column)) {
            return q.refuse(format!("the dataset already has a column named like {column:?}"));
        }
        let f = FieldDef {
            name: column.to_string(),
            alias: q.label.trim().chars().take(MAX_ALIAS).collect(),
            data_type: match q.kind {
                Kind::Number if q.integer == Some(true) => "integer",
                Kind::Number => "decimal",
                Kind::YesNo => "boolean",
                Kind::Date => "date",
                Kind::Choice if q.data_type == Some(CodeType::Integer) => "integer",
                Kind::Choice if q.data_type == Some(CodeType::Decimal) => "decimal",
                _ => "text",
            }
            .into(),
            // Required is a rule of the form: a hidden question leaves its column empty.
            nullable: true,
            description: q.hint.clone(),
            default_value: q.default_value.clone().flatten(),
            domain: q.domain.clone().flatten(),
            relation: None,
        };
        check_type(q, &f)?;
        fields.push(f);
    }
    if let Some(f) = fields.iter().find(|f| {
        !f.nullable && f.relation.is_none() && f.default_value.as_ref().is_none_or(Value::is_null) && !used.contains(&f.name.to_lowercase())
    }) {
        return Err(AppError::bad(format!("the dataset requires {:?}, which no question fills in and which has no default value", f.name)));
    }
    Ok(fields)
}

fn check_type(q: &Question, f: &FieldDef) -> Result<()> {
    let coded = matches!(f.domain, Some(Domain::Coded { .. }));
    let fits = match q.kind {
        Kind::Choice if !coded => return q.refuse("it has no choices"),
        Kind::Choice => true,
        _ if coded => return q.refuse(format!("the column {:?} has a list of choices; use a choice question", f.name)),
        Kind::Number => matches!(f.data_type.as_str(), "integer" | "decimal"),
        Kind::YesNo => f.data_type == "boolean",
        Kind::Date => f.data_type == "date",
        _ => f.data_type == "text",
    };
    if !fits {
        return q.refuse(format!("the column {:?} has the type {}", f.name, f.data_type));
    }
    // What the dataset already had is not judged here, only what this form sets.
    if let (Some(_), Some(Domain::Coded { values })) = (&q.domain, &f.domain) {
        if let Some(v) = values.iter().find(|v| !is_of_type(&v.code, &f.data_type)) {
            return q.refuse(format!("the code {} is not of the type {}", v.code, f.data_type));
        }
    }
    let default = f.default_value.as_ref().filter(|v| !v.is_null());
    if let (Some(v), true) = (default, q.domain.is_some() || q.default_value.is_some()) {
        let allowed = match &f.domain {
            Some(Domain::Coded { values }) => values.iter().any(|c| same_value(&c.code, v)),
            Some(Domain::Range { min, max }) => number(v).is_some_and(|n| min.is_none_or(|m| n >= m) && max.is_none_or(|m| n <= m)),
            None => true,
        };
        if !allowed || !is_of_type(v, &f.data_type) {
            return q.refuse(format!("the default value {v} is not a valid answer"));
        }
    }
    Ok(())
}

/// The schema editor may have stored a number as text.
fn number(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).filter(|n: &f64| n.is_finite())
}

fn same_value(a: &Value, b: &Value) -> bool {
    a == b || matches!((a.as_f64(), b.as_f64()), (Some(x), Some(y)) if x == y)
}

fn is_of_type(v: &Value, data_type: &str) -> bool {
    match data_type {
        "integer" => number(v).is_some_and(|n| n.fract() == 0.0),
        "decimal" => number(v).is_some(),
        "boolean" => v.is_boolean(),
        // A date, with or without a time.
        "date" => v.as_str().and_then(|s| s.get(..10)).is_some_and(|s| s.parse::<chrono::NaiveDate>().is_ok()),
        _ => true,
    }
}

/// The definition as it is published: what the dataset schema holds is left out.
pub fn published(d: &Definition) -> Definition {
    let mut out = d.clone();
    for q in &mut out.questions {
        q.integer = None;
        q.data_type = None;
        q.domain = None;
        q.default_value = None;
        q.geometry = None;
        if !q.kind.has_column() {
            q.column = None;
        }
    }
    out
}

/// The removed questions after publishing `next` over `before`.
pub fn retire(retired: &Retired, before: Option<&Definition>, next: &Definition) -> Retired {
    let mut out = retired.clone();
    for q in before.iter().flat_map(|b| &b.questions) {
        out.insert(q.id.clone(), q.kind);
    }
    for q in &next.questions {
        out.remove(&q.id);
    }
    out
}

/// Follows columns renamed in the dataset. True when something changed.
pub fn rename_columns(d: &mut Definition, renames: &HashMap<String, String>) -> bool {
    let mut changed = false;
    for q in &mut d.questions {
        if let Some(to) = q.column.as_ref().and_then(|c| renames.get(c)) {
            q.column = Some(to.clone());
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn form(questions: Value) -> Definition {
        serde_json::from_value(json!({ "questions": questions })).unwrap()
    }
    fn fields(v: Value) -> Vec<FieldDef> {
        serde_json::from_value(v).unwrap()
    }
    fn none() -> Retired {
        Retired::new()
    }
    fn why<T: std::fmt::Debug>(r: Result<T>) -> String {
        r.unwrap_err().to_string()
    }
    fn text(id: &str, column: &str) -> Value {
        json!({ "id": id, "type": "text", "label": id, "column": column })
    }

    #[test]
    fn a_new_dataset_gets_a_column_per_question() {
        let d = form(json!([
            { "id": "s", "type": "section", "label": "Umum" },
            { "id": "a", "type": "choice", "label": "Kondisi", "required": true, "column": "kondisi", "hint": "Pilih",
              "domain": { "type": "coded", "values": [{ "code": "baik", "label": "Baik" }] }, "defaultValue": "baik" },
            { "id": "b", "type": "number", "label": "Jumlah", "column": "jumlah", "integer": true },
            { "id": "c", "type": "yesno", "label": "Aman", "column": "aman" },
            { "id": "d", "type": "signature", "label": "Tanda tangan", "required": true },
            { "id": "e", "type": "location", "label": "Lokasi", "required": true, "geometry": "Point" }
        ]));
        let f = plan(&d, None, None, &none()).unwrap();
        let shape: Vec<_> = f.iter().map(|f| (f.name.as_str(), f.data_type.as_str(), f.nullable)).collect();
        assert_eq!(shape, [("kondisi", "text", true), ("jumlah", "integer", true), ("aman", "boolean", true)]);
        assert_eq!((f[0].alias.as_str(), f[0].description.as_str(), &f[0].default_value), ("Kondisi", "Pilih", &Some(json!("baik"))));

        let p = serde_json::to_value(published(&d)).unwrap();
        assert_eq!(
            p["questions"][1],
            json!({ "id": "a", "type": "choice", "label": "Kondisi", "hint": "Pilih", "required": true, "column": "kondisi" })
        );
        assert!(p["questions"][5].get("geometry").is_none());
    }

    #[test]
    fn settings_left_out_stay_as_they_are_in_the_dataset() {
        let have =
            fields(json!([{ "name": "n", "dataType": "integer", "defaultValue": 3, "domain": { "type": "range", "min": 1, "max": 9 } }]));
        let t = Target { fields: &have, geometry: None };
        let q = |extra: Value| {
            let mut q = json!({ "id": "a", "type": "number", "label": "N", "column": "n" });
            q.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            form(json!([q]))
        };
        let same = plan(&q(json!({})), Some(&t), None, &none()).unwrap();
        assert_eq!(serde_json::to_value(&same).unwrap(), serde_json::to_value(&have).unwrap());
        let cleared = plan(&q(json!({ "domain": null, "defaultValue": null })), Some(&t), None, &none()).unwrap();
        assert!(cleared[0].domain.is_none() && cleared[0].default_value.is_none());
    }

    #[test]
    fn choices_can_be_numbers() {
        let run = |data_type: &str, codes: Value, default: Value| {
            let values: Vec<_> = codes.as_array().unwrap().iter().map(|c| json!({ "code": c, "label": "x" })).collect();
            plan(
                &form(json!([{ "id": "a", "type": "choice", "label": "Kelas", "column": "kelas", "dataType": data_type,
                    "domain": { "type": "coded", "values": values }, "defaultValue": default }])),
                None,
                None,
                &none(),
            )
        };
        assert_eq!(run("integer", json!([1, 2]), json!(2)).unwrap()[0].data_type, "integer");
        assert_eq!(run("decimal", json!([0.5, 1]), json!(null)).unwrap()[0].data_type, "decimal");
        assert_eq!(run("text", json!(["1", "2"]), json!("1")).unwrap()[0].data_type, "text");
        assert!(why(run("integer", json!([1, 2.5]), json!(null))).contains("code 2.5"));
        assert!(why(run("decimal", json!([1, "baik"]), json!(null))).contains("not of the type"));
        assert!(why(run("integer", json!([1, 2]), json!(3))).contains("default value 3"));
    }

    #[test]
    fn dates_with_a_time_and_a_start_value() {
        let q = |extra: Value| {
            let mut q = json!({ "id": "a", "type": "date", "label": "Waktu", "column": "waktu" });
            q.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            form(json!([q]))
        };
        let run = |extra: Value| plan(&q(extra), None, None, &none());
        let d = q(json!({ "time": true, "autofill": "now" }));
        let f = plan(&d, None, None, &none()).unwrap();
        assert!(f[0].data_type == "date" && f[0].default_value.is_none());
        let p = serde_json::to_value(published(&d)).unwrap();
        assert_eq!((&p["questions"][0]["time"], &p["questions"][0]["autofill"]), (&json!(true), &json!("now")));
        assert!(run(json!({ "defaultValue": "2026-12-28T08:00+07:00" })).is_ok());
        assert!(why(run(json!({ "defaultValue": "now" }))).contains("not a valid answer"));
        let mut other = text("a", "a");
        other["time"] = json!(true);
        assert!(why(plan(&form(json!([other])), None, None, &none())).contains("only a date question"));
    }

    #[test]
    fn a_default_must_be_in_the_range() {
        let run = |v: Value| {
            let q = json!({ "id": "a", "type": "number", "label": "N", "column": "n", "domain": { "type": "range", "min": 1, "max": 5 }, "defaultValue": v });
            plan(&form(json!([q])), None, None, &none())
        };
        assert!(run(json!(5)).is_ok());
        assert!(why(run(json!(6))).contains("default value 6"));
    }

    #[test]
    fn columns_the_dataset_requires() {
        let have = fields(json!([
            { "name": "kode", "dataType": "text", "nullable": false },
            { "name": "status", "dataType": "text", "nullable": false, "defaultValue": "baru" },
            { "name": "induk", "dataType": "text", "nullable": false, "relation": uuid::Uuid::nil() },
            { "name": "nama", "dataType": "text" }
        ]));
        let t = Target { fields: &have, geometry: None };
        let run = |q: Value| plan(&form(q), Some(&t), None, &none());
        assert!(why(run(json!([text("a", "nama")]))).contains("\"kode\""));
        assert!(why(run(json!([text("a", "kode")]))).contains("must be required"));
        assert!(why(run(json!([text("a", "induk")]))).contains("relation"));
        let kode = json!({ "id": "a", "type": "text", "label": "Kode", "column": "kode", "required": true });
        assert_eq!(run(json!([kode])).unwrap().len(), 4);
        let mut hidden = kode;
        hidden["showIf"] = json!({ "all": [{ "question": "b", "op": "filled" }] });
        assert!(why(run(json!([hidden, text("b", "nama")]))).contains("always shown"));
    }

    #[test]
    fn a_question_must_fit_its_column() {
        let have = fields(json!([
            { "name": "tgl", "dataType": "date" },
            { "name": "jenis", "dataType": "text", "domain": { "type": "coded", "values": [{ "code": "a" }] } }
        ]));
        let t = Target { fields: &have, geometry: None };
        let run = |q: Value| plan(&form(json!([q])), Some(&t), None, &none());
        assert!(why(run(text("a", "tgl"))).contains("type date"));
        assert!(why(run(text("a", "jenis"))).contains("choice question"));
        assert!(run(json!({ "id": "a", "type": "choice", "label": "Jenis", "column": "jenis" })).is_ok());
        assert!(why(run(json!({ "id": "a", "type": "choice", "label": "X", "column": "x" }))).contains("no choices"));
        for bad in ["_gps", "1a", "a b"] {
            assert!(why(run(text("a", bad))).contains("invalid column name"), "{bad}");
        }
        assert!(why(run(text("a", "TGL"))).contains("named like"));
        assert!(why(plan(&form(json!([text("a", "x"), text("b", "X")])), Some(&t), None, &none())).contains("already uses"));
    }

    #[test]
    fn location_follows_the_dataset() {
        let place = |id: &str, required: bool| json!({ "id": id, "type": "location", "label": "Lokasi", "required": required });
        let spatial = Target { fields: &[], geometry: Some("Point") };
        let table = Target { fields: &[], geometry: None };
        let a = text("a", "a");
        assert!(why(plan(&form(json!([a])), Some(&spatial), None, &none())).contains("needs a location"));
        assert!(why(plan(&form(json!([a, place("l", true)])), Some(&table), None, &none())).contains("cannot have a location"));
        assert!(why(plan(&form(json!([a, place("l", false)])), None, None, &none())).contains("always required"));
        assert!(why(plan(&form(json!([place("l", true), place("m", true)])), None, None, &none())).contains("at most one"));
        assert!(plan(&form(json!([a, place("l", true)])), Some(&spatial), None, &none()).is_ok());
    }

    #[test]
    fn conditions_in_a_circle_are_found() {
        let q = |id: &str, on: &str| json!({ "id": id, "type": "text", "label": id, "column": id, "showIf": { "any": [{ "question": on, "op": "eq", "value": "x" }] } });
        let line = form(json!([q("a", "b"), q("b", "c"), text("c", "c")]));
        assert!(cycle(&line).is_none());
        assert!(plan(&line, None, None, &none()).is_ok());
        let circle = form(json!([text("z", "z"), q("a", "b"), q("b", "c"), q("c", "b")]));
        let ids: Vec<_> = cycle(&circle).unwrap().iter().map(|q| q.id.as_str()).collect();
        assert_eq!(ids, ["b", "c"]);
        assert!(why(plan(&circle, None, None, &none())).contains("circle"));
        assert!(cycle(&form(json!([q("a", "a")]))).is_some());
        assert!(why(plan(&form(json!([q("a", "gone")])), None, None, &none())).contains("not on the form"));
        let photo = json!({ "id": "p", "type": "photo", "label": "Foto" });
        assert!(why(plan(&form(json!([q("a", "p"), photo])), None, None, &none())).contains("cannot use"));
    }

    #[test]
    fn ids_of_removed_questions() {
        let first = form(json!([text("a", "a"), { "id": "p", "type": "photo", "label": "Foto" }]));
        let second = form(json!([text("a", "a")]));
        let gone = retire(&none(), Some(&first), &second);
        assert_eq!(gone, Retired::from([("p".to_string(), Kind::Photo)]));

        let reused = form(json!([text("a", "a"), text("p", "p")]));
        assert!(why(check_draft(&reused, &gone)).contains("removed question"));
        assert!(check_draft(&first, &gone).is_ok(), "the same question may come back");
        assert!(retire(&gone, Some(&second), &first).is_empty());

        let other = form(json!([{ "id": "a", "type": "date", "label": "a", "column": "b" }]));
        assert!(why(plan(&other, None, Some(&first), &none())).contains("type of a published question"));
        let long = form(json!([{ "id": "a", "type": "longtext", "label": "a", "column": "b" }]));
        assert!(plan(&long, None, Some(&first), &none()).is_ok());
    }

    #[test]
    fn a_column_deleted_from_the_dataset_is_not_added_again() {
        let d = form(json!([text("a", "a")]));
        let t = Target { fields: &[], geometry: None };
        assert!(why(plan(&d, Some(&t), Some(&d), &none())).contains("was deleted"));
        assert_eq!(plan(&d, Some(&t), None, &none()).unwrap().len(), 1);
    }

    #[test]
    fn renamed_columns_can_swap() {
        let mut d = form(json!([text("1", "a"), text("2", "b"), text("3", "c")]));
        let swap = HashMap::from([("a".to_string(), "b".to_string()), ("b".to_string(), "a".to_string())]);
        assert!(rename_columns(&mut d, &swap));
        let now: Vec<_> = d.questions.iter().map(|q| q.column.as_deref().unwrap()).collect();
        assert_eq!(now, ["b", "a", "c"]);
        assert!(!rename_columns(&mut d, &HashMap::new()));
    }
}
