-- Daymark portable schema. Never edit an applied migration.
CREATE TABLE repository (
    repository_id TEXT PRIMARY KEY,
    history_id TEXT NOT NULL UNIQUE CHECK(history_id <> repository_id),
    head_revision INTEGER NOT NULL REFERENCES revision(revision) DEFERRABLE INITIALLY DEFERRED,
    schema_version INTEGER NOT NULL CHECK(schema_version > 0),
    min_reader INTEGER NOT NULL DEFAULT 1 CHECK(min_reader > 0),
    min_writer INTEGER NOT NULL DEFAULT 1 CHECK(min_writer > 0),
    reader_features INTEGER NOT NULL DEFAULT 0,
    writer_features INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX one_repository ON repository((1));
CREATE TABLE schema_history (
    version INTEGER PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE TABLE change_record (
    change_id TEXT PRIMARY KEY,
    history_id TEXT NOT NULL REFERENCES repository(history_id) ON UPDATE CASCADE,
    operation TEXT NOT NULL,
    affected_id TEXT NOT NULL,
    base_revision INTEGER NOT NULL REFERENCES revision(revision)
) STRICT;
CREATE INDEX change_target ON change_record(affected_id);
CREATE TABLE revision (
    revision INTEGER PRIMARY KEY CHECK(revision BETWEEN 0 AND 9007199254740991),
    change_id TEXT UNIQUE REFERENCES change_record(change_id),
    CHECK((revision = 0) = (change_id IS NULL))
) STRICT;
CREATE TABLE mutation_receipt (
    mutation_id TEXT PRIMARY KEY,
    request TEXT NOT NULL CHECK(json_valid(request)),
    result_revision INTEGER NOT NULL REFERENCES revision(revision),
    result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
CREATE TABLE topic (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK(length(trim(title)) > 0)
) STRICT;
CREATE TABLE meeting (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL REFERENCES topic(id),
    title TEXT NOT NULL CHECK(length(trim(title)) > 0)
) STRICT;
CREATE INDEX topic_meetings ON meeting(topic_id, id);
CREATE TABLE point (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meeting(id),
    text TEXT NOT NULL CHECK(length(trim(text)) > 0),
    UNIQUE(meeting_id, id)
) STRICT;
CREATE TABLE reply (
    id TEXT PRIMARY KEY,
    point_id TEXT NOT NULL REFERENCES point(id),
    text TEXT NOT NULL CHECK(length(trim(text)) > 0),
    UNIQUE(point_id, id)
) STRICT;
CREATE TABLE task (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL REFERENCES topic(id),
    title TEXT NOT NULL CHECK(length(trim(title)) > 0)
) STRICT;
CREATE INDEX topic_tasks ON task(topic_id, id);
CREATE TABLE occurrence (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES task(id),
    status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','in_progress','waiting','completed','not_relevant')),
    due_day TEXT,
    original_key TEXT,
    UNIQUE(task_id, original_key)
) STRICT;
CREATE INDEX deadlines ON occurrence(due_day, id);
CREATE TABLE planned_day (
    occurrence_id TEXT NOT NULL REFERENCES occurrence(id),
    day TEXT NOT NULL,
    PRIMARY KEY(occurrence_id, day)
) STRICT;
CREATE INDEX calendar_days ON planned_day(day, occurrence_id);
CREATE TABLE meeting_task (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('action','agenda')),
    meeting_id TEXT NOT NULL REFERENCES meeting(id),
    point_id TEXT,
    reply_id TEXT,
    task_id TEXT NOT NULL REFERENCES task(id),
    FOREIGN KEY(meeting_id, point_id) REFERENCES point(meeting_id, id),
    FOREIGN KEY(point_id, reply_id) REFERENCES reply(point_id, id),
    CHECK(reply_id IS NULL OR point_id IS NOT NULL),
    CHECK(kind <> 'agenda' OR (point_id IS NOT NULL AND reply_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX agenda_once ON meeting_task(point_id, task_id) WHERE kind = 'agenda';
CREATE UNIQUE INDEX origin_once ON meeting_task(task_id) WHERE kind = 'action';
CREATE INDEX meeting_actions ON meeting_task(meeting_id, kind, task_id);
CREATE INDEX task_origins ON meeting_task(task_id, kind, meeting_id);
CREATE INDEX point_backlinks ON meeting_task(point_id);
CREATE INDEX reply_backlinks ON meeting_task(reply_id);
CREATE TABLE resource_blob (
    hash TEXT PRIMARY KEY,
    bytes BLOB NOT NULL,
    length INTEGER NOT NULL CHECK(length = length(bytes))
) STRICT;
CREATE TABLE resource (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL REFERENCES topic(id),
    title TEXT NOT NULL,
    hash TEXT NOT NULL REFERENCES resource_blob(hash)
) STRICT;
CREATE INDEX topic_resources ON resource(topic_id, id);
CREATE INDEX shared_bytes ON resource(hash);
CREATE TABLE task_resource (
    task_id TEXT NOT NULL REFERENCES task(id),
    resource_id TEXT NOT NULL REFERENCES resource(id),
    PRIMARY KEY(task_id, resource_id)
) STRICT;
