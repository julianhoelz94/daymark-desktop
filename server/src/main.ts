/** @file Start only an explicitly configured private relay. */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { createRemoteJWKSet } from "jose";
import { service } from "./http.ts";
import { check } from "./validate.ts";

/** Require installation-specific configuration without echoing any values.
 * @param name - Required process variable.
 * @returns Nonempty configured value.
 */
function setting(name: string): string {
  const value = process.env[name];
  check(value?.trim());
  return value!;
}

/** Exit without leaking provider or database diagnostics. */
function fail(): never {
  console.error("Check private relay configuration");
  process.exit(1);
}

/** Initialize the version-one schema and private listener. */
async function start(): Promise<void> {
  const issuer = setting("OIDC_ISSUER");
  const jwks = new URL(setting("OIDC_JWKS"));
  check(jwks.protocol === "https:" && jwks.origin === new URL(issuer).origin);
  const keys = createRemoteJWKSet(jwks);
  const pool = new Pool({
    connectionString: setting("DATABASE_URL"),
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  pool.on("error", fail);
  await pool.query(await readFile(new URL("schema.sql", import.meta.url), "utf8"));
  const app = service(pool, {
    issuer,
    keys,
    audience: setting("OIDC_AUDIENCE"),
    subject: setting("OIDC_SUBJECT"),
    client: setting("OIDC_CLIENT"),
  });
  app.on("error", fail);
  app.listen(Number(process.env.PORT ?? 8080), process.env.BIND ?? "127.0.0.1", () => {
    console.log("Private relay ready");
  });
  process.once("SIGTERM", () => app.close(() => void pool.end()));
}
start().catch(fail);
