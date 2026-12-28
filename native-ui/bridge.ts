/** @file Typed local desktop messages. Only the host chooses a repository path or window. */
import { elapsed } from "./measure";
import type { Snapshot } from "../src/entities/commands";
import { operations } from "./operations";

/** Feature-specific projections are defined alongside each workflow. */
export interface Workflows {}
/** Saved content plus the file metadata needed to enable safe actions. */
export interface Workspace extends Snapshot {
  workflows?: Workflows;
  topics: { id: string; title: string; originalTitle?: string; archived?: boolean; color?: string }[];
  tabsEnabled?: boolean;
  trial?: { seed: string; anchor: string; version: number; initialRevision: number; batchId: string };
  images?: { taskId: string; hash: string; size: number }[];
  writable: boolean;
  fileName: string;
  schemaVersion: number;
  canUpgrade?: boolean;
  safetyBackup?: string;
}

/** Read-only, verified records and differences against the current file, when comparable. */
export interface Preview {
  snapshot: Workspace;
  counts: Record<string, number>;
  location: string;
  time: number | null;
  target?: string;
  targetRevision?: number;
  differences?: { table: string; added: number; removed: number; changed: number }[];
}

/** Receipt for a verified standalone backup. */
export interface Backup {
  revision: number;
  time: number | null;
  location: string;
}

/** No path, window label or storage handle is accepted in a request. */
type Operation = (typeof operations)[number];
/** These operations accept structured data, never a renderer-provided file path. */
type WithCommand =
  | TransferName
  | "resource"
  | "saveResource"
  | "openBookmark"
  | "execute"
  | "schedule"
  | "trialPreview"
  | "trialConfirm";
/** Every host operation has exactly the fields required by its service. */
type Request =
  | { kind: Exclude<Operation, WithCommand | "tabs"> }
  | { kind: WithCommand; command: object }
  | { kind: "tabs"; edit: Record<string, unknown> };
/** A cancelled native dialog leaves the current view intact. */
type Reply<K extends Operation> = K extends TransferName
  ? unknown
  : K extends "resource"
    ? { payload: string }
    : K extends "saveResource"
      ? boolean
      : K extends "openBookmark"
        ? null
        : K extends "tabs"
          ? unknown
          : K extends "addDestination" | "schedule"
            ? import("./schedule").BackupPlan | null
            : K extends "trialPreview"
              ? import("./trial").TrialPreview | null
              : K extends "trialCancel"
                ? null
                : K extends "execute"
                  ? Workspace
                  : K extends "preview"
                    ? Preview | null
                    : K extends "backup"
                      ? Backup | null
                      : K extends "close" | "cancelPreview" | "newWindow"
                        ? null
                        : Workspace | null;
/** Tauri's private local transport, absent in a normal browser. */
type Host = Window & {
  __TAURI_INTERNALS__?: { invoke: (name: string, args: { request: Request }) => Promise<unknown> };
};

/** Hold only one host call per window, including background draft saves and revision checks. */
let tail = Promise.resolve();
/**
 * Queue a call behind any active native dialog. A rejected call cannot poison the queue.
 * @param request - A single validated desktop command.
 * @returns Reply belonging to this call only.
 */
export function send<R extends Request>(request: R): Promise<Reply<R["kind"]>> {
  const result = tail.then(() => invoke(request));
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

/**
 * Invoke one host operation, allowing only compact error codes through to the UI.
 * @param request - File operation or versioned command.
 * @returns The verified host result, or null on cancellation.
 */
async function invoke<R extends Request>(request: R): Promise<Reply<R["kind"]>> {
  if (!operations.includes(request.kind)) throw new Error("invalid_request");
  const host = (window as Host).__TAURI_INTERNALS__;
  if (!host) {
    if (request.kind === "current") return null as Reply<R["kind"]>;
    throw new Error("host_unavailable");
  }
  try {
    const start = performance.now();
    const result = (await host.invoke("daymark", { request })) as Reply<R["kind"]>;
    if (request.kind === "execute" && "mutationId" in request.command) elapsed("save", start);
    return result;
  } catch (reason) {
    const safe = typeof reason === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(reason);
    throw new Error(safe ? reason : "host_unavailable");
  }
}

/** Optional host services that never accept a renderer-selected path or a raw credential. */
type TransferName =
  "portable" | "health" | "migrate" | "reconcile" | "remote" | "hosted" | "protection" | "connect";
/**
 * Serialize a provider or recovery command with all other actions for this window.
 * @param kind - Dedicated service name.
 * @param command - Validated by the receiving native service.
 * @returns A redacted response or the service's cancellation result.
 */
export function transfer<T>(kind: TransferName, command: object): Promise<T> {
  return send({ kind, command }) as Promise<T>;
}
