/** @file Couple two native session registries to a synthetic identity provider and private PostgreSQL. */
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { cluster } from "./postgres.ts";
import { service } from "../src/http.ts";
import { identity } from "./identity.ts";
import assert from "node:assert/strict";

/** Bind exclusively to an ephemeral IPv4 loopback port.
 * @param app - Test-only HTTP service.
 * @returns Local origin.
 */
async function listen(app: Server): Promise<string> {
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  return "http://127.0.0.1:" + (app.address() as AddressInfo).port;
}

/** Disposable grant and token endpoint. The fake browser sends its challenge as the one-time code.
 * @returns Synthetic provider and listener shutdown.
 */
async function provider() {
  const redeemed = new Set<string>();
  const app = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/.well-known/openid-configuration") {
      return res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
        }),
      );
    }
    let raw = "";
    for await (const piece of req) raw += piece;
    const body = new URLSearchParams(raw);
    const challenge = createHash("sha256")
      .update(body.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      req.url !== "/token" ||
      redeemed.has(challenge) ||
      challenge !== body.get("code") ||
      body.get("client_id") !== agent.policy.client
    ) {
      res.statusCode = 401;
      return res.end("{}");
    }
    redeemed.add(challenge);
    res.end(JSON.stringify({ access_token: await agent.token() }));
  });
  const issuer = await listen(app);
  const agent = await identity(issuer);
  return { app, agent };
}

const db = await cluster();
const oidc = await provider();
const relay = service(db.pool, oidc.agent.policy);
try {
  const origin = await listen(relay);
  // CI may already own the current native library test executable.
  const binary = process.argv[2];
  const test = "session::hosted::tests::two_personal_profiles_reconcile";
  const args = binary
    ? ["--exact", test]
    : ["test", "--locked", "--manifest-path", "../native-core/Cargo.toml", "--lib", test];
  const child = spawn(binary ?? "cargo", args, {
    stdio: "inherit",
    env: { ...process.env, DAYMARK_PRIVATE_FIXTURE: origin },
  });
  assert.equal((await once(child, "exit"))[0], 0);
  const totals = await db.pool.query("SELECT COUNT(*) AS count FROM relay_change");
  assert.ok(Number(totals.rows[0].count) > 1);
} finally {
  relay.close();
  oidc.app.close();
  await db.close();
}
