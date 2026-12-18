-- New records appear last. Names, titles and reply text are never identity keys.
-- Version 1 exposes a task's first occurrence status for non-recurring work.
SELECT json_object(
  'repositoryId', repository_id,
  'revision', head_revision,
  'topicIds', json((SELECT json_group_array(id ORDER BY position,rowid) FROM topic)),
  'topics', json((SELECT json_group_array(json_object('id',id,'title',title,'color',color,'archived',json(iif(archived,'true','false'))) ORDER BY position,rowid) FROM topic)),
  'meetings', json((SELECT json_group_array(json_object(
    'id', id, 'title', title, 'topicId', topic_id, 'day',day,'note',note,'decision',decision
  ) ORDER BY rowid) FROM meeting)),
  'points', json((SELECT json_group_array(json_object(
    'id', id, 'text', text, 'meetingId', meeting_id, 'awaitingReply',json(iif(EXISTS(SELECT 1 FROM reply r WHERE r.point_id=point.id AND length(trim(r.text))>0),'false','true'))
  ) ORDER BY position,rowid) FROM point)),
  'replies', json((SELECT json_group_array(json_object(
    'id', id, 'text', text, 'pointId', point_id
  ) ORDER BY rowid) FROM reply)),
  'tasks', json((SELECT json_group_array(json_object(
    'id', t.id, 'title', t.title, 'topicId', t.topic_id, 'priority',t.priority,'focus',json(iif(t.focus,'true','false')),
    'status', COALESCE((SELECT status FROM occurrence WHERE task_id=t.id ORDER BY rowid LIMIT 1), 'todo')
  ) ORDER BY t.rowid) FROM task AS t WHERE t.deleted=0)),
  'occurrences', json((SELECT json_group_array(json_object(
    'id', o.id, 'taskId', o.task_id, 'due', o.due_day,'status',o.status,'originalKey',o.original_key,
    'planned', json((SELECT json_group_array(day ORDER BY day) FROM planned_day WHERE occurrence_id=o.id))
  ) ORDER BY o.rowid) FROM occurrence AS o JOIN task live ON live.id=o.task_id WHERE live.deleted=0)),
  'images', json((SELECT json_group_array(json_object(
    'taskId', linked.task_id, 'hash', blob.hash, 'size', blob.length
  ) ORDER BY linked.rowid)
  FROM task_resource linked
  JOIN resource r ON r.id=linked.resource_id
  JOIN resource_blob blob ON blob.hash=r.hash
  WHERE linked.task_id IN (SELECT id FROM task WHERE deleted=0) AND substr(blob.bytes,1,8)=X'89504E470D0A1A0A')),
  'links', json((SELECT json_group_array(json_object(
    'kind', kind, 'meetingId', meeting_id, 'taskId', task_id, 'pointId', point_id, 'replyId', reply_id
  ) ORDER BY rowid) FROM meeting_task WHERE task_id IN (SELECT id FROM task WHERE deleted=0)))
) FROM repository
