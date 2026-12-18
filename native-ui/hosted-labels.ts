/** @file All hosted setup and delivery messages. */
/** Keep remote errors actionable without echoing credentials, endpoints or private paths. */
export const hostedLabels = {
  hostedTitle: "Hosted sync",
  hostedHelp:
    "Each computer keeps its own file. This service receives encrypted changes and attachments. It can see device IDs, change IDs, timing and sizes.",
  hostedScope: "Repository {repository}",
  hostedDevice: "This device {device}",
  hostedReady:
    "Share the matching key and starting file separately with your other computer. Compare both IDs before approving a device.",
  hostedKeys: "Open protection settings first and load or prepare the matching keys on this device.",
  hostedSite: "Private service origin (HTTPS)",
  hostedOptIn: "I trust this service and its sign-in provider.",
  hostedSignIn: "Sign in with browser",
  hostedWaiting: "Finish signing in through your system browser.",
  hostedWorking: "Checking the private service…",
  hostedOrigin: "Signed in at {site}",
  hostedPair: "Pair this device",
  hostedPending:
    "On your first computer, open Hosted sync and approve the device ID above. Then choose Pair this device again.",
  hostedActive: "Paired. Changes transfer automatically while this workspace is open and idle.",
  hostedDevices: "Review devices",
  hostedActiveDevice: "Paired",
  hostedPendingDevice: "Awaiting approval",
  hostedRevokedDevice: "Revoked",
  hostedSeen: "Last contact {time}",
  hostedApprove: "Approve device",
  hostedRevoke: "Revoke device",
  hostedConfirm: "Confirm for {device}",
  hostedRevokeHint:
    "This stops future access. Existing copies stay on the device. Rotate shared keys if the device is lost.",
  hostedSync: "Sync now",
  hostedChecked: "Service checked. Open Sync center to review pending changes and conflicts.",
  hostedSignOut: "Sign out and pause",
  hostedOut: "Signed out. Your saved work and queued edits remain on this computer.",
  hostedDrafts: "Finish or put aside pending edits before syncing.",
  hosted_invalid:
    "The service returned incomplete or invalid data. Check the service and try again. Your local work is safe.",
  hosted_login: "Sign in again to continue. Your local work remains available.",
  hosted_denied:
    "This device lacks permission. Check the account and device approvals on your first computer.",
  hosted_offline: "The service is unreachable. Keep working offline and retry when it is available.",
  hosted_cancelled: "Transfer cancelled. Your local work remains available.",
  hosted_busy: "Another transfer is in progress. Try again when it finishes.",
} as const;
