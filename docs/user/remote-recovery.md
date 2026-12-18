# Recover an online backup offline

Download an encrypted, verified file that you can reopen without the provider. Keep the matching recovery key available.

## Steps

1. Open a new disposable local file. In **File protection**, select **Load transfer key**, choose **Separate recovery key** and load the key that protected this backup. Keep the original file safe.
2. [Connect the same provider](remote-backups.md) to the same folder and account. Leave scheduled uploads off.
3. Open **Remote backups** and expand **Verified versions**. Choose **Find other versions**. A newly discovered name stays unverified until Daymark checks the download.
4. Choose **Verify and download** for the intended version. Select an unused file name ending in `.daymark`. Wait for verification to finish.
5. Disconnect the provider and close the temporary file. Choose **Open protected file**, select the downloaded copy and use the matching recovery key. Check meetings, tasks and attachments before resuming work.

## Result

The downloaded file opens offline. Provider credentials and pending uploads do not travel with it. Keep the original and the recovery copy separate. They share the same repository identity.

If verification fails, check that the key matches the version. An older copy might need an earlier key. Try another complete version without overwriting your current work.
