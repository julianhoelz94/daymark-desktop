-- Reverse attachment lookup for verified copies.
CREATE INDEX idx_task_resource ON task_resource(resource_id, task_id);
