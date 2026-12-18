# Check a repository and recover an earlier revision

Keep the original file and reconstruct work in a separate, disconnected copy. Recovery needs an intact run of saved changes or a verified backup.

## Steps

1. Save pending edits. In **File options**, choose **Health and recovery**. If the file cannot open, choose **Check a closed file** on the start screen instead. Unlock encrypted work with your normal key or recovery file first.
2. Check the source, meeting links, recurrence keys and attachment checksums. Missing search or display caches can be rebuilt. A failed source check needs an [older verified backup](restore-offline.md).
3. Review the revision range and expand **Recent revision times**. Enter the revision just before the unwanted change. Choose **Review this point**. For older work, choose a revision under **Verified local snapshots** when available, or choose **Compare a backup**.
4. Check which records would change. Cancel to leave both versions untouched. To continue, acknowledge the comparison and choose **Save recovered copy**. Pick a new filename.

## Result

The current file stays open. Daymark rebuilds indexes only in the verified copy. Open the recovered copy separately to check meetings, replies, links and attachments. Encrypted copies use the same keys. New copies retain pending conflict reviews without reconnecting to a sync service. A new copy can have a shorter recovery range because it no longer keeps the original edit receipts.

If a change is missing, choose a revision in the displayed range or inspect a complete backup. Daymark never fills a gap by guessing. Share only a [reviewed diagnostic summary](health-diagnostics.md).
