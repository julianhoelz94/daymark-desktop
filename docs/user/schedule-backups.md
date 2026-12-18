# Schedule local backups

Daymark checks an open repository daily and saves a verified copy when the last saved change differs from the previous backup. Missed checks run when you reopen the file. One disk cannot protect against device loss.

## Steps

1. Save your changes. In the app bar, open **•••** (**File options**) and choose **Backups** to see the local folder, last verified revision, next check, pending work and any error.
2. Choose **Add destination** for a second local folder or removable drive. Choose **Back up now** to save an extra copy there. Manual versions stay out of automatic cleanup.
3. Under **Schedule and retention**, set the interval in hours and the daily, weekly and monthly counts for this folder. Choose **Apply settings**. Reducing the counts can remove older automatic versions.
4. Open **Verified versions** and choose **Pin** to protect an automatic copy. Use **Restore from file…** to [preview or recover a version](restore-offline.md).

## Result

Each folder keeps the newest automatic backup from 14 days, 8 weeks and 12 months with changes. One file can count for all three. For example, a Sunday backup at month end can cover that day, week and month. The newest verified copy remains protected even with all counts at zero. Periods use UTC. Times on screen use your device clock.

If a drive is missing, keep editing. Reconnect the original drive, then choose **Retry pending backup** or leave the repository open for a minute. Choose **Refresh status** to check the result. **Remove destination** stops retries and leaves existing files intact.

Keep these unencrypted backups in private folders. Trial copies and read-only previews have no automatic schedule.
