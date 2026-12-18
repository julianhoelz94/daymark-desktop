# Private Daymark relay

This is an optional, single-owner prototype for two personal installations. There is no public registration, hosted database endpoint or account recovery mechanism. [Review the pairing matrix and restoration drill](../docs/technical/hosted.md) before enabling traffic.

## Isolated verification

Use Node 24, npm and an unprivileged Linux x64 profile. The optional test dependency supplies PostgreSQL 17 binaries and its link initializer. The tests use a fresh database in a temporary directory, listen only on a private Unix socket for PostgreSQL and simulate the issuer and API on ephemeral loopback ports. No external accounts or containers are needed.

```sh
npm --prefix server ci --ignore-scripts --no-audit --no-fund
npm --prefix server run types
npm --prefix server test
npm --prefix server run peers
docker compose -f server/compose.yaml config --no-interpolate --quiet
```

The peers test also needs the desktop Rust toolchain. If CI has already built the current native library unit tests, append `-- /absolute/path/to/the/test-executable` to the peers command to reuse that binary. It runs two disposable native sessions against the local API. Only a Rust unit test binary accepts an HTTP loopback issuer. The Docker image omits all fixture binaries and test sources.

## Deployment boundary

Use a dedicated private PostgreSQL 17 database with durable storage and a role restricted to this database and its schema. Grant create rights for the initial [schema](src/schema.sql). Require verified TLS across hosts. Keep the database inaccessible from public networks. Use the same backup controls for secrets and database archives as for encrypted user files.

Configure a public native OpenID Connect client with authorization code and S256 PKCE, no client secret and the dynamic loopback redirect `http://127.0.0.1:<port>/callback`. The issuer must support discovery at its `/.well-known/openid-configuration` suffix and have same-origin HTTPS authorization, token and signing-key endpoints. The desktop requests `openid daymark.sync` and a dedicated API audience. Use a distinct audience from the client ID. Require signed RS256 or ES256 access tokens with exact issuer, API audience, owner subject, client ID in `client_id` or `azp`, the sync scope, issue time and expiry. Tokens older than one hour are refused. Sign in again after expiry.

Set these private runtime values in the deployment’s secret manager, outside the image and repository.

| Setting       | Meaning                                        |
| ------------- | ---------------------------------------------- |
| DATABASE_URL  | Dedicated private PostgreSQL connection string |
| OIDC_ISSUER   | Exact HTTPS issuer, including any tenant path  |
| OIDC_JWKS     | HTTPS key set URL on the issuer origin         |
| OIDC_CLIENT   | Public native client ID                        |
| OIDC_AUDIENCE | This installation’s API resource identifier    |
| OIDC_SUBJECT  | Only permitted personal account subject        |

For an isolated Coolify project select [compose.yaml](compose.yaml) with the server directory as build context. Attach its service to the private database network. The non-root Node process initializes the tables on startup and exposes only container port 8080. Forward one HTTPS origin through a trusted reverse proxy to that port. Preserve authorization and device headers, reject bodies above 1 MiB, rate limit requests and prohibit caching. Disable sensitive diagnostics, parameter capture, request body logging and credential logging at every layer. Permit outbound access to the configured key set. Check `GET /v1/config` for the expected public issuer, client and audience. This route verifies configuration only. Exercise a synthetic pair and transfer to verify database access before trusting the deployment.

## Protocol 1

Send JSON to `POST /v1/relay` with `Authorization: Bearer <access-token>` and `X-Daymark-Key: <installation proof>`. Native code obtains both locally. Every request has exactly `protocol` (1), `kind`, `repository`, `history`, `device`, `epoch`, `cursor` and the fields listed below. IDs are lowercase UUIDv4 strings. Only the initial pair may supply null epoch. Cursor zero means no deliveries applied. Responses include the checked server epoch, device state and head observed at entry.

| Operation         | Additional fields      | Result                                                                                                                        |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| pair              | None                   | First device active, later installations pending approval                                                                     |
| devices           | None                   | IDs, state and last contact for this repository                                                                               |
| approve or revoke | target                 | Updated devices after changing another installation                                                                           |
| put               | hash, bytes            | SHA-256 hex and standard base64 ciphertext, 1 to 524288 decoded bytes, returns digest                                         |
| get               | hash                   | Verified ciphertext as base64                                                                                                 |
| missing           | ids                    | Unseen IDs from up to 20000 change IDs                                                                                        |
| publish           | ids, chunks, resources | Atomic delivery and accepted cursor for up to 20000 unique changes, 256 ordered manifest fragments and 512 resource fragments |
| pull              | None                   | Next cursor, sender, change IDs and encrypted manifest addresses, or null                                                     |

Status 400, 413 and 415 indicate rejected input. 401 requires renewed sign-in. 403 denies permission. 404 indicates missing data or route. Stop on 409 for conflicting identities, retry mismatch or rollback. 422 indicates a missing or invalid fragment. Retry an outage or 503 without dropping work. Errors omit provider and database details.

A transaction locks one repository sequence and checks its owner, history, epoch, cursor, device status and proof digest. Chunks deduplicate within a repository. The server verifies ciphertext addresses on both write and read. A delivery commits together with unique change IDs and foreign-key-backed references to every fragment. Exact retries return the existing cursor. PostgreSQL emits a transactional notification on `daymark_delivery`. Desktop peers check for the next delivery over the authorized API when idle. They never connect to PostgreSQL. Monitor storage, including incomplete uploads. There is no automatic garbage collection or retention policy in this prototype.

## Restore independently

Keep encrypted, tested off-server archives created with `pg_dump -Fc`. Use a private service definition for connection details. Restore with `pg_restore --exit-on-error --no-owner` into an empty isolated database. Keep ingress stopped. Compare counts against independent records and verify the constraints, ciphertext digests, delivery sequences and references. All queries below must return zero rows.

```sql
SELECT repository, digest FROM relay_chunk WHERE digest <> encode(sha256(payload),'hex');
SELECT repository, cursor, digest FROM relay_reference LEFT JOIN relay_chunk USING(repository,digest) WHERE payload IS NULL;
SELECT repository FROM relay_repository LEFT JOIN relay_delivery USING(repository)
GROUP BY repository, head HAVING head <> count(cursor) OR head <> coalesce(max(cursor),0);
SELECT repository,cursor,id FROM relay_delivery d CROSS JOIN LATERAL unnest(ids) id
WHERE NOT EXISTS (SELECT FROM relay_change c WHERE c.repository=d.repository AND c.cursor=d.cursor AND c.change=id);
```

Review all restored device grants against independent revocation records. Revoke uncertain grants. With the API still stopped, run `UPDATE relay_repository SET epoch=gen_random_uuid()` and commit. Each device grant also records its original epoch. Keep these records unchanged so even an installation missing its local checkpoint cannot rejoin automatically. Check that clients pinned to the previous epoch are refused before writes. Keep local work and compare verified files on separate copies. Recover into a fresh destination with explicit consent after reconciling differences. A database restore cannot recover the offline baseline, device credentials or decryption keys.
