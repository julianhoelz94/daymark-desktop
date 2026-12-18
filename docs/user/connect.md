# Sync with WebDAV

Use one verified WebDAV location for the same repository on two devices. Keep a separate backup. A second device needs the same repository and history, plus the original transfer keys.

## Steps

1. Save a local backup. Prepare [transfer keys](protection.md) and store the recovery key separately. On each device, open [Remote backups](remote-backups.md) and test the same HTTPS folder.
2. Open **Sync center** and choose **WebDAV**. If the server cannot reject stale writes, keep using dated backups. Do not copy an open repository into a shared folder.
3. Compare the repository, history, destination fingerprint and size. Choose **Enable sync** only if these match. Each exchange can download and upload a full encrypted snapshot.
4. Choose **Sync now** on the first device. Check **Last confirmed** before connecting the second device. Repeat the checks there. Test one small change in each direction.
5. If changes compete, [review both versions](reconcile.md). For a missing or damaged remote file, keep both local copies and check the destination before reconnecting.

## Result

Local work remains available offline. Pending changes stay on the device until confirmed. **Disconnect** stops live sync. Scheduled backups have separate controls.
