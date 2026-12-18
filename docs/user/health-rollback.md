# Recover a whole pre-batch version

Open the state before adding [test data](health-fixtures.md) without overwriting newer work.

## Steps

1. On the original device, save pending work and choose **File options → Backups → Test data recovery**. Find the batch by ID and revision.
2. Choose **Review full recovery**. Check every group of added, removed and changed records. A complete recovery omits all later changes, including your own edits.
3. Close the dialog to cancel. To continue, acknowledge the comparison and choose **Save recovered copy**. Select an unused filename.
4. Open that file separately. Compare the original meetings, tasks and links against the newer file before deciding which to keep.

## Result

The original file remains open. Daymark first saves current work in an additional safety image. The recovered repository has new identifiers and no inherited sync connection.

If the pin is missing or damaged, leave your current file intact. Use [point recovery](health.md) or inspect a [verified backup](restore-offline.md). To retain later edits, consider [selective removal](health-cleanup.md) instead.
