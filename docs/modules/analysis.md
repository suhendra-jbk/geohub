# Spatial analysis

Computes a new dataset from existing ones: a buffer, or a summary of what lies in each area.

## How it works

### Tools

| Tool | Input | Result |
|---|---|---|
| `buffer` | A dataset of points, lines or polygons, and a distance up to 100 km | One polygon per feature with its attributes. *Merge areas that overlap* gives one polygon per group of touching areas instead, with the number of features in it |
| `summarize` | A polygon dataset (the areas) and any dataset with one geometry type | The areas with their attributes, plus the number of features in each. Lines add their length and polygons their area inside the area. Up to 10 statistics (sum, average, minimum, maximum) of number fields |

- Distances, lengths and areas are in metres on the ellipsoid (PostGIS `geography`), wherever the data is.
- A feature that crosses several areas counts in each. Its length or area is only the part inside, but its field values count in full in each. A line or polygon that only touches the edge does not count; a point on the edge of two areas counts in both.
- An area with nothing in it stays, with 0. Values that are not numbers are left out of the statistics.
- Invalid polygons are repaired for the calculation (`ST_MakeValid`). The stored source does not change.
- A result field never replaces a field of the source: `jumlah` becomes `jumlah_2` when the name is taken.

### Jobs (`analysis`, `routes::analyses`)

- `POST /api/analyses` checks the request and queues a job; `GET /api/analyses/{id}` gives its state to the person who started it (404 for anyone else). It needs `content:create`.
- The job writes the dataset, its features and its own end in one transaction, so a failed job leaves nothing behind.
- Limits: at most 3 jobs per user at once, `GEOHUB_IMPORT_MAX_ROWS` features per input and `GEOHUB_IMPORT_TIMEOUT_SECS` per query. Jobs share `GEOHUB_IMPORT_CONCURRENCY` with file imports and exports, so heavy work on the database stays bounded.
- A job whose API process stopped is marked as failed after 2 minutes without a heartbeat. Job rows are removed after a day.
- Audit: `analysis.ok` and `analysis.error`, with the settings.

### Access

- Inputs are read like everywhere else: `acl::dataset_access`, then the row predicate and the field list. Only what the caller may see is counted or copied, and access is checked again when the job starts.
- The result is private and belongs to the caller. It is a copy, so sharing it shows data derived from the sources to people who may not open those; the page says so.
- `config.analysis` keeps the tool, the settings, the ids of the sources and the time. It cannot be changed through the assets API. It holds no titles, so a shared result does not tell the name of a source someone cannot open.

### UI

- *Buat Baru → Dari analisis* (Create → From an analysis) in the Catalogue.
- *Analisis spasial* (Spatial analysis) among the map tools of Map Studio. It is a dialog, so unsaved changes of the map stay, and *Tambahkan ke peta* (Add to the map) puts the result on it.
- The job goes on when the page or dialog is closed; the result appears in the Catalogue.
- *Ringkasan* (Overview) of the result says how it was made, with links to the sources.

## Decisions

- **In PostGIS, not in the browser** (Turf.js): a browser holds at most 50,000 features and loses the result with the tab.
- **A copy, not a live layer**: a live one would be computed again for every viewer. Run the analysis again to refresh it.

## Limits

- Not yet: clip, intersect, dissolve by field, join by location, density, geocoding and routes.
- A result does not follow its sources and cannot be scheduled.
- A dataset that mixes points, lines and polygons cannot be an input; tables neither.
- A running job cannot be cancelled.

## Tests

- Unit tests in `apps/api/src/analysis/mod.rs` and `apps/web/src/services/api/analysis.test.ts`.
- E2E `analysis_reads_what_the_caller_may_read`: counts, statistics, lengths and distances against known geometry, row and field policies, and that failures leave no dataset.

## Code

`apps/api/src/analysis/`, `apps/api/src/routes/analyses.rs`, `apps/api/migrations/0018_analyses.sql`, `apps/web/src/components/analysis/`, `apps/web/src/services/api/analysis.ts`
