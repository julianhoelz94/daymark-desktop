/** @file Test model of the portable-file decision. No file, network or SQLite access. */

/** Physical identity comes from the host. A copied file can carry the same two logical IDs. */
interface Identity {
  fileId: string;
  repositoryId: string;
  historyId: string;
}

/** Facts supplied by the future native probe, never by a renderer. */
export interface Probe extends Identity {
  format:
    | "missing"
    | "empty"
    | "supported"
    | "old"
    | "newer-readable"
    | "unsupported"
    | "corrupt"
    | "locked"
    | "dirty";
  writable: boolean;
  intent: "open" | "restore";
  owner?: Identity;
}

/** Permissions for this opening attempt, before any separate upgrade or connection decision. */
interface Decision {
  mode: "refuse" | "recover" | "read" | "preview" | "route" | "edit";
  write: boolean;
  migrate: false;
  deliver: false;
  artifact: "none" | "transaction_journal";
  recovery:
    | "locate"
    | "create_elsewhere"
    | "recover_copy"
    | "retry"
    | "compatible_reader"
    | "review"
    | "existing_window"
    | "recheck_identity"
    | "verified_upgrade"
    | "writable_copy"
    | "none";
}

/**
 * Derive permissions from the single selected mode. Opening never approves a transfer or upgrade.
 * @param mode - Outcome visible to the caller.
 * @param recovery - Next action available without risking the source.
 * @returns Expected effects, including temporary files permitted during subsequent edits.
 */
function result(mode: Decision["mode"], recovery: Decision["recovery"]): Decision {
  return {
    mode,
    write: mode === "edit",
    migrate: false,
    deliver: false,
    artifact: mode === "edit" ? "transaction_journal" : "none",
    recovery,
  };
}

/**
 * Resolve a duplicate identity before granting a writer to a second window.
 * @param probe - Candidate with at most one relevant existing owner.
 * @returns A restricted decision or undefined for a distinct, unowned repository.
 */
function existingOwner(probe: Probe): Decision | undefined {
  const { owner, fileId, repositoryId, historyId } = probe;
  if (!owner) return;
  const sameRepository = owner.repositoryId === repositoryId;
  const sameHistory = owner.historyId === historyId;
  if (owner.fileId === fileId) {
    if (!sameRepository || !sameHistory) return result("refuse", "recheck_identity");
    return result("route", "existing_window");
  }
  if (sameRepository || sameHistory) return result("preview", "review");
}

/**
 * Describe what a native adapter must do with synthetic probe facts. The caller must positively
 * identify a supported format before using the writable mode.
 * @param probe - Result of examining one generated repository without creating it.
 * @returns Expected decision to compare with the platform implementation.
 */
export function decideOpen(probe: Probe): Decision {
  switch (probe.format) {
    case "missing":
      return result("refuse", "locate");
    case "empty":
      return result("refuse", "create_elsewhere");
    case "corrupt":
    case "dirty":
      return result("recover", "recover_copy");
    case "locked":
      return result("refuse", "retry");
    case "old":
    case "newer-readable":
    case "supported":
      break;
    default:
      return result("refuse", "compatible_reader");
  }
  if (probe.intent === "restore") return result("preview", "review");
  const existing = existingOwner(probe);
  if (existing) return existing;
  if (probe.format === "old") return result("read", "verified_upgrade");
  if (probe.format === "newer-readable") return result("read", "compatible_reader");
  if (!probe.writable) return result("read", "writable_copy");
  return result("edit", "none");
}
