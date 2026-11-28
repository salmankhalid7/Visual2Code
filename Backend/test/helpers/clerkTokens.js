import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";

/**
 * Signs session tokens shaped like Clerk's (v2 claims, RS256) with a local
 * key pair, so tests can drive the real clerkMiddleware via `jwtKey` without
 * contacting Clerk.
 */
export function createTestClerk({ frontendOrigin = "http://localhost:3001" } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwtKey = publicKey.export({ type: "spki", format: "pem" });
  // pk_test_ + base64("<frontend api host>$"), the format Clerk issues.
  const publishableKey = `pk_test_${Buffer.from("test-app.clerk.accounts.dev$").toString("base64")}`;

  function sign(claims, { kid = "ins_test" } = {}) {
    // `cat` is how Clerk marks a JWT as a session token (as opposed to a JWT
    // template or machine token); without it the token is refused.
    const header = { alg: "RS256", typ: "JWT", kid, cat: "cl_B7d4PD111AAA" };
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const body = `${encode(header)}.${encode(claims)}`;
    const signature = createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url");
    return `${body}.${signature}`;
  }

  /**
   * A session token for `userId`; pass `org` ({ id, role, slug }) for a
   * session whose active team is that organization.
   */
  function sessionToken(userId, { org, azp = frontendOrigin, expiresInSeconds = 60 } = {}) {
    const now = Math.floor(Date.now() / 1000);
    return sign({
      azp,
      exp: now + expiresInSeconds,
      iat: now,
      nbf: now - 5,
      iss: "https://test-app.clerk.accounts.dev",
      sid: `sess_${randomUUID()}`,
      sub: userId,
      sts: "active",
      v: 2,
      ...(org ? { o: { id: org.id, rol: org.role ?? "member", slg: org.slug ?? "team" } } : {}),
    });
  }

  return {
    sessionToken,
    middlewareOptions: {
      jwtKey,
      publishableKey,
      secretKey: "sk_test_local_only_not_a_real_key",
      authorizedParties: [frontendOrigin],
    },
  };
}
