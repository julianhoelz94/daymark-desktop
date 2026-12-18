-- A committed command is the unit of history. Binary payloads remain in resource_blob.
CREATE TABLE timeline_event (
    revision INTEGER PRIMARY KEY REFERENCES revision(revision),
    action TEXT NOT NULL,
    device_id TEXT NOT NULL,
    recorded_ms INTEGER NOT NULL,
    undo_of INTEGER UNIQUE REFERENCES timeline_event(revision) CHECK(undo_of < revision)
) STRICT;
CREATE TABLE timeline_delta (
    revision INTEGER NOT NULL REFERENCES timeline_event(revision),
    seq INTEGER NOT NULL,
    entity TEXT NOT NULL,
    previous TEXT CHECK(previous IS NULL OR json_valid(previous)),
    latest TEXT CHECK(latest IS NULL OR json_valid(latest)),
    meeting_id TEXT,
    occurrence_id TEXT,
    PRIMARY KEY(revision,seq),
    CHECK(previous IS NOT NULL OR latest IS NOT NULL)
) STRICT;
CREATE INDEX timeline_meeting ON timeline_delta(meeting_id, revision);
CREATE INDEX timeline_occurrence ON timeline_delta(occurrence_id, revision);
CREATE TABLE meeting_done (
    meeting_id TEXT PRIMARY KEY REFERENCES meeting(id),
    completed_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE recycle_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3650)
) STRICT;
CREATE TABLE recycle (
    kind TEXT NOT NULL CHECK(kind IN ('meeting','task','occurrence','reply')),
    id TEXT NOT NULL,
    revision INTEGER NOT NULL REFERENCES revision(revision) DEFERRABLE INITIALLY DEFERRED,
    deleted_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL CHECK(expires_ms>deleted_ms),
    name TEXT NOT NULL,
    PRIMARY KEY(kind,id)
) STRICT;
CREATE INDEX recycle_expires ON recycle(expires_ms);
