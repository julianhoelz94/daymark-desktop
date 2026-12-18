-- Cross-row invariants complement SQLite's own CHECK and foreign key verification.
WITH calendar(day) AS (
    SELECT day FROM planned_day
    UNION ALL SELECT due_day FROM occurrence WHERE due_day IS NOT NULL
)
SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
    OR (SELECT count(*) FROM revision) <> (SELECT head_revision + 1 FROM repository)
    OR (SELECT count(*) FROM change_record) <> (SELECT head_revision FROM repository)
    OR EXISTS(
        SELECT 1 FROM revision JOIN change_record USING(change_id)
        WHERE base_revision <> revision - 1
    )
    OR EXISTS(
        SELECT 1 FROM task
        WHERE NOT EXISTS(SELECT 1 FROM occurrence WHERE task_id = task.id)
    )
    OR EXISTS(
        SELECT 1 FROM calendar
        WHERE date(day, '+0 days') IS NOT day OR substr(day, 1, 4) = '0000'
    )
    OR EXISTS(
        SELECT 1 FROM mutation_receipt, repository
        WHERE json_extract(request, '$.mutationId') IS NOT mutation_id
           OR json_extract(result, '$.repositoryId') IS NOT repository_id
           OR json_extract(result, '$.revision') IS NOT result_revision
    )
