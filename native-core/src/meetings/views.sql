-- Goals refer to work by stable ID. A task may support several goals.
CREATE TABLE goal (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160)
) STRICT;
CREATE TABLE goal_task (
    goal_id TEXT NOT NULL REFERENCES goal(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    PRIMARY KEY(goal_id,task_id)
) STRICT;
CREATE TABLE task_estimate (
    task_id TEXT PRIMARY KEY REFERENCES task(id) ON DELETE CASCADE,
    minutes INTEGER NOT NULL CHECK(minutes BETWEEN 0 AND 1440)
) STRICT;
