/** @file Publish only complete ciphertext with one stable order per repository. */
import type { Pool, PoolClient } from "pg";
import { access, devices } from "./access.ts";
import { check, digest, hash, list, uuid, validate, type Request } from "./validate.ts";

/** Check the sender's digest before publishing any address. Recheck every download.
 * @param db - Checked transaction.
 * @param request - One authorized put or get operation.
 * @returns Stored digest or verified opaque chunk.
 */
async function chunk(db: PoolClient, request: Request) {
  const { kind, repository, body } = request;
  const address = digest(body.hash);
  if (kind === "put") {
    check(typeof body.bytes === "string" && body.bytes.length <= 699052);
    const bytes = Buffer.from(body.bytes, "base64");
    check(bytes.length > 0 && bytes.length <= 524288 && bytes.toString("base64") === body.bytes);
    check(hash(bytes).toString("hex") === address, 422);
    await db.query("INSERT INTO relay_chunk VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [
      repository,
      address,
      bytes,
    ]);
    return { hash: address };
  }
  const bytes = (
    await db.query("SELECT payload FROM relay_chunk WHERE repository=$1 AND digest=$2", [
      repository,
      address,
    ])
  ).rows[0]?.payload;
  check(bytes, 404);
  check(hash(bytes).toString("hex") === address, 422);
  return { bytes: bytes.toString("base64") };
}

/** Reject mixed retries. A repeated identity must refer to the same immutable delivery.
 * @param db - Repository-locked transaction.
 * @param request - Encrypted manifest and resource references.
 * @returns Committed cursor, including on an exact retry.
 */
async function publish(db: PoolClient, request: Request) {
  const { repository, body, device } = request;
  const ids = list(body.ids, uuid, 20000);
  check(new Set(ids).size === ids.length);
  const chunks = list(body.chunks, digest, 256);
  const resources =
    Array.isArray(body.resources) && !body.resources.length ? [] : list(body.resources, digest, 512);
  const refs = [...new Set([...chunks, ...resources])];
  const existing = await db.query(
    "SELECT d.cursor,d.ids,d.chunks FROM relay_change c JOIN relay_delivery d USING(repository,cursor) WHERE c.repository=$1 AND c.change=ANY($2) LIMIT 1",
    [repository, ids],
  );
  if (existing.rows.length) {
    const row = existing.rows[0];
    check(String(row.ids) === String(ids) && String(row.chunks) === String(chunks), 409);
    const saved = await db.query(
      "SELECT digest FROM relay_reference WHERE repository=$1 AND cursor=$2",
      [repository, row.cursor],
    );
    const present = new Set(saved.rows.map((r) => r.digest));
    check(present.size === refs.length && refs.every((ref) => present.has(ref)), 409);
    return { accepted: Number(row.cursor) };
  }
  const found = await db.query("SELECT digest FROM relay_chunk WHERE repository=$1 AND digest=ANY($2)", [
    repository,
    refs,
  ]);
  check(found.rowCount === refs.length, 422);
  const head = await db.query(
    "UPDATE relay_repository SET head=head+1 WHERE repository=$1 RETURNING head",
    [repository],
  );
  const accepted = Number(head.rows[0].head);
  await db.query("INSERT INTO relay_delivery VALUES ($1,$2,$3,$4,$5)", [
    repository,
    accepted,
    device,
    ids,
    chunks,
  ]);
  await db.query("INSERT INTO relay_change SELECT $1,id,$2 FROM unnest($3::uuid[]) AS id", [
    repository,
    accepted,
    ids,
  ]);
  await db.query("INSERT INTO relay_reference SELECT $1,$2,h FROM unnest($3::text[]) AS h", [
    repository,
    accepted,
    refs,
  ]);
  await db.query("SELECT pg_notify('daymark_delivery',$1)", [repository]);
  return { accepted };
}

/** Process one authorized request under a repository lock.
 * @param db - Active transaction.
 * @param request - Verified request shape.
 * @returns Only public response fields.
 */
async function handle(db: PoolClient, request: Request) {
  const { kind, repository, cursor, body } = request;
  switch (kind) {
    case "pair":
      return {};
    case "devices":
    case "approve":
    case "revoke":
      return devices(db, request);
    case "put":
    case "get":
      return chunk(db, request);
    case "publish":
      return publish(db, request);
    case "missing": {
      const ids = list(body.ids, uuid, 20000);
      const known = await db.query(
        "SELECT change FROM relay_change WHERE repository=$1 AND change=ANY($2)",
        [repository, ids],
      );
      const present = new Set(known.rows.map((row) => row.change));
      return { missing: ids.filter((id) => !present.has(id)) };
    }
    default: {
      const next = await db.query(
        "SELECT cursor::float8,device,ids,chunks FROM relay_delivery WHERE repository=$1 AND cursor=$2",
        [repository, cursor + 1],
      );
      return { next: next.rows[0] ?? null };
    }
  }
}

/** Enforce current access for every request, including every chunk and retried publish.
 * @param pool - Private database.
 * @param principal - Authenticated account.
 * @param secret - Repository-scoped device proof.
 * @param body - Parsed wire envelope.
 * @returns Response after durable commit.
 */
export async function exchange(pool: Pool, principal: string, secret: unknown, body: unknown) {
  const request = validate(body);
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const scope = await access(db, request, principal, secret);
    const response = await handle(db, request);
    await db.query("COMMIT");
    return { ...scope, ...response };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
