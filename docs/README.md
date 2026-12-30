# GeoHub documentation

| Document | Content |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Containers, principles, API modules, data model |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Local development, testing, public URL, repository layout |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Environments, released images, install, update, rollback, backups |
| [NOMENCLATURE.md](NOMENCLATURE.md) | GeoHub terms and their ArcGIS Online equivalents |
| [FEATURES.md](FEATURES.md) | Checklist of what is there and what is not yet |
| [MILESTONES.md](MILESTONES.md) | What each version delivered, and what is next |
| [VERSIONING.md](VERSIONING.md) | Version numbering and how to publish a version |
| [MIGRATION.md](MIGRATION.md) | Moving from `geohub-cms`; cutting a layer over from ArcGIS |
| [../SECURITY.md](../SECURITY.md) | Security model |
| [../CHANGELOG.md](../CHANGELOG.md) | Changes per version |

## Modules

Each module page has the same sections: purpose, how it works, decisions, limits, tests and code.

| Module | Since | Page |
|---|---|---|
| Access control: identity, roles, sharing, row/column policies | 0.1.0 | [access-control.md](modules/access-control.md) |
| Assets and Catalogue | 0.1.0 | [assets-catalogue.md](modules/assets-catalogue.md) |
| Datasets: schema, tiles, files | 0.1.0 | [datasets.md](modules/datasets.md) |
| Sync protocol and GeoHub Field | 0.1.0 | [sync-field.md](modules/sync-field.md) |
| Forms | 0.19.0 | [forms.md](modules/forms.md) |
| Map Studio | 0.1.0 | [map-studio.md](modules/map-studio.md) |
| App Builder | 0.1.0 | [app-builder.md](modules/app-builder.md) |
| Feature history and sync conflicts | 0.2.0 | [feature-history.md](modules/feature-history.md) |
| Tables and asset relations | 0.3.0 | [relations.md](modules/relations.md) |
| Data sources and scheduled import | 0.4.0 | [data-sources.md](modules/data-sources.md) |
| Branding and theme | 0.5.0 | [branding.md](modules/branding.md) |
| OGC services and QGIS | 0.1.0 / 0.6.0 | [ogc-qgis.md](modules/ogc-qgis.md) |
| File import | 0.8.0 | [file-import.md](modules/file-import.md) |
| File export | 0.8.0 | [file-export.md](modules/file-export.md) |
| Hosted rasters | 0.9.0 | [raster.md](modules/raster.md) |
| 3D models | 0.22.0 | [models.md](modules/models.md) |
| Public home | 0.10.0 | [public-home.md](modules/public-home.md) |
| Embedding maps and apps in other sites | 0.21.0 | [embed.md](modules/embed.md) |
| Spatial analysis | 0.20.0 | [analysis.md](modules/analysis.md) |
| Development and production modes | 0.11.0 | [runtime-modes.md](modules/runtime-modes.md) |
| Single sign-on and two-step verification | 0.10.0 | [sso-mfa.md](modules/sso-mfa.md) |

## Writing a new module page

A feature that adds a module gets a page in `modules/` with the same sections, written as a description of the shipped behaviour. Record the design decisions there, including the alternatives that were rejected. List the module in this index and in `MILESTONES.md`.
