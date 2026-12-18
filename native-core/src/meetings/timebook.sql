-- Local calendar dates own the report, never a timer or a UTC conversion.
CREATE TABLE daily_hours(
    day TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    minutes INTEGER NOT NULL CHECK(minutes BETWEEN 0 AND 1440)
) STRICT;
CREATE TABLE hours_reminder(
    device_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK(mode IN ('evening','morning'))
) STRICT;
CREATE TABLE hours_notice(
    device_id TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY(device_id,day)
) STRICT;
CREATE TABLE focus_session(
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    occurrence_id TEXT NOT NULL REFERENCES occurrence(id) ON DELETE CASCADE,
    started INTEGER NOT NULL,
    stopped INTEGER CHECK(stopped>=started)
) STRICT;
CREATE UNIQUE INDEX one_focus ON focus_session(device_id) WHERE stopped IS NULL;
