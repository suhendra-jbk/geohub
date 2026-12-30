-- 3D models: a 3D Tiles archive stays one object in storage, and this lists where each file in it is.
ALTER TABLE assets DROP CONSTRAINT assets_asset_type_check;
ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check
    CHECK (asset_type IN ('map', 'dataset', 'service', 'tile', 'file', 'app', 'form', 'datasource', 'raster', 'field', 'model'));

CREATE TABLE model_files (
    asset_id    UUID   NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    path        TEXT   NOT NULL,
    byte_offset BIGINT NOT NULL,
    stored_size BIGINT NOT NULL,
    size        BIGINT NOT NULL,
    crc32       BIGINT NOT NULL,
    -- 'deflate': compressed by the archive; 'gzip': the file itself is gzip.
    encoding    TEXT   NOT NULL CHECK (encoding IN ('none', 'deflate', 'gzip')),
    PRIMARY KEY (asset_id, path)
);
