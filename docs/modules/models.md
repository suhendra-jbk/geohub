# 3D models

Since 0.22.0. Related: [Hosted rasters](raster.md), [Map Studio](map-studio.md), [access control](access-control.md).

## Purpose

Host a 3D model of an area or a building (drone photogrammetry, a city model) as a `model` asset, in the format 3D Tiles, and show it on maps.

## How it works

- **Upload**: *Buat Baru → Model 3D* (`/catalogue/asset/add-model`) creates a `model` asset and uploads one `.zip` or `.3tz` with the asset file flow (`/upload`, `/upload/complete`), then calls `POST /api/assets/{id}/model`. The upload is capped by `MAX_UPLOAD_BYTES` (512 MB by default).
- **Processing** (`routes::models`, `tiles3d.rs`): a background task under the shared ingest permits copies the archive to the scratch directory and reads its list of files. `model_files` gets the path, offset, size and checksum of each. `config.model` records `status` (`processing`, `ready` or `error`), `message`, `version`, `files`, `bounds` (EPSG:4326) and `heights`, and the asset gets its `extent`. A `processing` asset older than one hour can be processed again.
- **Reading**: `GET /api/assets/{id}/model/{path}` checks the asset's access on every request (404 without access) and fetches only the bytes of that file from storage. Paths are relative to `tileset.json`, so the tiles find each other. A file the archive compressed is sent as it is stored, framed as gzip, and the browser decompresses it.
- **Replacing the file** removes the rows of the old archive in the same transaction.
- **Audit**: `model.processed` and `model.error`.

## On the map

A model is a layer of Map Studio like any other (`itemType: 'model'`), and appears in apps, embedded maps, public maps and the preview on its details page.

- **Drawing** (`lib/modelLayer.ts`, `lib/model3d.ts`): a MapLibre custom layer with `3d-tiles-renderer` and three.js on the map's own WebGL context, so buildings and terrain hide what is behind them. That code (about 200 KB compressed) is fetched when a map first shows a model.
- **Height** (*Style → Height*, saved as `model`): the lowest point of the model is put on the ground of the map, which is the lowest [terrain](map-studio.md#buildings-and-terrain-in-3d) under it, or zero. *Raise or lower* moves it from there.
- **Pictures** (`lib/modelTextures.ts`): converters often leave the pictures of the coarse levels in full. The overview of a WebODM model of 60 ha took 4.5 GB of graphics memory, and most of it never appeared. Each tile's pictures are shrunk to the detail that can be seen before it gives way to a finer one.
- **Memory**: the tiles of all models together may take 1 GB, or 500 MB where the browser reports less than 8 GB of memory. Tiles beyond that wait. MapLibre does not tell a layer that its map is closed, so the layer listens for that itself and gives its tiles back.
- **Access**: tiles are read through the API client. The session token goes to the files of the model and to no other address. Separate picture files beside a `.gltf` are read without it, so they appear only for public models; `.b3dm` and `.glb` hold their pictures inside.
- Not in print, which is flat, and not in GeoHub Field.

## What an archive needs

- `tileset.json` at the top or in a folder; the one nearest to the top is the model. Two at the same level are refused, except in the full archive of a WebODM task: its textured model (`3d_tiles/model`) is used and its point cloud is left out.
- Coordinates. A model in local coordinates is refused, because there is no place on the map for it.
- Entries stored as they are or with Deflate, the two that every ZIP program uses. Zstandard, which `.3tz` allows, is refused with a message.
- At most 200,000 files.

**From WebODM**: a task makes 3D Tiles only with the option `3d-tiles`, which is off by default. A finished task can be restarted from *Postprocess* with the option on. Download the textured model as 3D Tiles; the `.glb` of a task is not enough, because its textures take gigabytes of graphics memory when they are not divided into tiles.

`heights` are metres above the WGS84 ellipsoid, as 3D Tiles stores them. That is not the height above sea level.

## Decisions

- **The archive stays one object.** A model has thousands of small files. As separate objects, uploading, deleting and counting them against the quota would each need its own bookkeeping, and a failed run would leave some behind.
- **Reads go through the API,** not presigned URLs, for the same reasons as [rasters](raster.md#decisions).
- **Only harmless content types.** An archive can hold any file; what is not a known tile, texture or JSON is sent as `application/octet-stream` with `nosniff`.

## Limits

- Access is per asset (ACL); a model has no row or field policies.
- Not yet: attributes of its parts, KTX2 pictures, placing a model without coordinates, BIM (IFC) and LiDAR (COPC).
