/** @file Bind the v1 JSON boundary to a repository chosen by the trusted window host. */
import type { NormalizedCommand, CommandResult, ErrorCode, Snapshot } from "../entities/commands";
import { parseCommand } from "../services/command-validation.ts";

/** Repository port. Execution checks revisions and replay in the same operation as a write. */
export interface CommandRepository {
  readonly revision: number;
  readonly execute: (command: NormalizedCommand) => Snapshot | ErrorCode;
}

/**
 * Create a handler for a single authorized repository. Never select storage from a payload.
 * @param repository - Repository already associated with this window by the host.
 * @returns A synchronous reference handler accepting untrusted JSON and returning a typed result.
 */
export function bindCommands(repository: CommandRepository): (input: unknown) => CommandResult {
  return (input) => {
    const command = parseCommand(input);
    const result = typeof command === "string" ? command : repository.execute(command);
    if (typeof result === "string") {
      return {
        version: 1,
        ok: false,
        error: { code: result },
        revision: repository.revision,
        retainDraft: true,
      };
    }
    return { version: 1, ok: true, snapshot: result };
  };
}
