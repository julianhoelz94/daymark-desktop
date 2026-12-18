/** @file Exercise the handoff test design in memory. No native OS, database or network is used. */
import { describe, expect, it } from "vitest";
import { newSeed } from "./support/fixtures";
import {
  type OfflineHost,
  type PortableRecords,
  verifyHandoff,
  verifyRefusal,
} from "./support/portable-handoff";

/**
 * Simulate isolated drivers with disposable JSON bytes solely to test the assertions.
 * @param compatible - Whether this fake can open the test file.
 * @param corrupt - Optional fault injected while reading a supported file.
 * @returns A fresh offline driver with a log of attempted effects.
 */
function memoryHost(compatible = true, corrupt?: (rows: PortableRecords) => void): OfflineHost {
  const effects: string[] = [];
  return {
    effects,
    createAndClose: async (rows) => new TextEncoder().encode(JSON.stringify(rows)),
    openOffline: async (file) => {
      if (!compatible) return { state: "update-required", file: file.slice() };
      const rows: PortableRecords = JSON.parse(new TextDecoder().decode(file));
      corrupt?.(rows);
      return {
        state: "ready",
        read: async () => structuredClone(rows),
        move: async (id, from, to) => {
          expect(rows.occurrence.id).toBe(id);
          expect(rows.occurrence.planned).toContain(from);
          rows.occurrence.planned = rows.occurrence.planned.map((day) => (day === from ? to : day));
          effects.push("write");
        },
        close: async () => new TextEncoder().encode(JSON.stringify(rows)),
      };
    },
  };
}

const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
describe("portable handoff design in memory · DAYMARK_SEED=" + seed, () => {
  it("checks Windows creation, macOS offline move and Windows reopen", async () => {
    await verifyHandoff(memoryHost(), memoryHost(), seed);
  });

  it("detects regenerated identities even when titles match", async () => {
    const mac = memoryHost(true, (rows) => {
      rows.historyId = crypto.randomUUID();
    });
    await expect(verifyHandoff(memoryHost(), mac, seed)).rejects.toThrow("macOS open digest");
  });

  it("detects losing a second planned day during the offline move", async () => {
    const windows = memoryHost(true, (rows) => {
      rows.occurrence.planned = rows.occurrence.planned.slice(0, 1);
    });
    await expect(verifyHandoff(windows, memoryHost(), seed)).rejects.toThrow("Windows reopen digest");
  });

  it("detects changing unsent work even when the displayed reply survives", async () => {
    const mac = memoryHost(true, (rows) => {
      rows.unsent.text = "";
    });
    await expect(verifyHandoff(memoryHost(), mac, seed)).rejects.toThrow("macOS open digest");
  });

  it("detects an altered attachment returning to Windows", async () => {
    const windows = memoryHost(true, (rows) => {
      rows.resource.bytes[0] ^= 1;
    });
    await expect(verifyHandoff(windows, memoryHost(), seed)).rejects.toThrow(
      "Windows reopen attachment hash",
    );
  });

  it("detects an attempt to deliver inherited changes while opening offline", async () => {
    const mac = memoryHost();
    const open = mac.openOffline;
    mac.openOffline = async (file) => {
      mac.effects.push("deliver");
      return open(file);
    };
    await expect(verifyHandoff(memoryHost(), mac, seed)).rejects.toThrow("offline delivery");
  });

  it("accepts a clean refusal when no compatible reader exists", async () => {
    await verifyRefusal(memoryHost(), memoryHost(false), seed);
  });

  it("reports which host refused a supported file", async () => {
    await expect(verifyHandoff(memoryHost(), memoryHost(false), seed)).rejects.toThrow(
      "macOS open refused a compatible file",
    );
  });

  it("rejects opening a writable session when the reader is incompatible", async () => {
    await expect(verifyRefusal(memoryHost(), memoryHost(), seed)).rejects.toThrow(
      "Incompatible reader opened the repository",
    );
  });

  it("detects file changes despite a reported refusal and empty effects log", async () => {
    const older = memoryHost(false);
    older.openOffline = async (file) => ({ state: "update-required", file: file.slice(1) });
    await expect(verifyRefusal(memoryHost(), older, seed)).rejects.toThrow("refusal bytes");
  });

  it.each(["write", "index", "deliver"])(
    "catches an attempted %s even with identical bytes",
    async (effect) => {
      const older = memoryHost(false);
      const open = older.openOffline;
      older.openOffline = async (file) => {
        older.effects.push(effect);
        return open(file);
      };
      await expect(verifyRefusal(memoryHost(), older, seed)).rejects.toThrow("refusal effects");
    },
  );
});
