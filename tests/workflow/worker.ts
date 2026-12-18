/** @file Start a disposable Rust command process and substitute only the WebView transport. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "@playwright/test";

/** Response envelope for the test pipe. */
interface Message {
  error?: string;
  data?: unknown;
}

/**
 * Keep one owner registry across browser windows until the process exits.
 * @param cwd - Empty temporary profile or a previous synthetic profile after restart.
 * @returns Browser attachment and controlled shutdown functions.
 */
export function worker(cwd: string) {
  const name = process.platform === "win32" ? "workflow.exe" : "workflow";
  const executable = resolve(
    process.env.CARGO_TARGET_DIR ?? "native-core/target",
    "debug/examples",
    name,
  );
  const processHandle = spawn(executable, [], { cwd });
  const lines = createInterface({ input: processHandle.stdout })[Symbol.asyncIterator]();
  const exit = once(processHandle, "exit");
  let stopping = false;
  let queue = Promise.resolve();
  processHandle.stdin.on("error", () => {
    stopping = true;
  });
  /**
   * Match each request to the next ordered reply.
   * @param label - Trusted window identity.
   * @param request - UI message with no path or window privilege.
   * @returns Saved records or a failure code.
   */
  async function send(label: string, request: object): Promise<Message> {
    if (stopping) throw Error("Rust worker stopped");
    const result = queue.then(async () => {
      if (processHandle.stdin.destroyed || processHandle.stdin.writableEnded)
        throw Error("Rust worker stopped");
      processHandle.stdin.write(JSON.stringify({ window: label, request }) + "\n");
      const line = await lines.next();
      if (line.done) throw Error("Rust worker stopped before its reply");
      return JSON.parse(line.value) as Message;
    });
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  /**
   * Run the unmodified desktop bundle against the service.
   * @param page - Offline browser context.
   * @param label - Window binding for this document.
   */
  async function attach(page: Page, label = "first") {
    await page.exposeFunction("requestFromWindow", (request: object) => send(label, request));
    await page.addInitScript(() => {
      const testWindow = window as unknown as Window & {
        requestFromWindow: (request: object) => Promise<Message>;
      };
      Object.assign(window, {
        __TAURI_INTERNALS__: {
          invoke: async (method: string, { request }: { request: object }) => {
            if (method !== "daymark") throw Error("Unsupported method");
            const reply = await testWindow.requestFromWindow(request);
            if (reply.error) throw reply.error;
            return reply.data;
          },
        },
      });
    });
    await page.goto(pathToFileURL(resolve("dist/native/index.html")).href);
    // Initial window binding is asynchronous. Let the host release the picker before clicking.
    await page.locator("main:not([inert])").waitFor({ state: "visible" });
  }
  /**
   * End the process after the last visible acknowledgement.
   * @param abrupt - Simulate loss of the owner before normal close.
   */
  async function stop(abrupt = false) {
    stopping = true;
    if (abrupt) processHandle.kill("SIGKILL");
    else {
      await queue;
      processHandle.stdin.end();
    }
    const [code] = await exit;
    if (!abrupt) expect(code).toBe(0);
  }
  return { attach, stop };
}
