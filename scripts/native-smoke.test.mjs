/** @file Exercise the hosted-runner protocol with synthetic pipes and no desktop or web view. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { baseline, observe } from "./native-smoke.mjs";
import { verifyBuild } from "./verify-release.mjs";
import { compareCopy, fixture, inspectStorage } from "../tests/support/native-flow-storage.js";

/**
 * Observe a short-lived stand-in for the native smoke driver.
 * @param {string} source - In-memory program for the child process.
 * @param {number} timeout - Maximum runtime in milliseconds.
 * @returns {Promise<object>} Measurements on a clean handshake.
 */
function simulate(source, timeout = 10000) {
  const started = performance.now();
  return observe(spawn(process.execPath, ["-e", source]), started, 10, timeout);
}

const ready = 'console.log("DAYMARK_READY 123.4.5");';
const run = `${ready}
    process.stdin.once("data", (chunk) => {
      if (chunk.toString() !== "RUN\\n") process.exit(1);
      console.log("DAYMARK_DONE 25 15 12 0");
    });
`;

test("measures a ready process, a completed transaction and a clean exit over stdin", async () => {
  const sample = await simulate(`
    ${run}
    process.stdin.on("data", (chunk) => {
      if (chunk.toString() === "QUIT\\n") process.exit(0);
    });
  `);
  assert.equal(sample.webview, "123.4.5");
  assert(sample.readyMs > 0);
  assert(sample.rootRssBytes > 0);
  assert.equal(sample.meetingMs, 25);
  assert.equal(sample.actionMs, 15);
  assert.equal(sample.moveMs, 12);
  assert.equal(sample.outbound, 0);
});

test("exit without a usable picker cannot pass", async () => {
  await assert.rejects(simulate("process.exit(0)"), /before readiness/);
  await assert.rejects(
    simulate('console.log("DAYMARK_READY unknown"); process.stdin.resume()'),
    /WebView version/,
  );
});

test("startup rejects unknown and oversized markers without forwarding their contents", async () => {
  for (const line of ["DAYMARK_FAILED private", "DAYMARK_READY " + "1".repeat(90)]) {
    await assert.rejects(
      simulate(`console.log("${line}"); process.stdin.resume()`),
      (error) => error.message.includes("Expected picker") && !error.message.includes(line),
    );
  }
  await assert.rejects(simulate('console.log("DAYMARK_FAILED engine")'), /during engine$/);
});

test("the protocol accepts a WebKit bundle version and a WebView2 channel suffix", async () => {
  for (const version of ["20621.1.15.11.3", "149.0.4022.80 beta"]) {
    const sample = await simulate(run.replace("123.4.5", version) + "process.stdin.resume()");
    assert.equal(sample.webview, version);
  }
});

/**
 * Run the actual readiness probe against a minimal picker with one synthetic fault.
 * @param {string} fault - Name of the browser precondition to break.
 * @returns {Promise<string>} The exact document title sent to the native host.
 */
async function pickerTitle(fault) {
  const control = {
    id: "create",
    getBoundingClientRect: () => ({ top: 0, bottom: 20, height: 20, width: 40 }),
  };
  const nodes = {
    "#picker": fault === "startup" ? null : { inert: fault === "timeout" },
    "#status": control,
    "#status.error": fault === "current" ? { textContent: "private" } : null,
    "#mode": { textContent: fault === "labels" ? "private" : "Local only" },
    "#create-label": { textContent: "Create repository" },
    "#restore-label": { textContent: "Restore backup" },
  };
  const actions = [
    control,
    ...["open", "restore", "protected-create", "protected-open", "health-inspect"].map((id) => ({ id })),
  ];
  const document = {
    querySelector: (selector) => nodes[selector],
    querySelectorAll: () => (fault === "controls" ? actions.slice(0, -1) : actions),
    activeElement: fault === "focus" ? null : control,
    documentElement: { lang: "en" },
    fonts: { load: () => (fault === "fonts" ? new Promise(() => {}) : [{}]) },
  };
  let time = 0;
  await runInNewContext(readFileSync("tests/support/smoke-ready.js", "utf8"), {
    document,
    window: {
      daymarkRequests: () => 0,
      __TAURI_INTERNALS__: fault === "bridge" ? undefined : { invoke: () => {} },
    },
    performance: { now: () => (time += 10001) },
    setTimeout: (callback) => setTimeout(callback, 1),
    clearTimeout,
    innerHeight: fault === "bounds" ? 5 : 700,
  });
  return document.title;
}

test("only a usable picker signals readiness and every failed precondition has a safe code", async () => {
  assert.equal(await pickerTitle("none"), "DAYMARK_READY");
  assert.equal(await pickerTitle("timeout"), "DAYMARK_FAILED current");
  assert.equal(await pickerTitle("bridge"), "DAYMARK_FAILED current");
  for (const stage of ["startup", "current", "fonts", "controls", "focus", "labels", "bounds"]) {
    const title = await pickerTitle(stage);
    assert.equal(title, "DAYMARK_FAILED " + stage);
    await assert.rejects(simulate(`console.log("${title}"); process.stdin.resume()`), {
      message: "Native assertion failed during " + stage,
    });
  }
});

test("a startup message cannot replace a readiness signal or leak raw output", async () => {
  await assert.rejects(
    simulate('console.log("private text"); process.stdin.resume()'),
    (error) => error.message.includes("Expected picker") && !error.message.includes("private text"),
  );
});

test("a hung driver is stopped", async () => {
  await assert.rejects(simulate("setInterval(() => {}, 1000)", 300), /before readiness/);
});

test("a crash during shutdown cannot pass", async () => {
  await assert.rejects(
    simulate(
      run + 'process.stdin.on("data", (chunk) => {if(chunk.toString()==="QUIT\\n") process.exit(2);})',
    ),
    /shutdown/,
  );
});

test("capture failure and outbound requests cannot be counted as native passes", async () => {
  await assert.rejects(
    simulate(ready + 'process.stdin.once("data", () => console.log("DAYMARK_FAILED meeting"));'),
    /meeting/,
  );
  await assert.rejects(simulate(run.replace("25 15 12 0", "25 15 12 1")), /outbound/);
});

test("the WebView observer counts blocked URLs and lookalike domains without logging them", () => {
  const entries = ["http://tauri.localhost/picker.js", "http://ipc.localhost/daymark"];
  const window = new EventTarget();
  runInNewContext(readFileSync("tests/support/native-flow-network.js", "utf8"), {
    window,
    location: { protocol: "http:" },
    addEventListener: window.addEventListener.bind(window),
    performance: { getEntriesByType: () => entries.map((name) => ({ name })) },
  });
  assert.equal(window.daymarkRequests(), 0);
  entries.push("http://tauri.localhost.example.invalid/");
  window.dispatchEvent(
    Object.assign(new Event("securitypolicyviolation"), { blockedURI: "wss://example.invalid/" }),
  );
  assert.equal(window.daymarkRequests(), 2);
});

test("production rejects leaked driver bytes and automation dependencies", () => {
  verifyBuild(Buffer.from("normal binary"), "daymark-desktop v1 custom-protocol");
  assert.throws(() => verifyBuild(Buffer.from("DAYMARK_READY"), "daymark-desktop v1"), /smoke hook/);
  assert.throws(
    () => verifyBuild(Buffer.from("transfer.daymark-backup"), "daymark-desktop v1"),
    /smoke hook/,
  );
  assert.throws(() => verifyBuild(Buffer.from("other"), "tauri-plugin-webdriver v1"), /automation/);
});

test("missing storage fails without creating an empty repository", () => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-missing-"));
  try {
    assert.throws(() => inspectStorage(join(folder, "missing.daymark"), 42), /storage/);
    assert.deepEqual(readdirSync(folder), []);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("the generated PNG matches the reference digest for seed 42", () => {
  const data = fixture(42);
  assert.equal(data.hash, "0822db66929c06c487431a62bf5d67aa7451997eb6f525622c3427246836f6e8");
  assert.equal(data.bytes, 73);
  assert.notEqual(fixture(43).image, data.image);
  assert.throws(() => fixture(0), /seed/);
});

test("a restored copy needs fresh scope but must retain the original record links", () => {
  const original = { repository_id: "a", history_id: "b", recordIds: ["reply", "task", "image"] };
  const copy = { ...original, repository_id: "c", history_id: "d" };
  compareCopy(original, copy);
  assert.throws(() => compareCopy(original, original), /Inherited/);
  assert.throws(() => compareCopy(original, { ...copy, recordIds: ["reply", "task"] }), /Linked/);
});

test("timing baselines exclude placeholders and preserve original observations", () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i);
  const rows = values.map((n) => ({ readyMs: n, meetingMs: n + 2, actionMs: n + 4, moveMs: n + 5 }));
  assert.deepEqual(baseline(rows).readyMs, { n: 20, median: 10.5, p95: 19, samplesMs: values });
  assert.equal(baseline(rows.slice(0, 3)).moveMs.median, 24);
  assert.throws(() => baseline([]), /Missing timing/);
  assert.throws(() => baseline([{ ...rows[0], moveMs: 0 }]), /Missing moveMs/);
});
