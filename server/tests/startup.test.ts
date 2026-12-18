/** @file Launch the exact server entry point on an isolated loopback port. */
import { test } from "node:test";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { cluster } from "./postgres.ts";
import { identity } from "./identity.ts";

test("the private launcher refuses unsafe configuration without logging its value", () => {
  const processInfo = spawnSync(process.execPath, ["src/main.ts"], {
    env: {
      NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      OIDC_ISSUER: "https://synthetic.example",
      OIDC_JWKS: "http://unsafe.invalid/sensitive-path",
    },
    encoding: "utf8",
  });
  assert.equal(processInfo.status, 1);
  assert.equal(processInfo.stderr.trim(), "Check private relay configuration");
});

test("the exact service entry point starts and closes on a disposable private cluster", async (t) => {
  const db = await cluster();
  t.after(() => db.close());
  const { policy } = await identity();
  const app = spawn(process.execPath, ["src/main.ts"], {
    env: {
      NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      PORT: "0",
      DATABASE_URL: db.url,
      OIDC_ISSUER: policy.issuer,
      OIDC_JWKS: policy.issuer + "/keys",
      OIDC_CLIENT: policy.client,
      OIDC_AUDIENCE: policy.audience,
      OIDC_SUBJECT: policy.subject,
    },
  });
  t.after(() => {
    if (app.exitCode === null) app.kill();
  });
  const done = once(app, "exit");
  const output = await Promise.race([once(app.stdout, "data"), done]);
  app.kill();
  assert.equal(output[0]?.toString().trim(), "Private relay ready");
  assert.equal((await done)[0], 0);
});
