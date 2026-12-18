/** @file Exercise transactions, identity and recovery across independent SQLite connections. */
import { afterEach, beforeEach, it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStore } from "../src/prototype/sqlite";
import { dispatch } from "../src/controllers/actions";
import { fixtureFactory } from "./support/fixtures";

let root: string;
let store: LocalStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "daymark-unit-"));
  store = new LocalStore(join(root, "scratch.db"));
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

it("preserves links between duplicate titles and separates deadlines from plans", () => {
  const draft = fixtureFactory()();
  const [first] = dispatch(store, { kind: "capture", draft });
  store.capture(draft);
  const changed = dispatch(store, { kind: "move", id: first.id, planned: "2033-01-03" });
  expect(new Set(changed.map((row) => row.meetingId)).size).toBe(2);
  expect(changed[1]).toEqual({ ...first, planned: "2033-01-03" });
  expect(changed[0].planned).toEqual(draft.planned);
  const peer = new LocalStore(join(root, "scratch.db"));
  try {
    expect(peer.list()).toEqual(changed);
  } finally {
    peer.close();
  }
});
it("rejects invalid commands and dates without writes", () => {
  expect(() => dispatch(store, { kind: "unknown" } as never)).toThrow();
  expect(() => dispatch(store, { kind: "move", id: "missing", planned: "2033-01-03" })).toThrow();
  expect(() =>
    dispatch(store, { kind: "capture", draft: { ...fixtureFactory()(), due: "invalid" } }),
  ).toThrow();
  expect(dispatch(store, { kind: "list" })).toEqual([]);
});
it("rolls back the meeting if the task insert fails", () => {
  const peer = new DatabaseSync(join(root, "scratch.db"));
  try {
    peer.exec(
      "CREATE TRIGGER stop_insert BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'disk error'); END;",
    );
    expect(() => store.capture(fixtureFactory()())).toThrow("disk error");
    expect(peer.prepare("SELECT count(*) AS n FROM meetings").get()?.n).toBe(0);
  } finally {
    peer.close();
  }
});
it("never overwrites an existing snapshot when later work is added", () => {
  const safe = join(root, "safe.db");
  const rows = dispatch(store, { kind: "capture", draft: fixtureFactory()() });
  store.snapshot(safe);
  store.capture(fixtureFactory()());
  expect(() => store.snapshot(safe)).toThrow();
  const restored = new LocalStore(safe);
  try {
    expect(restored.list()).toEqual(rows);
  } finally {
    restored.close();
  }
});
