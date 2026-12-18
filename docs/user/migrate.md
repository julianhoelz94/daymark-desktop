# Review generated files and create a pilot

Preview a separate copy of a [generated folder](../technical/migrate.md) offline. Use fictional data only. The importer supports a defined rehearsal format. Keep the originals for recovery.

## Steps

1. Close the generator and its database. Open an ordinary writable Daymark file. Finish drafts and close its other windows.
2. In the file menu choose **Import generated files…** and **Preview folder**. Select the folder containing Daymark and the hidden configuration folder.
3. If prompted, choose **Use Markdown** or **Use SQLite** according to the active task store. Daymark skips archived and inactive copies.
4. Check counts, topic assignments, boards and **Source identities and desktop IDs**. To correct a folder label, expand **Review topic names**, change it and choose **Review topic names** again. Leave a name empty to skip that folder.
5. Inspect every warning. Daymark skips attachments with hidden names, database paths or configuration filenames. The cutover backup still copies the entire folder. Duplicate titles remain separate. Missing files, repeated IDs and invalid records may leave gaps. Choose **Defer and close** to repair the generated copy and start again.
6. If satisfied, acknowledge any omissions and approve a readable local file. Choose **Create pilot…** and a new filename outside the source.

## Result

Daymark verifies the new file offline. The current file stays open. Close it and open the pilot to inspect imported links, notes and dates. Keep the pilot for [cutover](migrate-cutover.md). Its **Last import report** shows the original mapping and opens the corresponding topic boards.

If the folder changes, pause both copies and preview again. Never resume from an interrupted staging file.
