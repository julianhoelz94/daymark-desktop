/** @file In-memory reference for the native transaction and mutation receipt contract. */
import type { CommandRepository } from "../controllers/commands";
import type { NormalizedCommand, ErrorCode, Snapshot } from "../entities/commands";
import { applyMutation } from "../services/meeting-actions.ts";

/**
 * Build a clean repository view using identities supplied by the trusted host.
 * @param repositoryId - Stable identity of the opened repository.
 * @param topicIds - Topics already created in that repository.
 * @returns A version-zero snapshot with no records or sample content.
 */
export function emptySnapshot(repositoryId: string, topicIds: string[]): Snapshot {
  return {
    repositoryId,
    topicIds: [...topicIds],
    revision: 0,
    meetings: [],
    points: [],
    replies: [],
    tasks: [],
    occurrences: [],
    links: [],
  };
}

/** Stored results refer to immutable snapshots, including the original revision of a retry. */
interface Receipt {
  payload: string;
  snapshot: Snapshot;
}

/** One in-memory repository shared by all windows on the same file for the duration of a test. */
export class ReferenceRepository implements CommandRepository {
  #current: Snapshot;
  readonly #receipts = new Map<string, Receipt>();

  /**
   * Isolate state from subsequently modified fixture data.
   * @param initial - Trusted initial contents supplied by the host.
   */
  constructor(initial: Snapshot) {
    this.#current = structuredClone(initial);
  }

  /**
   * Expose the committed revision for rejection results without returning any private content.
   * @returns The current repository revision.
   */
  get revision(): number {
    return this.#current.revision;
  }

  /**
   * Serialize reads, mutation checks and commits. Never expose a mutable receipt to callers.
   * @param command - Normalized command with deterministic field and date order.
   * @returns A detached snapshot of the requested revision or a rejection code.
   */
  execute(command: NormalizedCommand): Snapshot | ErrorCode {
    if (command.kind === "read") {
      if (command.expectedRevision !== undefined && command.expectedRevision !== this.revision)
        return "stale_revision";
      return structuredClone(this.#current);
    }
    // A caller retrying a lost acknowledgement still carries its old expected revision.
    const payload = JSON.stringify(command);
    const prior = this.#receipts.get(command.mutationId);
    if (prior) return prior.payload === payload ? structuredClone(prior.snapshot) : "mutation_conflict";
    if (command.expectedRevision !== this.revision) return "stale_revision";
    const snapshot = applyMutation(this.#current, command);
    if (typeof snapshot === "string") return snapshot;
    // This synchronous section models a single native transaction with its receipt.
    this.#receipts.set(command.mutationId, { payload, snapshot });
    this.#current = snapshot;
    return structuredClone(snapshot);
  }
}
