/** @file Replay the published v1 JSON examples against the same repository in document order. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { bindCommands } from "../src/controllers/commands";
import { emptySnapshot, ReferenceRepository } from "../src/prototype/command-repository";

/**
 * Substitute only whole JSON string values so ordinary example text stays literal.
 * @param example - Documented input or expected result.
 * @param ids - Random identities and IDs assigned by earlier successful commands.
 * @returns A new JSON value with the known placeholders replaced.
 */
function substitute(example: unknown, ids: Record<string, string>): unknown {
  return JSON.parse(JSON.stringify(example), (_key, value) =>
    typeof value === "string" && Object.hasOwn(ids, value) ? ids[value] : value,
  );
}

it("executes every documented request, response and rejection against v1", () => {
  const guide = readFileSync("docs/technical/commands.md", "utf8").replaceAll("\r\n", "\n");
  const examples = Array.from(guide.matchAll(/^```json\n([\s\S]*?)\n```$/gm), (match) =>
    JSON.parse(match[1]),
  );
  expect(examples.map((row) => row.request.kind)).toEqual(["read", "capture", "move"]);
  const ids: Record<string, string> = Object.fromEntries(
    ["$repository", "$topic", "$capture", "$move", "$invalid"].map((key) => [key, crypto.randomUUID()]),
  );
  const send = bindCommands(new ReferenceRepository(emptySnapshot(ids.$repository, [ids.$topic])));
  for (const row of examples) {
    const response = send(substitute(row.request, ids));
    if (!response.ok) throw new Error(response.error.code);
    if (row.request.kind === "capture") {
      ids.$meeting = response.snapshot.meetings[0].id;
      ids.$task = response.snapshot.tasks[0].id;
      ids.$occurrence = response.snapshot.occurrences[0].id;
    }
    expect(response).toEqual(substitute(row.success, ids));
    expect(send(substitute(row.invalid, ids))).toEqual(substitute(row.error, ids));
    expect(send({ version: 1, kind: "read" })).toEqual(response);
  }
});
