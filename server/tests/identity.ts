/** @file A throwaway provider issuing locally signed, short-lived, scoped access tokens. */
import { createLocalJWKSet, generateKeyPair, exportJWK, SignJWT } from "jose";
import { randomUUID } from "node:crypto";

/** Generate an isolated provider.
 * @param issuer - Optional loopback issuer for native client rehearsal.
 * @returns Public trust configuration and test signer.
 */
export async function identity(issuer = "https://accounts.example") {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const client = "daymark-desktop",
    audience = "daymark",
    subject = randomUUID();
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  return {
    policy: { issuer, client, audience, subject, keys },
    /** Sign with controlled negative-test overrides.
     * @param override - Deliberately modified claims.
     * @returns A short-lived token issued for this fixture.
     */
    token(override: Record<string, unknown> = {}) {
      return new SignJWT({
        iss: issuer,
        aud: audience,
        sub: subject,
        client_id: client,
        scope: "daymark.sync",
        exp: Math.floor(Date.now() / 1000) + 600,
        ...override,
      })
        .setIssuedAt()
        .setProtectedHeader({ alg: "ES256" })
        .sign(privateKey);
    },
  };
}
