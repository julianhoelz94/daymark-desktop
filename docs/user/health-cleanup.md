# Remove unchanged test records

Remove an approved batch without discarding unrelated work. If someone edited a generated task, Daymark keeps the task, its dates and the records needed by its remaining links.

## Steps

1. Save pending work. Open **File options → Backups → Test data recovery** on the device that added the batch.
2. Match the batch ID and revision. Choose **Review selective removal**.
3. Read each **Remove** and **Keep** row. An edited meeting, a new link or a shared resource can require several related records to stay together.
4. Acknowledge the selection and choose **Back up and remove**. If you want to keep everything, close the review instead.

## Result

Approved removals form a new change that follows ordinary synchronization. User additions, edited groups and referenced attachments remain. Older backups and previously delivered versions can still contain the original records.

If all groups must stay, review the [original pre-batch image](health-rollback.md) in a separate file. Keep using the current file until you have checked all later work.
