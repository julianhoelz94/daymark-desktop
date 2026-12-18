-- Structural parents and independent references have distinct meanings.
CREATE TABLE task_edge (
    task_id TEXT PRIMARY KEY REFERENCES task(id),
    parent_id TEXT REFERENCES task(id),
    follows_id TEXT REFERENCES task(id),
    hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
    CHECK(parent_id IS NULL OR (parent_id<>task_id AND follows_id IS NULL)),
    CHECK(follows_id IS NULL OR follows_id<>task_id)
) STRICT;
CREATE INDEX task_children ON task_edge(parent_id);
CREATE INDEX task_follow_ups ON task_edge(follows_id);
-- The task is the series. occurrence.original_key remains immutable across plan changes.
CREATE TABLE task_series (
    task_id TEXT PRIMARY KEY REFERENCES task(id),
    rule TEXT NOT NULL CHECK(json_valid(rule)),
    through_day TEXT NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0 CHECK(ended IN (0,1))
) STRICT;
CREATE TABLE occurrence_skip (
    occurrence_id TEXT PRIMARY KEY REFERENCES occurrence(id)
) STRICT;
