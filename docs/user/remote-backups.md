# Keep encrypted copies on WebDAV or Drive

Keep a separate recovery copy online while your work stays local. Both destinations start off. Connecting does not start uploads or sync.

## Steps

1. Open **File protection**. For a readable file, create or load transfer keys. Store the recovery key separately from both the computer and the online copies.
2. Open **Remote backups** in the file menu. Check the estimated first upload and choose a provider.
   - **WebDAV**. Enter the complete HTTPS folder URL. If needed, enter the username and choose a one-line UTF-8 application password file when prompted. **Test and connect WebDAV** checks a temporary file.
   - **Google Drive**. Choose a unique application folder. **Connect Google Drive** opens the system browser to request access to files created by or shared with Daymark. Approve only the intended account. Cancel any time.
3. Check the account and folder, then choose **Back up now**. For regular copies, open **Schedule and retention**, enable **Schedule while open** and apply. The defaults keep 14 daily, 8 weekly and 12 monthly recovery points. Pin important versions.
4. To change accounts, first finish pending deliveries. Disconnect WebDAV sync if active, then choose **Disconnect** and confirm. Existing copies stay online.

## Result

**Last verified** identifies a complete copy checked against the upload. A backup-only WebDAV server cannot safely rotate versions, so check space periodically. Manual and pinned versions stay protected.

After moving or restoring a file, check the account and folder. If the schedule paused, enable **Schedule while open** again only for the copy you intend to use.

If delivery stops, check storage, keys and permissions. **Retry pending backup** sends the same version. Local editing and other backups continue. For a new device, follow [offline recovery](remote-recovery.md).
