# Unlock or recover a protected file

Open an encrypted repository or downloaded protected copy offline, even if you have forgotten the passphrase.

## Steps

1. Work with a second copy of the `.daymark` file. Keep the original and the keys unchanged. Disconnect from the provider if you want to test offline recovery.
2. Choose **Open protected file**. For normal access choose **Opening key file** or **Opening key with passphrase file**. For recovery choose **Separate recovery key**.
3. Choose **Continue**, then the protected file. For a passphrase-protected opening key, select its passphrase file next. Finally, select the matching opening or recovery key.
4. Check a known meeting, task and attachment. For a lost device, revoke its access at the provider or sync service. Finish pending transfers and edits. Disconnect sync and remote backups and close other windows. Choose **File protection** and **Change both keys**. Save fresh opening and recovery files, then verify a new backup with the new recovery key.
5. Reconnect with a fresh destination and reauthorize only trusted devices. Give them the correct opening key through a separate secure channel. Keep old keys safely offline if you still need earlier copies.

## Result

A successful unlock displays the verified file. The recovery key needs neither the old passphrase nor a service account. Revocation cannot erase downloaded copies. They still open with their original keys.

If a write is unconfirmed, keep both sets of keys. Reopen and check the latest edit. If verification fails, try the previous keys or an earlier backup with its matching key. Losing both the working unlock route and the recovery key means permanent data loss.
