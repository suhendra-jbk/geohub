# Features

What GeoHub can do, and what a comparable web GIS (ArcGIS Online) has that GeoHub does not have yet. `[x]` is in a released version or on `main` for the next one, `[ ]` is not there yet. An open item is a gap, not a commitment; what comes next is in [MILESTONES.md](MILESTONES.md#next).

## Progress

<!-- progress:start -->

| Area | Done | Items | |
|---|---|---|---|
| Accounts and security | 11 | 15 | 73% |
| Catalogue | 7 | 9 | 78% |
| Data | 10 | 15 | 67% |
| Data sources and integration | 8 | 12 | 67% |
| Map Studio | 10 | 14 | 71% |
| App Builder | 8 | 13 | 62% |
| GeoHub Field and forms | 9 | 17 | 53% |
| Analysis and location services | 5 | 8 | 63% |
| Operation | 5 | 8 | 63% |
| **Total** | 73 | 111 | 66% |

<!-- progress:end -->

The numbers count items and give each the same weight, so they show direction, not effort or importance. They also say nothing about how much a feature was used or load-tested.

**Keeping this up to date:** a pull request that ships or adds a feature ticks or adds its line here. Then run `bash scripts/feature-progress.sh`, which counts the table again.

## Accounts and security

Details: [access control](modules/access-control.md), [SSO and MFA](modules/sso-mfa.md)

- [x] Members with roles (viewer, member, publisher, admin) and extra privileges per person
- [x] Teams with managers
- [x] Private, organization and public access
- [x] Shares to people and teams, with an end date
- [x] Row and field policies per dataset
- [x] Two-step verification (TOTP) with recovery codes
- [x] Single sign-on (OpenID Connect)
- [x] Personal API keys, read-only and expiring
- [x] Integration keys, for other programs and chosen datasets only
- [x] Sessions per device
- [x] Audit log
- [ ] Two-step verification required by role
- [ ] Teams and roles taken from the sign-on provider
- [ ] Single sign-on with SAML
- [ ] Sharing between organizations

## Catalogue

Details: [assets and Catalogue](modules/assets-catalogue.md), [public home](modules/public-home.md), [branding](modules/branding.md)

- [x] One Catalogue for maps, datasets, rasters, services, files, apps and forms
- [x] Full-text search with filters, tags and favorites
- [x] Personal folders
- [x] Asset page with preview, data, sharing and settings
- [x] Public home page for visitors
- [x] Name, logo, favicon, accent color and hero of the organization
- [x] Indonesian and English, light and dark theme
- [ ] Folders inside folders, and shared folders
- [ ] Featured content on the public home page

## Data

Details: [datasets](modules/datasets.md), [relations](modules/relations.md), [feature history](modules/feature-history.md), [file import](modules/file-import.md), [file export](modules/file-export.md), [rasters](modules/raster.md)

- [x] Hosted point, line and polygon datasets, and tables
- [x] Schema editor with aliases, choice lists, ranges, defaults and required fields
- [x] Vector tiles made on request, under the same policies
- [x] Photos and files on features
- [x] One-to-many relations between a dataset and tables
- [x] History of every feature, restore, and the data as it was at a date
- [x] Import of Shapefile, GeoPackage, GeoJSON, KML/KMZ, CSV, Excel and DXF
- [x] Export to Shapefile, GeoPackage, KML, CSV, Excel and DXF, in a chosen coordinate system
- [x] Hosted rasters (Cloud Optimized GeoTIFF)
- [ ] Import into an existing dataset
- [ ] File Geodatabase
- [ ] Many-to-many and multi-level relations
- [ ] Hillshade, band math and other raster functions
- [x] 3D models (3D Tiles), uploaded and shown on maps
- [ ] BIM (IFC) and LiDAR (COPC)

## Data sources and integration

Details: [data sources](modules/data-sources.md), [OGC and QGIS](modules/ogc-qgis.md)

- [x] Connections to PostgreSQL/PostGIS, MySQL, SQL Server and SQLite
- [x] Connections to ArcGIS REST services and REST APIs
- [x] Live, view-only datasets read directly from the source
- [x] Datasets copied from a source on a schedule
- [x] WMS, WFS, WMTS, XYZ and TMS layers from elsewhere
- [x] OGC API Features output (read-only)
- [x] QGIS: view, clone and send edits with a plugin (acceptance in QGIS 4.4 is not finished)
- [x] WFS 2.0 output (read-only), for ArcGIS and older systems
- [ ] WMS or WMTS output
- [ ] Editing through OGC API Features
- [ ] Webhooks
- [ ] Oracle

## Map Studio

Details: [Map Studio](modules/map-studio.md)

- [x] Styles: single symbol, categories, color ramp and size ramp
- [x] Labels, templated pop-ups and filters
- [x] Calculated fields
- [x] Raster styling
- [x] Attribute table
- [x] Drawing and editing features, with snapping
- [x] Basemaps, bookmarks, measuring and screenshots
- [ ] Clustering and heat maps
- [ ] Related records in pop-ups
- [ ] Time slider
- [x] Printing to PDF or PNG with title, legend and scale
- [x] Sharing a public map as embed code
- [x] 3D buildings from a height field, and terrain from a DEM
- [ ] 3D scenes (models and point clouds on a globe)

## App Builder

Details: [App Builder](modules/app-builder.md)

- [x] Drag-and-drop editor with a desktop and a phone layout
- [x] 21 widgets for maps, data, charts, indicators and content
- [x] 8 templates
- [x] Maps from Map Studio, with their style
- [x] Filters, selection and map extent shared between widgets
- [x] Adding, changing and deleting records in an app
- [x] Public apps
- [ ] Drawing or moving features on the map of an app
- [ ] Hosted rasters in a map widget
- [ ] Live refresh while the app is open
- [ ] Draft of an app, apart from the published one
- [x] Sharing a public app as embed code
- [ ] Story pages (text and maps that follow the reader)

## GeoHub Field and forms

Details: [sync and Field](modules/sync-field.md), [forms](modules/forms.md)

- [x] App that installs from the browser and works offline
- [x] Collections with a map, or with forms alone
- [x] Adding and editing points, lines and polygons, with GPS and snapping
- [x] Photos, files and signatures
- [x] Records of related tables, such as inspections
- [x] Offline basemap of an area
- [x] Sync with conflicts that a person resolves, and a list of what was not sent
- [x] Unsaved forms survive closing the app
- [x] Form Builder with templates, conditions, required questions, defaults and versions
- [ ] Repeated questions
- [ ] Questions with several answers
- [ ] Calculated answers
- [ ] Barcode and QR code scanning
- [ ] Forms without signing in
- [ ] Assigning work to officers
- [ ] Tracking where officers are
- [ ] Offline satellite imagery

## Analysis and location services

Details: [spatial analysis](modules/analysis.md)

- [x] Length, area and distance in Map Studio
- [x] Buffer, in metres, with overlapping areas merged on request
- [x] Counts, lengths, areas and field statistics per area
- [x] Overlay: clip, intersect and dissolve
- [x] Attributes joined by location, from what a feature meets or the nearest
- [ ] Density and hot spots
- [ ] Address search (geocoding)
- [ ] Routes and travel time

## Operation

Details: [deployment](DEPLOYMENT.md), [runtime modes](modules/runtime-modes.md), [versioning](VERSIONING.md)

- [x] Runs on your own server with Docker Compose
- [x] Released images per version, with automatic database migrations
- [x] HTTPS with automatic certificates
- [x] Storage quota per organization
- [x] Health check
- [ ] Backups made by GeoHub itself
- [ ] Usage reports
- [ ] Load test with published results
