-- Byte payloads remain in resource_blob. Every logical resource keeps its own name and format.
CREATE TABLE resource_format (
    resource_id TEXT PRIMARY KEY REFERENCES resource(id),
    kind TEXT NOT NULL CHECK(kind IN ('bookmark','snippet','code','table','image','file')),
    mime TEXT NOT NULL CHECK(length(mime) BETWEEN 3 AND 128),
    filename TEXT CHECK(length(filename) BETWEEN 1 AND 255),
    CHECK((kind IN ('file','image')) = (filename IS NOT NULL))
) STRICT;
CREATE TABLE meeting_resource (
    meeting_id TEXT NOT NULL REFERENCES meeting(id),
    resource_id TEXT NOT NULL REFERENCES resource(id),
    PRIMARY KEY(meeting_id,resource_id)
) STRICT;
CREATE INDEX resource_meetings ON meeting_resource(resource_id,meeting_id);
CREATE TABLE note_resource (
    meeting_id TEXT NOT NULL REFERENCES meeting(id),
    resource_id TEXT NOT NULL REFERENCES resource(id),
    PRIMARY KEY(meeting_id,resource_id)
) STRICT;
CREATE INDEX resource_notes ON note_resource(resource_id,meeting_id);
