# Nomenclature

GeoHub uses its own terms. Rough ArcGIS Online equivalents:

| GeoHub | ArcGIS Online | Notes |
|---|---|---|
| **Asset** | Item | One model for all content |
| `dataset` | Hosted Feature Layer | Vector data in the `features` table |
| `map` | Web Map | Map configuration (layers, basemap, view) |
| `service` | Map/Feature Service (external), shown as *Service* | WMS/WFS |
| `tile` | Tile layer (*Layanan tile* / Tile service) | WMTS, XYZ, TMS |
| `datasource` | Connection to a database or external service, shown as *Database*, or as *External service* for ArcGIS and REST | read-only |
| `file`, `app` | File, app | |
| `form` | Survey123 form | Questions over one dataset; the answers are in the dataset |
| **Catalogue** | My Content | Single-level personal folders, like My Content |
| **Team** | Group | Member roles: `member` / `manager` |
| **Organization** | Organization | |
| Roles `viewer` · `member` · `publisher` · `admin` | Viewer · User · Publisher · Administrator | |
| **Map Studio** | Map Viewer | |
| **GeoHub Field** | Field Maps / Survey123 | Offline PWA |
| **App Builder** | Experience Builder / Dashboards | Web apps built from widgets, assets of type `app` |
| **Field collection** (*Koleksi Field*) | Field Maps web map, offline area | A map, or forms without a map, offered to GeoHub Field with its own sharing: an asset of type `field`, *deployment* in the code |
| **Form Builder** | Survey123 Connect / web designer | Makes and publishes forms, assets of type `form` |

## One word per concept in the UI

| Concept | Indonesian | English | Not |
|---|---|---|---|
| Anything in the Catalogue | aset | asset | item, konten, content |
| The signed-in person's assets | Aset saya | My assets | Konten saya, My content |
| Assets outside any folder | Tanpa folder | No folder | akar, root |
| Kind of asset, geometry, layer | jenis | type | tipe (only for the data type of a field) |
| Attribute of a dataset | kolom | field | field in Indonesian (GeoHub *Field* is the app) |
| Uploaded or exported file | file | file | berkas |
| Layer | layer | layer | lapisan |
| Who can see an asset | akses | access | visibilitas, visibility |
| ArcGIS, OGC and REST connections | Layanan eksternal | External service | Layanan, Service |

The web UI is in Indonesian; UI labels in these docs are quoted as they appear, with an English gloss.
