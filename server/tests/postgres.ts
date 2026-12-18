/** @file Create a private, disposable PostgreSQL cluster on a Unix socket. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { initdb, pg_ctl } from "@embedded-postgres/linux-x64";

/** Isolate the fixture from all configured database accounts and network listeners.
 * @returns Temporary database, restore and release operations.
 */
export async function cluster() {
  const root = mkdtempSync(join(tmpdir(), "daymark-pg-"));
  const data = join(root, "db");
  const config = {
    idleTimeoutMillis: 100,
    host: root,
    user: "fixture",
    port: 5432,
    database: "postgres",
  };
  const pool = new Pool(config);
  execFileSync(initdb, [
    "-U",
    "fixture",
    "-A",
    "trust",
    "-D",
    data,
    "-E",
    "UTF8",
    "--no-locale",
    "--no-sync",
  ]);
  execFileSync(pg_ctl, [
    "-D",
    data,
    "-l",
    join(root, "postgres.log"),
    "-o",
    "-c listen_addresses='' -k " + root,
    "-w",
    "start",
  ]);
  await pool.query(readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8"));
  return {
    pool,
    url: "postgresql://fixture@localhost/postgres?host=" + encodeURIComponent(root),
    /** End all loopback database sessions and remove the private fixture. */
    async close() {
      await pool.end();
      execFileSync(pg_ctl, ["-D", data, "-m", "fast", "-w", "stop"]);
      rmSync(root, { recursive: true, force: true });
    },
    /** Capture an independent physical database for rollback testing.
     * @returns A connection to an isolated clone.
     */
    async copy() {
      while (pool.idleCount > 0) await new Promise((resolve) => setTimeout(resolve, 50));
      await pool.query("CREATE DATABASE snapshot TEMPLATE postgres");
      return new Pool({ ...config, database: "snapshot" });
    },
  };
}
