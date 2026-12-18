/** @file Exercise the portable opening policy using synthetic identities and no filesystem access. */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { decideOpen, type Probe } from "./support/open-policy";

const edit = {
  mode: "edit",
  write: true,
  migrate: false,
  deliver: false,
  artifact: "transaction_journal",
  recovery: "none",
} as const;
const passive = { write: false, migrate: false, deliver: false, artifact: "none" } as const;
const preview = { ...passive, mode: "preview", recovery: "review" } as const;
const route = { ...passive, mode: "route", recovery: "existing_window" } as const;
const recheck = { ...passive, mode: "refuse", recovery: "recheck_identity" } as const;

/**
 * Generate unrelated identities for a physical file, its repository and its history.
 * @returns A new set of opaque IDs for the file being opened or the current owner.
 */
function identity(): NonNullable<Probe["owner"]> {
  return { fileId: randomUUID(), repositoryId: randomUUID(), historyId: randomUUID() };
}

/**
 * Start with an ordinary writable file and vary only the facts relevant to each scenario.
 * @param facts - Changes to the host's probe.
 * @param expected - Complete decision, including which side effects are allowed.
 */
function verify(facts: Partial<Probe>, expected: ReturnType<typeof decideOpen>): void {
  const probe: Probe = { ...identity(), format: "supported", intent: "open", writable: true, ...facts };
  const before = structuredClone(probe);
  expect(decideOpen(probe)).toStrictEqual(expected);
  expect(probe).toStrictEqual(before);
}

it.each([
  ["missing", "refuse", "locate"],
  ["empty", "refuse", "create_elsewhere"],
  ["corrupt", "recover", "recover_copy"],
  ["dirty", "recover", "recover_copy"],
  ["locked", "refuse", "retry"],
  ["unsupported", "refuse", "compatible_reader"],
] as const)("checks for %s before routing or restoring", (format, mode, recovery) => {
  const owner = identity();
  const expected = { ...passive, mode, recovery };
  verify({ format }, expected);
  verify({ format, ...owner, owner }, expected);
  verify({ format, owner, fileId: owner.fileId }, expected);
  verify({ format, ...owner, owner, intent: "restore", writable: false }, expected);
});

it.each([
  ["old", "verified_upgrade"],
  ["newer-readable", "compatible_reader"],
] as const)("checks identity before %s compatibility and permissions afterwards", (format, recovery) => {
  const owner = identity();
  const expected = { ...passive, mode: "read", recovery } as const;
  verify({ format }, expected);
  verify({ format, writable: false }, expected);
  verify({ format, ...owner, owner }, route);
  verify({ format, owner, fileId: owner.fileId }, recheck);
  verify({ format, intent: "restore" }, preview);
  verify({ format, ...owner, owner, fileId: randomUUID() }, preview);
});

it("allows a transaction journal only for an editable repository", () => {
  verify({}, edit);
  verify({ owner: identity() }, edit);
  verify({ writable: false }, { ...passive, mode: "read", recovery: "writable_copy" });
});

it("routes a second window for the same physical file to its existing owner", () => {
  const owner = identity();
  verify(owner, edit);
  verify({ ...owner, owner }, route);
  verify({ ...owner, owner, writable: false }, route);
});

it("requires review for a restore even if the same file is already open", () => {
  const owner = identity();
  verify({ intent: "restore" }, preview);
  verify({ intent: "restore", ...owner, owner }, preview);
  verify({ intent: "restore", owner, fileId: owner.fileId, writable: false }, preview);
});

it("refuses a file whose repository or history changed under the existing owner", () => {
  const owner = identity();
  verify({ ...owner, owner, repositoryId: randomUUID() }, recheck);
  verify({ ...owner, owner, historyId: randomUUID() }, recheck);
  verify({ owner, fileId: owner.fileId }, recheck);
});

it("previews distinct copies sharing either repository or history to prevent conflicting edits", () => {
  const owner = identity();
  verify({ owner, repositoryId: owner.repositoryId }, preview);
  verify({ owner, historyId: owner.historyId }, preview);
  verify({ owner, ...owner, fileId: randomUUID() }, preview);
});
