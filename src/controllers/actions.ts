/** @file Route a small, explicit command set from the window to the repository. */
import type { Action, Capture, Request } from "../entities/action";
import { calendarDay, validateCapture } from "../services/planning.ts";

/** Storage operations required by the offline experiment. */
export interface ActionStore {
  readonly list: () => Action[];
  readonly capture: (draft: Capture) => void;
  readonly move: (id: string, day: string) => void;
}

/**
 * Dispatch a validated write and refresh the view from durable state.
 * @param store - Repository bound to the calling window.
 * @param request - Command supplied by the UI.
 * @returns The current linked tasks.
 * @throws Error if the command is unknown or storage rejects the write.
 */
export function dispatch(store: ActionStore, request: Request): Action[] {
  switch (request.kind) {
    case "list":
      break;
    case "capture":
      store.capture(validateCapture(request.draft));
      break;
    case "move":
      store.move(request.id, calendarDay(request.planned));
      break;
    default:
      throw new Error("Unknown request.");
  }
  return store.list();
}
