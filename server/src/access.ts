/** @file Protect each operation with both an OIDC access token and a bound device secret. */
import { timingSafeEqual } from "node:crypto";
import { jwtVerify, type JWTVerifyGetKey } from "jose";
import type { PoolClient } from "pg";
import { check, Denied, digest, hash, uuid, type Request } from "./validate.ts";

/** Pinned provider and private service owner. */
export interface Identity {
  issuer: string;
  audience: string;
  client: string;
  subject: string;
  keys: JWTVerifyGetKey;
}

/** Never treat an ID token, a different client or an unscoped token as permission.
 * @param token - Bearer authorization header.
 * @param identity - Pinned verification policy.
 * @returns Opaque principal binding.
 */
export async function authorize(token: string | undefined, identity: Identity): Promise<string> {
  check(token?.startsWith("Bearer "), 401);
  const { issuer, audience, client, subject, keys } = identity;
  const { payload } = await jwtVerify(token!.slice(7), keys, {
    issuer,
    audience,
    algorithms: ["RS256", "ES256"],
    requiredClaims: ["exp", "iat", "sub"],
    maxTokenAge: "1h",
  }).catch(() => {
    throw new Denied(401);
  });
  check(payload.sub === subject && (payload.client_id ?? payload.azp) === client, 403);
  check(typeof payload.scope === "string" && payload.scope.split(" ").includes("daymark.sync"), 403);
  return hash(JSON.stringify([issuer, subject])).toString("hex");
}

/** Lock the single repository sequence before verifying its credential and restore epoch.
 * @param db - Caller-owned transaction.
 * @param request - Checked operation and identities.
 * @param principal - Verified provider and subject hash.
 * @param proof - Random secret presented separately from the token.
 * @returns Current order and authorization state.
 */
export async function access(db: PoolClient, request: Request, principal: string, proof: unknown) {
  const { kind, repository, history, device, cursor, epoch } = request;
  const key = hash(digest(proof));
  let created = false;
  if (kind === "pair" && epoch === null) {
    const first = await db.query(
      "INSERT INTO relay_repository(repository,history,principal) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [repository, history, principal],
    );
    created = first.rowCount === 1;
  }
  const repo = (
    await db.query("SELECT * FROM relay_repository WHERE repository=$1 FOR UPDATE", [repository])
  ).rows[0];
  check(repo && repo.principal === principal, 403);
  check(
    history === repo.history && (!epoch || epoch === repo.epoch) && cursor <= Number(repo.head),
    409,
  );
  if (kind === "pair") {
    await db.query(
      "INSERT INTO relay_device(repository,device,proof,state,enrolled_epoch) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [repository, device, key, created ? "active" : "pending", repo.epoch],
    );
  }
  const record = (
    await db.query("SELECT * FROM relay_device WHERE repository=$1 AND device=$2", [repository, device])
  ).rows[0];
  check(record && timingSafeEqual(record.proof, key), 403);
  // Losing local connection metadata must never let a stale grant adopt a restored epoch.
  check(record.enrolled_epoch === repo.epoch, 409);
  check(record.state === "active" || (kind === "pair" && record.state === "pending"), 403);
  await db.query("UPDATE relay_device SET seen=now() WHERE repository=$1 AND device=$2", [
    repository,
    device,
  ]);
  return { epoch: repo.epoch as string, head: Number(repo.head), state: record.state as string };
}

/** Only an active device can grant or remove another installation's authority.
 * @param db - Repository-locked transaction.
 * @param request - Verified caller and optional target.
 * @returns Public registration list without proofs.
 */
export async function devices(db: PoolClient, request: Request) {
  const { kind, repository, device, body } = request;
  if (kind !== "devices") {
    const target = uuid(body.target);
    check(target !== device, 403);
    const state = kind === "approve" ? "active" : "revoked";
    const updated = await db.query(
      "UPDATE relay_device SET state=$3 WHERE repository=$1 AND device=$2 AND state<>'revoked'",
      [repository, target, state],
    );
    check(updated.rowCount === 1, 403);
  }
  return {
    devices: (
      await db.query("SELECT device,state,seen FROM relay_device WHERE repository=$1 ORDER BY device", [
        repository,
      ])
    ).rows,
  };
}
