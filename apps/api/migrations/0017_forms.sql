-- Forms (`routes::forms`): questions laid over a dataset. Answers are features or rows of that dataset.
--
-- Until now `form` was accepted as another name for a dataset, without any UI to create one. Assets
-- made that way through the API keep their rows, schema and policies as what they were: datasets.
UPDATE assets SET asset_type = 'dataset' WHERE asset_type = 'form';

CREATE TABLE forms (
    asset_id           UUID PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    -- NULL before the first publish, and again after the dataset was deleted.
    dataset_id         UUID REFERENCES assets(id) ON DELETE SET NULL,
    draft              JSONB NOT NULL,
    -- Goes up with every saved draft.
    revision           INTEGER NOT NULL DEFAULT 1,
    published_version  INTEGER,
    -- The draft revision that was published: publishing it again changes nothing.
    published_revision INTEGER,
    -- Ids of questions that were published and then removed, with their type.
    retired            JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX forms_dataset ON forms (dataset_id);

CREATE TABLE form_versions (
    form_id      UUID NOT NULL REFERENCES forms(asset_id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    definition   JSONB NOT NULL,
    published_by UUID REFERENCES users(id) ON DELETE SET NULL,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (form_id, version)
);

-- The question a photo or signature answers. NULL: attached to the feature as a whole.
ALTER TABLE attachments ADD COLUMN question_id TEXT;
