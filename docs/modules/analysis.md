# Spatial analysis

Since 0.20.0. Computes a new dataset from one or two existing ones.

## How it works

### Tools

| Tool | Input | Result |
|---|---|---|
| `buffer` | A dataset of points, lines or polygons, and a distance up to 100 km | One polygon per feature with its attributes, the distance and the area. *Merge areas that overlap* gives one polygon per group of touching areas instead, with the number of features in it |
| `summarize` | A polygon dataset (the areas) and any dataset with one geometry type | The areas with their attributes, plus the number of features in each. Lines add their length and polygons their area inside the area. Up to 10 statistics (sum, average, minimum, maximum) of number fields |
| `clip` | Any dataset, and a polygon dataset (the areas) | The part of each feature inside the areas, with its attributes and the length or area of the part. The areas count as one: nothing is cut between them |
| `intersect` | Any dataset, and a polygon dataset | A piece for each feature and area that overlap, with the attributes of both and the length or area of the piece |
| `dissolve` | One dataset, and a field or none | One feature for each value of the field, or one for everything, with the number of features, the length or area, and up to 10 statistics. Lines that meet end to end become one |
| `join` | The dataset to complete, and the one with the attributes | Every feature of the first with the attributes of one feature of the second: of those it meets (with `jumlah`, how many), or the nearest within a distance (with `jarak_m`) |

- Every result has the fields of its source, and of both when there are two. Where features are merged (`dissolve`, and `buffer` with merged areas), a field is filled in when all of them have the same value and empty when they differ. A group of one feature keeps all its attributes.
- Distances, lengths and areas are in metres on the ellipsoid (PostGIS `geography`), wherever the data is.
- A feature that crosses several areas counts in each. Its length or area is only the part inside, but its field values count in full in each. A line or polygon that only touches the edge does not count; a point on the edge of two areas counts in both.
- *Join* takes, of several matches, the one with the largest part of the feature inside; for points the first one stored. Areas that only touch are no match. A feature without a match stays, without the extra attributes.
- An area with nothing in it stays, with 0. Values that are not numbers are left out of the statistics.
- Invalid polygons are repaired for the calculation (`ST_MakeValid`). The stored source does not change.
- A result field never replaces a field of the source: `jumlah` becomes `jumlah_2` when the name is taken. The same goes for the attributes of the second dataset, and a repeated column title gets a number. Of that one only fields of the schema are copied.

### Jobs (`analysis`, `routes::analyses`)

- `POST /api/analyses` checks the request and queues a job; `GET /api/analyses/{id}` gives its state to the person who started it (404 for anyone else). It needs `content:create`.
- The job writes the dataset, its features and its own end in one transaction, so a failed job leaves nothing behind.
- Limits: at most 3 jobs per user at once, `GEOHUB_IMPORT_MAX_ROWS` features per input and per result, and `GEOHUB_IMPORT_TIMEOUT_SECS` per query. Jobs share `GEOHUB_IMPORT_CONCURRENCY` with file imports and exports, so heavy work on the database stays bounded.
- A job whose API process stopped is marked as failed after 2 minutes without a heartbeat. Job rows are removed after a day.
- Audit: `analysis.ok` and `analysis.error`, with the settings.

### Access

- Inputs are read like everywhere else: `acl::dataset_access`, then the row predicate and the field list. Only what the caller may see is counted or copied, and access is checked again when the job starts.
- The result is private and belongs to the caller. It is a copy, so sharing it shows data derived from the sources to people who may not open those; the page says so.
- `config.analysis` keeps the tool, the settings, the ids of the sources and the time. It cannot be changed through the assets API. It holds no titles, so a shared result does not tell the name of a source someone cannot open.

### UI

- *Buat Baru → Dari analisis* (Create → From an analysis) in the Catalogue.
- *Analisis spasial* (Spatial analysis) among the map tools of Map Studio. It starts with the dataset of the selected layer and lists the datasets on the map first. It is a dialog, so unsaved changes of the map stay, and *Tambahkan ke peta* (Add to the map) puts the result on it.
- While the job runs, the title of its result takes the place of the form. An error brings the form back as it was filled in.
- The job goes on when the page or dialog is closed; the result appears in the Catalogue. A job that fails after that is not reported.
- *Ringkasan* (Overview) of the result says how it was made, with links to the sources.

## Decisions

- **In PostGIS, not in the browser** (Turf.js): a browser holds at most 50,000 features and loses the result with the tab.
- **A copy, not a live layer**: a live one would be computed again for every viewer. Run the analysis again to refresh it.

## Limits

- Not yet: difference and union overlays, density, geocoding and routes.
- *Dissolve* takes one field. Parts that do not touch stay together as one feature with several parts.
- A result does not follow its sources and cannot be scheduled.
- A dataset that mixes points, lines and polygons cannot be an input; tables neither.
- A running job cannot be cancelled.

## Tests

- Unit tests in `apps/api/src/analysis/mod.rs` and `apps/web/src/services/api/analysis.test.ts`.
- E2E `analysis_reads_what_the_caller_may_read`: counts, statistics, lengths and distances against known geometry, row and field policies, and that failures leave no dataset.
- E2E `analysis_overlays_and_joins`: the edges and attributes of the pieces, the choice between matches, the distance limit, and policies on the second dataset.

## Code

`apps/api/src/analysis/`, `apps/api/src/routes/analyses.rs`, `apps/api/migrations/0018_analyses.sql`, `apps/web/src/components/analysis/`, `apps/web/src/services/api/analysis.ts`
