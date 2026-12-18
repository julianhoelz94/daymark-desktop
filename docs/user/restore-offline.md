# Restore a backup offline

Inspect a backup without signing in. Save an independent copy to keep both versions, or replace a matching open repository after reviewing the differences.

## Steps

1. Save your edits. In the app bar, open **•••** (**File options**) and choose **Back up**. Select an unused local filename ending in `.daymark-backup`. Note the verified revision, time and location. You can transfer that one file to another computer.
2. Choose **Restore backup** at startup or open **•••** and choose **Preview backup** in an open repository. Select the backup or a cleanly closed `.daymark` file. Check the repository, revision, counts and linked records. Plain files have no backup time.
3. Choose **Cancel preview** to return without changing either file. To keep both versions, choose **Save independent copy** and select a new `.daymark` filename. Save any open drafts before switching files.
4. To roll back, open the current repository and preview a backup of the same history. Check **Replacement target** and **Changes if replaced**. Close other windows using this file. Confirm **Replace open repository** to save a verified safety backup, then replace later edits.
5. For an older read-only file, choose **Upgrade with backup** when available.

## Result

An independent copy has new repository and history IDs. Links, planned days and unresolved sync conflicts stay intact. Nothing uploads or schedules reminders.

Drafts saved on this device can reappear under **Recovered draft** after replacement or when you reopen the original. Unsaved input may be lost.

If verification or replacement fails, keep the original. Look for your last verified backup at the saved location or a `Daymark-safety-*.daymark-backup` beside the repository. Preview it and check its revision before continuing. Never rename a partial file to recover it.
