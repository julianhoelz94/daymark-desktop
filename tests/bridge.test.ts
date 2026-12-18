/** @file Exercise the desktop transport without giving browser tests file access. */
// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { send } from "../native-ui/bridge";
afterEach(() => vi.unstubAllGlobals());
test("an ordinary browser cannot change files", async () => {
  expect(await send({ kind: "current" })).toBeNull();
  await expect(send({ kind: "open" })).rejects.toThrow("host_unavailable");
  await expect(send({ kind: "path" as "open" })).rejects.toThrow("invalid_request");
});
test("only stable codes are forwarded", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce("stale_revision")
    .mockRejectedValueOnce("sensitive path")
    .mockRejectedValueOnce(new Error("details"));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  expect(await send({ kind: "create" })).toBeNull();
  expect(invoke).toHaveBeenCalledWith("daymark", { request: { kind: "create" } });
  await expect(send({ kind: "execute", command: {} })).rejects.toThrow("stale_revision");
  for (const kind of ["close", "current"] as const)
    await expect(send({ kind })).rejects.toThrow("host_unavailable");
});
