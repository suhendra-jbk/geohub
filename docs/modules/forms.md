# Forms

Unreleased. The model and the API are done; the Form Builder and the use of forms in GeoHub Field follow. Related: [datasets](datasets.md), [sync and Field](sync-field.md), [relations](relations.md), [access control](access-control.md).

## Purpose

Decide what officers are asked, in which order and when, instead of the form GeoHub Field makes from the dataset schema.

## How it works

A form is an asset of type `form`: a layer of questions over **one** dataset. An answer is a feature or row of that dataset and arrives through the [sync protocol](sync-field.md#protocol-routesfeatures), so the queue, conflicts, data policies and history apply unchanged. A form stores no data and gives no access.

### Questions

- Each question has an `id` that never changes, a type, a label, a hint, whether it is required, and optionally a condition for showing it (`showIf`: *all* or *any* of a list; operators `eq`, `ne`, `filled`, `empty`).
- `text`, `longtext`, `number`, `choice`, `yesno` and `date` fill in one column. `photo` and `signature` are attachments with the question's id. `location` is the geometry. `section` is a heading.
- Changing a label does not change the column.
- Choices, ranges and default values are part of the **dataset schema**. A draft carries them only until it is published, so there is one copy.
- *Required* is a rule of the form. Columns made by a form are optional in the dataset, because a question that is not shown leaves its column empty.

### Draft and published versions (`routes::forms`)

- `forms` has the draft and its `revision`; `form_versions` has every published version. Editors read the draft, everybody else only the published version.
- Saving a draft sends the revision it was based on. An older one is a conflict.
- **Publishing** is one transaction. The first time, a form without a dataset gets a new private dataset: spatial with a location question, else a table. After that, new questions add columns through the schema editor's code (`schema::apply`). A failure leaves nothing behind, and sending the same revision again returns the version it became.
- Publishing is refused when, among others:
  - conditions depend on each other in a circle;
  - the dataset requires a column that no question fills in and that has no default value;
  - a question for a required column is optional or has a condition;
  - a spatial dataset has no location question, or a table has one;
  - the column of a published question was deleted from the dataset.
- Removing a question keeps its column and data. Its id can only come back as the same type of question, so old answers and attachments are never read as something else.
- Records from an older version are still accepted: the sync protocol does not know about forms.
- Renaming a column in the schema editor renames it in the draft and the published version. An open draft gets a new revision.
- Deleting a form keeps the dataset. When the dataset is deleted, the form says so (`dataset_state: "deleted"`) and cannot be published.

### In a field deployment

The config of a [deployment](sync-field.md#field-deployments) names either a map or datasets, and the forms that replace the generated ones:

```jsonc
{ "version": 1, "mapId": "…", "formBindings": { "<dataset id>": "<form id>" } }
{ "version": 1, "targets": [{ "datasetId": "…" }], "formBindings": { } }
```

The API checks what changed: the author can edit each dataset (imported and live ones are read-only), and each form is published, visible to the author and made for that dataset. A related table whose key is required needs its parent among the targets. One message covers all reasons, so it does not tell whether an asset exists.

### Permissions

| Action | Needs |
|---|---|
| Create a form | *create content*; edit on the dataset, if there is one |
| Read the published version | view on the form |
| Read or save the draft | edit on the form |
| Publish the first time without a dataset | manage on the form, *create content* |
| Publish | edit on the form and the dataset; manage on the dataset if its schema changes |

A form is never public: GeoHub Field needs a sign-in.

### API

| Endpoint | |
|---|---|
| `POST /api/forms` `{title, description?, folder?, dataset_id?, questions}` | create |
| `GET /api/assets/{id}/form` | published version, state of the dataset, and the draft for editors |
| `PUT /api/assets/{id}/form/draft` `{revision, questions}` | save the draft |
| `POST /api/assets/{id}/form/publish` `{revision, dataset?: {title, folder?}}` | publish |
| `GET /api/assets/{dataset}/forms` | the published forms of a dataset that the caller can see |

## Decisions

- **Tables of their own instead of `assets.config`.** The draft stays away from people who only fill in the form, and an ordinary asset update cannot overwrite a published version.
- **The dataset is created on publishing,** not with the form, so a form that is given up leaves no empty dataset.
- **Collection properties pass column policies.** `_form_id`, `_form_version`, `_collected_at` and `_gps_accuracy_m` are written also by people whose policy names only some columns. Reading them follows the policy.

## Limits

- One dataset per form. Repeated questions, multiple choice, formulas, pages and filling in without a sign-in are not supported.
- The API does not check answers against the form or the schema; GeoHub Field does.
- An answer that was queued under a column's old name is stored under that name.

## Tests

- `apps/api/src/forms.rs`: the rules of the questions.
- `apps/api/tests/e2e.rs`: `form_publishing`, `form_and_its_dataset`, `form_bindings` and `form_publish_is_one_transaction` (inside `file_export_access`).

## Code

- `apps/api/migrations/0017_forms.sql`
- `apps/api/src/forms.rs`, `apps/api/src/routes/forms.rs`
- `apps/api/src/routes/assets.rs` (`check_field_config`)
