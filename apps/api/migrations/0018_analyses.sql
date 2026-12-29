-- Spatial analysis: background jobs that write their result as a new dataset.
-- Rows are removed after a day; what made a dataset stays in its `config.analysis`.
CREATE TABLE analyses (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id       UUID NOT NULL REFERENCES organizations ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users ON DELETE CASCADE,
    tool         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ok', 'error')),
    message      TEXT,
    result       JSONB,
    heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at  TIMESTAMPTZ
);
CREATE INDEX analyses_user_status_idx ON analyses(user_id, status);
CREATE INDEX analyses_created_idx ON analyses(created_at);
