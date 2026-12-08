import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import {
  authenticateRequest,
  handleAuth,
  signToken,
  verifyToken,
  withAuthenticatedHeaders,
} from "../server/auth.mjs";
import { handleAPI } from "../server/api.mjs";
import { acceptPolicies } from "./consent-helper.mjs";

function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
  acceptPolicies(sql);
  return {
    sql,
    prepare(q) {
      let args = [];
      const s = {
        bind(...v) {
          args = v;
          return s;
        },
        async all() {
          return { results: sql.prepare(q).all(...args) };
        },
        async first() {
          return sql.prepare(q).get(...args) || null;
        },
        async run() {
          return { meta: { changes: sql.prepare(q).run(...args).changes } };
        },
      };
      return s;
    },
  };
}

const secret = "test-session-secret-0123456789abcdef";

test("signed session tokens reject tampering and expiration", async () => {
  const token = await signToken({ id: "google:123", exp: Date.now() + 60_000 }, secret);
  const verified = await verifyToken(token, secret);
  assert.equal(verified.id, "google:123");

  // Change a middle signature character; the last one can differ only in padding bits.
  const at = token.length - 10;
  const tampered = token.slice(0, at) + (token[at] === "A" ? "B" : "A") + token.slice(at + 1);
  assert.equal(await verifyToken(tampered, secret), null);
  assert.equal(await verifyToken(token, secret, Date.now() + 120_000), null);
});

test("client-supplied identity headers are stripped and production fails closed", async () => {
  const spoofed = new Request("https://firstrole.pioneersdma.in/api/state", {
    headers: {
      "oai-authenticated-user-id": "admin-spoof",
      "oai-authenticated-user-email": "staff@pioneersdma.in",
    },
  });
  const prodEnv = {
    NODE_ENV: "production",
    FIRSTROLE_SESSION_SECRET: secret,
    FIRSTROLE_STAFF_EMAILS: "staff@pioneersdma.in",
  };
  const sanitized = await withAuthenticatedHeaders(spoofed, prodEnv);
  assert.equal(sanitized.headers.get("oai-authenticated-user-id"), null);
  assert.equal(sanitized.headers.get("oai-authenticated-user-email"), null);
  assert.equal((await handleAPI(sanitized, { ...prodEnv, DB: db() })).status, 401);
});

test("Google OAuth login isolates students and grants staff only to allowlisted emails", async (t) => {
  const env = {
    NODE_ENV: "production",
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    FIRSTROLE_SESSION_SECRET: secret,
    FIRSTROLE_PUBLIC_ORIGIN: "https://firstrole.pioneersdma.in",
    FIRSTROLE_STAFF_EMAILS: "tpo@pioneersdma.in",
    DB: db(),
  };

  async function loginAs(sub, email, name) {
    const start = await handleAuth(new Request("https://firstrole.pioneersdma.in/auth/google"), env);
    assert.equal(start.status, 302);
    const redirect = new URL(start.headers.get("location"));
    const state = redirect.searchParams.get("state");
    const oauthCookie = start.headers.get("set-cookie").split(";")[0];

    t.mock.method(globalThis, "fetch", async (url) => {
      if (String(url) === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "access-" + sub });
      }
      if (String(url) === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Response.json({ sub, email, email_verified: true, name });
      }
      throw new Error("Unexpected fetch: " + url);
    });

    const callback = await handleAuth(
      new Request(`https://firstrole.pioneersdma.in/auth/google/callback?code=abc&state=${state}`, {
        headers: { cookie: oauthCookie },
      }),
      env,
    );
    assert.equal(callback.status, 302);
    const cookies = callback.headers.getSetCookie();
    const sessionCookie = cookies.find((c) => c.startsWith("firstrole_session="));
    assert.ok(sessionCookie);
    assert.ok(sessionCookie.includes("HttpOnly"));
    assert.ok(sessionCookie.includes("Secure"));
    return sessionCookie.split(";")[0];
  }

  const studentACookie = await loginAs("101", "student.a@example.com", "Student A");
  const studentBCookie = await loginAs("202", "student.b@example.com", "Student B");
  const staffCookie = await loginAs("303", "TPO@pioneersdma.in", "Placement Officer");

  const savePrefA = await withAuthenticatedHeaders(
    new Request("https://firstrole.pioneersdma.in/api/preferences", {
      method: "POST",
      headers: {
        cookie: studentACookie,
        origin: "https://firstrole.pioneersdma.in",
        "content-type": "application/json",
      },
      body: JSON.stringify({ track: "Java Developer", location: "Pune", remote: false }),
    }),
    env,
  );
  assert.equal((await handleAPI(savePrefA, env)).status, 200);

  const stateB = await withAuthenticatedHeaders(
    new Request("https://firstrole.pioneersdma.in/api/state", {
      headers: { cookie: studentBCookie },
    }),
    env,
  );
  const dataB = await (await handleAPI(stateB, env)).json();
  assert.equal(dataB.user.role, "student");
  assert.equal(dataB.user.email, "student.b@example.com");
  assert.equal(dataB.preferences.track, null);
  assert.equal(dataB.preferences.location, "");

  const stateStaff = await withAuthenticatedHeaders(
    new Request("https://firstrole.pioneersdma.in/api/state", {
      headers: { cookie: staffCookie },
    }),
    env,
  );
  const dataStaff = await (await handleAPI(stateStaff, env)).json();
  assert.equal(dataStaff.user.role, "staff");
});

test("logout requires same origin and clears session cookie", async () => {
  const env = { FIRSTROLE_PUBLIC_ORIGIN: "https://firstrole.pioneersdma.in" };
  const csrf = await handleAuth(
    new Request("https://firstrole.pioneersdma.in/auth/logout", {
      method: "POST",
      headers: { origin: "https://evil.test" },
    }),
    env,
  );
  assert.equal(csrf.status, 403);

  const ok = await handleAuth(
    new Request("https://firstrole.pioneersdma.in/auth/logout", {
      method: "POST",
      headers: { origin: "https://firstrole.pioneersdma.in" },
    }),
    env,
  );
  assert.equal(ok.status, 200);
  assert.ok(ok.headers.get("set-cookie").includes("Max-Age=0"));
});

test("the keyless local identity needs an explicit opt-in and never runs in production", async () => {
  const request = new Request("http://127.0.0.1:8790/api/state");
  assert.equal(await authenticateRequest(request, {}), null);
  assert.equal(await authenticateRequest(request, { FIRSTROLE_ALLOW_LOCAL_PREVIEW: "0" }), null);
  assert.equal(
    await authenticateRequest(request, { FIRSTROLE_ALLOW_LOCAL_PREVIEW: "1", NODE_ENV: "production" }),
    null,
  );
  assert.equal(
    (await authenticateRequest(request, { FIRSTROLE_ALLOW_LOCAL_PREVIEW: "1" }))?.id,
    "local-preview-owner",
  );
});
