# Try generated data in the current repository

Use an [isolated trial](trial-copy.md) by default. Adding test data to your working file can send generated records to connected peers and backup destinations. Previously delivered copies can remain after cleanup.

## Steps

1. Save or discard your pending edits. Close other windows using this file.
2. Open **File options** (…) and activate the version seven times to reveal **Developer**. Choose **Add test data here** only if you intend to change the current file.
3. Check the repository name, ID, revision, generated counts, pending sync changes and remote backup status. Check that you can keep a local safety backup.
4. Acknowledge the warning and choose **Back up and add**. Closing the review leaves the file unchanged.

## Result

Daymark verifies and pins a recovery copy before committing the displayed batch as one change. The new records can appear in ordinary sync and backup runs. The generated seed contains no source text.

Use [selective removal](health-cleanup.md) to keep later edits. If the file or delivery settings changed during review, start a new review. If the backup cannot be verified, check available disk space. Protected files support [encrypted point recovery](health.md). In-place test batches require an unencrypted working file.
