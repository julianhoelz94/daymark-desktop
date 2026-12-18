-- Topic-free captures are independent of their optional source and final destination.
-- Keep the original identities after a soft delete, migration or disconnected restore.
CREATE TABLE inbox (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 65536
        AND instr(body,char(0))=0 AND length(trim(body))>0),
    created_ms INTEGER NOT NULL CHECK(created_ms BETWEEN 0 AND 9007199254740991),
    origin_kind TEXT CHECK(origin_kind IN ('meeting','task','resource')),
    origin_id TEXT,
    filed_kind TEXT CHECK(filed_kind IN ('meeting','task','resource')),
    filed_id TEXT,
    CHECK((origin_kind IS NULL) = (origin_id IS NULL)),
    CHECK((filed_kind IS NULL) = (filed_id IS NULL))
) STRICT;
CREATE INDEX inbox_pending ON inbox(created_ms DESC,id) WHERE filed_kind IS NULL;
UPDATE repository SET min_writer=5,min_reader=5;
