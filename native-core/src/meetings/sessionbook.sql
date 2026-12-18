-- Editable library versions. A citation keeps the original title and guidance.
CREATE TABLE agenda_template (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    guidance TEXT NOT NULL,
    category TEXT NOT NULL,
    position INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
) STRICT;
CREATE INDEX template_order ON agenda_template(archived,position);
CREATE TABLE point_template (
    point_id TEXT PRIMARY KEY REFERENCES point(id),
    template_id TEXT NOT NULL REFERENCES agenda_template(id),
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    guidance TEXT NOT NULL,
    category TEXT NOT NULL
) STRICT;
CREATE TABLE point_origin (
    point_id TEXT PRIMARY KEY REFERENCES point(id),
    source_id TEXT NOT NULL REFERENCES point(id),
    root_id TEXT NOT NULL REFERENCES point(id),
    destination_id TEXT NOT NULL REFERENCES meeting(id),
    FOREIGN KEY(destination_id, point_id) REFERENCES point(meeting_id, id),
    UNIQUE(root_id, destination_id)
) STRICT;
CREATE INDEX point_source ON point_origin(source_id);
CREATE TABLE meeting_series (
    meeting_id TEXT PRIMARY KEY REFERENCES meeting(id),
    series_id TEXT NOT NULL,
    original_day TEXT NOT NULL,
    cadence TEXT NOT NULL,
    UNIQUE(series_id, original_day)
) STRICT;
