# Protect a local file

Keep your saved work, attachments and manual backups encrypted without signing in. This preview still needs independent security review. Practice with disposable work first.

## Steps

1. From the picker, choose **Create protected file**. Ordinary **Create repository** keeps local storage readable.
2. Choose **Opening key file** for a separate file you must present to unlock. To protect that key with a passphrase as well, choose **Opening key with passphrase file**. Prepare a private UTF-8 text file containing one line of at least 12 characters. Use a long random phrase.
3. Choose **Continue**, then a new local `.daymark` destination. If prompted, select your passphrase file. Choose an unused filename for the opening key.
4. Save the **recovery key** on a different medium. It unlocks the file on its own. Keep both keys separate from the protected data and from each other. Keep a passphrase file apart from your opening key. Never send these files to support. On Windows check folder permissions before saving. Choose private media you control.
5. Make a manual backup and [practice recovery](protection-recovery.md). Close all windows for this file to lock it.

## Result

The saved repository and its manual backups require an appropriate key. Work is visible while open. A person with your recovery key can read the entire file. No account or provider can recreate lost keys.

For an existing readable repository, open **File protection**, create or load transfer keys, then choose **Save protected copy**. Verify that copy before relying on it. Load the original pair for connected destinations. To change it, finish transfers and disconnect first. The original, earlier backups and earlier draft checkpoints remain readable.
