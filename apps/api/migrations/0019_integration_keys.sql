-- API keys for other programs: read-only, for /ogc only, and only for the chosen datasets.
-- Existing keys stay as they are.
ALTER TABLE api_keys
    ADD COLUMN scope TEXT NOT NULL DEFAULT 'full' CHECK (scope IN ('full', 'integration')),
    ADD CONSTRAINT api_keys_integration_read_only CHECK (scope = 'full' OR read_only);

-- A key whose datasets are all deleted stays an integration key and opens nothing.
CREATE TABLE api_key_datasets (
    key_id   UUID NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    PRIMARY KEY (key_id, asset_id)
);
CREATE INDEX api_key_datasets_asset_idx ON api_key_datasets(asset_id);
