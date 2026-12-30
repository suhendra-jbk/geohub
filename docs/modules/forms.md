# Forms

Since 0.19.0. Forms are made in the Form Builder and filled in at GeoHub Field, on a map or without one. Related: [datasets](datasets.md), [sync and Field](sync-field.md), [relations](relations.md), [access control](access-control.md).

## Purpose

Decide what officers are asked, in which order and when, instead of the form GeoHub Field makes from the dataset schema.

## How it works

A form is an asset of type `form`: a layer of questions over **one** dataset. An answer is a feature or row of that dataset and arrives through the [sync protocol](sync-field.md#protocol-routesfeatures), so the queue, conflicts, data policies and history apply unchanged. A form stores no data and gives no access.

### Questions

- Each question has an `id` that never changes, a type, a label, a hint, whether it is required, and optionally a condition for showing it (`showIf`: *all* or *any* of a list; operators `eq`, `ne`, `filled`, `empty`).
- `text`, `longtext`, `number`, `choice`, `yesno` and `date` fill in one column. `photo` and `signature` are attachments with the question's id. `location` is the geometry. `section` is a heading.
- Changing a label does not change the column.
- Choices, ranges and default values are part of the **dataset schema**. A draft carries them only until it is published, so there is one copy.
- The column of a new choice question is text, whole numbers or decimals; its codes must be of that type.
- A date question can ask for the time too (`time`). The answer is then text with the offset of the device, `2026-12-28T08:30+07:00`: its first ten characters are the local date, which date fields elsewhere read.
- A question with a column can have a default value. A date can also start with now or today (`autofill`, by the clock of the device). That is a setting of the form, because the schema only holds fixed values, and it goes before a fixed default.
- *Required* is a rule of the form. Columns made by a form are optional in the dataset, because a question that is not shown leaves its column empty.

### Form Builder (`/apps/form-builder/:id`)

A new form (*Create → Form*) starts blank, from a dataset, or from a template (asset inspection, finding report, handover):

- **Blank or template:** there is no dataset yet. Publishing for the first time creates it; the dialog shows its name, geometry and fields.
- **From a dataset:** one question for each field, with its alias, type, description and whether it is required. System fields and keys of relations are left out. If the dataset has related tables, the form is for the main dataset or for one of them. Imported and live datasets are read-only and cannot be chosen.

The layout is that of the [App Builder](app-builder.md): the types of questions at the left, the form on a 390px phone in the middle, and the properties of the selected question at the right. Below 1100px the panels lie over the form, one at a time.

- **Design** shows every question, also conditional ones, and none can be filled in. **Preview** is the form as officers get it, with its conditions and checks, and stores nothing. Both draw the draft with the component GeoHub Field uses.
- With no question selected, the right panel shows the dataset and what still has to be fixed.
- A type of question is dragged to its place in the form, or clicked to add it after the selected question.
- Questions are reordered by dragging them on the phone, with the arrow buttons, or with Alt+↑/↓. Touch screens do not drag; they have the buttons. Ctrl+D duplicates the selected question, Delete removes it, Ctrl+Z undoes.
- The column of a new question follows its label until it is published or the author types another name.
- A choice has a **code**, which is stored, and a **label**, which people see. The label follows the code until it is edited. A code the dataset already has is locked, because records use it; its label can still change. Conditions and the default value follow a changed code.
- Changing the codes of a new question from text to numbers numbers them from 1 and keeps the labels, unless they are numbers already.
- The type of a question, its column and the geometry are fixed once the dataset has them. Choices and ranges can still change, which needs manage on the dataset.
- What keeps the form from being published is shown at the question and in the publish dialog. The API checks it again.
- When somebody else saved the draft meanwhile, saving is refused and the newer draft can be loaded.

### Answers

- **Location:** a form that is filled in on its own, as in the preview, has a small map in the question: tap it, drag the pin, or use GPS. While the map shows more than a neighbourhood, a tap zooms in there instead of placing the pin. In GeoHub Field the point is set on the map of Field. Lines and polygons can only be drawn there.
- A condition on a date with a time compares the day.
- The answer of a question that is not shown counts as empty for the conditions of others, and is not asked for.
- No answer is *not equal* to any value, and *equal* to none.
- A signature is one PNG with dark ink on white, so it can be read in the dark theme and in print.

### Draft and published versions (`routes::forms`)

- `forms` has the draft and its `revision`; `form_versions` has every published version. Editors read the draft, everybody else only the published version.
- Saving a draft sends the revision it was based on. An older one is a conflict.
- **Publishing** is one transaction. The first time, a form without a dataset gets a new private dataset: spatial with a location question, else a table. After that, new questions add columns through the schema editor's code (`schema::apply`). A failure leaves nothing behind, and sending the same revision again returns the version it became.
- Publishing is refused when, among others:
  - a code or a default value does not fit the type, choices or range of its column;
  - conditions depend on each other in a circle;
  - the dataset requires a column that no question fills in and that has no default value;
  - a question for a required column is optional or has a condition;
  - a spatial dataset has no location question, or a table has one;
  - the column of a published question was deleted from the dataset.
- Removing a question keeps its column and data. Its id can only come back as the same type of question, so old answers and attachments are never read as something else.
- Records from an older version are still accepted: the sync protocol does not know about forms.
- Renaming a column in the schema editor renames it in the draft and the published version. An open draft gets a new revision.
- Deleting a form keeps the dataset. When the dataset is deleted, the form says so (`dataset_state: "deleted"`) and cannot be published.

### In GeoHub Field

- A form is chosen for each dataset officers can edit, related tables included, on the page of the [Field collection](sync-field.md#field-collections) or in *Deploy to Field*. *Send to GeoHub Field*, on the page of a published form and in the Form Builder, puts it in a [collection without a map](sync-field.md#collections-without-a-map). Without a form, Field makes the form from the schema.
- The published version is stored with the collection on the device and follows a newer one at the next sync. A form that is open or was not saved keeps the version it started with.
- The location question holds the coordinates and the *Add point* button; the point itself is placed on the map. In a collection without a map, the question has a small map and *Use GPS*; a line or polygon is drawn on a full-screen map.
- **Hidden answers** are remembered while the form is open.
  - New feature: they are not sent, and neither are their photos and default values.
  - Existing feature: the field is cleared only when its question showed at first and was hidden by a changed answer. What was hidden from the start stays.
- **Required photos and signatures** count when they are waiting on the device or are on the server. When the server cannot be asked, they do not stop a save, and the form says so.
- A new signature does not delete the old one: the latest counts.
- Default values of fields without a question are sent with a new feature. Copying a feature gives questions with `autofill` a new date.
- Each record gets `_form_id` and `_form_version`, also when it is changed.
- A question whose field was deleted, or is hidden by a column policy, is left out.
- When the officer cannot read the form, Field uses the generated one and says so. The *Sharing* settings of the collection show who lacks access to a form.

### In the config of a collection

The config of a [collection](sync-field.md#field-collections) names either a map or datasets, and the forms that replace the generated ones:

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
- `apps/web/src/forms/*.test.ts`: conditions, checks, columns, templates and what blocks publishing.
- `apps/web/src/pages/field/FeatureForm.test.tsx`: the form made from a schema, which is drawn by the same component.
- `apps/web/src/pages/field/BoundForm.test.tsx`: a form filled in at Field: hidden answers, required photos, unsaved forms, other versions.
- `apps/web/src/pages/field/RecordsScreen.test.tsx`: a collection without a map, which loads no MapLibre and asks for GPS only on the button.
- `apps/api/tests/e2e.rs`: `form_publishing`, `form_and_its_dataset`, `form_bindings` and `form_publish_is_one_transaction` (inside `file_export_access`).

## Code

- `apps/api/migrations/0017_forms.sql`
- `apps/api/src/forms.rs`, `apps/api/src/routes/forms.rs`
- `apps/api/src/routes/assets.rs` (`check_field_config`)
- `apps/web/src/forms/`: `model.ts` (conditions and checks), `draft.ts` (editing), `templates.ts`, `Questions.tsx` (draws every form), `LocationField.tsx` and `PlaceMap.tsx` (the map in the form)
- `apps/web/src/pages/forms/`: the new-form page and the Form Builder
