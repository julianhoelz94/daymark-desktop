/** @file Stateless HTTP boundary, served only behind an HTTPS reverse proxy. */
import { createServer, type IncomingMessage } from "node:http";
import type { Pool } from "pg";
import { authorize, type Identity } from "./access.ts";
import { exchange } from "./relay.ts";
import { Denied, check } from "./validate.ts";

/** Bounded JSON envelope. Body data never enters logs.
 * @param request - Authenticated HTTP operation.
 * @returns Parsed JSON or a generic failure.
 */
async function read(request: IncomingMessage): Promise<unknown> {
  check(request.headers["content-type"]?.split(";")[0] === "application/json", 415);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    check(size <= 1024 * 1024, 413);
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new Denied(400);
  }
}

/** Return a private service without listening on any interface.
 * @param pool - Internal PostgreSQL pool.
 * @param identity - Pinned verification policy and safe public OIDC metadata.
 * @returns HTTP service ready for a private listener.
 */
export function service(pool: Pool, identity: Identity) {
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    try {
      if (req.method === "GET" && req.url === "/v1/config") {
        const { issuer, client, audience } = identity;
        return res.end(JSON.stringify({ issuer, client, audience }));
      }
      check(req.method === "POST" && req.url === "/v1/relay", 404);
      const principal = await authorize(req.headers.authorization, identity);
      const reply = await exchange(pool, principal, req.headers["x-daymark-key"], await read(req));
      res.end(JSON.stringify(reply));
    } catch (error) {
      res.statusCode = error instanceof Denied ? error.status : 503;
      res.end("{}");
    }
  });
  return server;
}
