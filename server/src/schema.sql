-- Each history is ordered under its repository row lock. Advance the epoch after a restore.
CREATE TABLE IF NOT EXISTS relay_repository (
  repository uuid PRIMARY KEY,
  history uuid NOT NULL,
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  principal text NOT NULL,
  head bigint NOT NULL DEFAULT 0 CHECK(head >= 0)
);
CREATE TABLE IF NOT EXISTS relay_device (
  repository uuid NOT NULL REFERENCES relay_repository,
  device uuid NOT NULL,
  proof bytea NOT NULL CHECK(octet_length(proof)=32),
  enrolled_epoch uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('active','pending','revoked')),
  seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(repository,device)
);
CREATE TABLE IF NOT EXISTS relay_chunk (
  repository uuid NOT NULL REFERENCES relay_repository,
  digest text NOT NULL,
  payload bytea NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 524288),
  PRIMARY KEY(repository,digest),
  CHECK(digest=encode(sha256(payload),'hex'))
);
CREATE TABLE IF NOT EXISTS relay_delivery (
  repository uuid NOT NULL,
  cursor bigint NOT NULL CHECK(cursor > 0),
  device uuid NOT NULL,
  ids uuid[] NOT NULL,
  chunks text[] NOT NULL,
  PRIMARY KEY(repository,cursor),
  FOREIGN KEY(repository,device) REFERENCES relay_device(repository,device)
);
CREATE TABLE IF NOT EXISTS relay_change (
  repository uuid NOT NULL,
  change uuid NOT NULL,
  cursor bigint NOT NULL,
  PRIMARY KEY(repository,change),
  FOREIGN KEY(repository,cursor) REFERENCES relay_delivery(repository,cursor)
);
CREATE TABLE IF NOT EXISTS relay_reference (
  repository uuid NOT NULL,
  cursor bigint NOT NULL,
  digest text NOT NULL,
  PRIMARY KEY(repository,cursor,digest),
  FOREIGN KEY(repository,cursor) REFERENCES relay_delivery(repository,cursor),
  FOREIGN KEY(repository,digest) REFERENCES relay_chunk(repository,digest)
);
