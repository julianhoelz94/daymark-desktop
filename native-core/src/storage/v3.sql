-- A version 3 writer adds optional detail without changing record identities.
ALTER TABLE topic ADD COLUMN color TEXT NOT NULL DEFAULT '#24766C' CHECK(
    length(color)=7 AND substr(color,1,1)='#' AND substr(color,2) NOT GLOB '*[^0-9A-Fa-f]*'
);
ALTER TABLE topic ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));
ALTER TABLE topic ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE topic SET position=rowid;
ALTER TABLE meeting ADD COLUMN day TEXT;
ALTER TABLE meeting ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE meeting ADD COLUMN decision TEXT NOT NULL DEFAULT '';
ALTER TABLE point ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE point SET position=rowid;
ALTER TABLE task ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task ADD COLUMN focus INTEGER NOT NULL DEFAULT 0 CHECK(focus IN (0,1));
ALTER TABLE task ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1));
CREATE TABLE trial_batch (
    batch_id TEXT PRIMARY KEY,
    seed TEXT NOT NULL,
    anchor TEXT NOT NULL,
    generator INTEGER NOT NULL,
    initial_revision INTEGER NOT NULL REFERENCES revision(revision)
) STRICT;
UPDATE repository SET min_writer=3;
