const SESSION_COOKIE = "firstrole_session";
const OAUTH_COOKIE = "firstrole_oauth";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_TTL_MS = 10 * 60 * 1000;

function toBase64Url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signToken(payload, secret) {
  if (!secret || typeof secret !== "string")
    throw new Error("Session secret is required.");
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
  );
  return `${body}.${toBase64Url(sig)}`;
}

export async function verifyToken(token, secret, now = Date.now()) {
  if (!token || !secret || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sigPart = token.slice(dot + 1);
  try {
    const key = await hmacKey(secret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(sigPart),
      new TextEncoder().encode(body),
    );
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    if (!payload || typeof payload !== "object") return null;
    if (!Number.isFinite(payload.exp) || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(request) {
  const header = request.headers.get("cookie") || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) cookies[name] = value;
  }
  return cookies;
}

export function publicOrigin(request, env = {}) {
  if (env.FIRSTROLE_PUBLIC_ORIGIN) {
    try {
      return new URL(env.FIRSTROLE_PUBLIC_ORIGIN).origin;
    } catch {
      /* Ignore invalid override and fall back to request origin. */
    }
  }
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedHost && (forwardedProto === "https" || forwardedProto === "http")) {
    try {
      return new URL(`${forwardedProto}://${forwardedHost}`).origin;
    } catch {
      /* Fall back to request URL origin. */
    }
  }
  return new URL(request.url).origin;
}

function cookieString(name, value, { path = "/", maxAge, secure = false } = {}) {
  const parts = [`${name}=${value}`, `Path=${path}`, "HttpOnly", "SameSite=Lax"];
  if (Number.isInteger(maxAge)) parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

export async function authenticateRequest(request, env = {}) {
  const cookies = parseCookies(request);
  const secret = env.FIRSTROLE_SESSION_SECRET;
  if (cookies[SESSION_COOKIE] && secret) {
    const session = await verifyToken(cookies[SESSION_COOKIE], secret);
    if (session && typeof session.id === "string" && session.id) {
      return {
        id: session.id,
        email: typeof session.email === "string" ? session.email : "",
        name: typeof session.name === "string" ? session.name : "",
      };
    }
  }
  // The keyless local identity is staff, so it must be switched on explicitly.
  if (
    env.FIRSTROLE_ALLOW_LOCAL_PREVIEW === "1" &&
    env.NODE_ENV !== "production" &&
    !env.GOOGLE_CLIENT_ID
  ) {
    return { id: "local-preview-owner", email: "", name: "Local preview" };
  }
  return null;
}

export async function withAuthenticatedHeaders(request, env = {}) {
  const headers = new Headers(request.headers);
  headers.delete("oai-authenticated-user-id");
  headers.delete("oai-authenticated-user-email");
  headers.delete("oai-authenticated-user-name");
  const user = await authenticateRequest(request, env);
  if (user) {
    headers.set("oai-authenticated-user-id", user.id);
    if (user.email) headers.set("oai-authenticated-user-email", user.email);
    if (user.name) headers.set("oai-authenticated-user-name", user.name);
  }
  return new Request(request, { headers });
}

export async function handleAuth(request, env = {}) {
  const url = new URL(request.url);
  const origin = publicOrigin(request, env);
  const secure = origin.startsWith("https://");

  if (url.pathname === "/privacy" && request.method === "GET") {
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>FirstRole Privacy Policy</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 16px;line-height:1.6"><h1>FirstRole Privacy Policy</h1><p>FirstRole uses Google Sign-In solely to authenticate students and placement staff and isolate saved jobs and role preferences per account.</p><p>Placement staff at the institute can see the name and email of each student who signs in, so they can help with placements.</p><p>We only request your verified Google email address, display name, and account identifier. No data is sold or shared with third parties.</p><p>Contact: <a href="mailto:kulkarnianant8975@gmail.com">kulkarnianant8975@gmail.com</a></p></body></html>`,
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
    );
  }

  if (url.pathname === "/auth/google" && request.method === "GET") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.FIRSTROLE_SESSION_SECRET) {
      return Response.json(
        { error: "Google sign-in is not configured on this server." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    const state = toBase64Url(crypto.getRandomValues(new Uint8Array(18)));
    const codeVerifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = await pkceChallenge(codeVerifier);
    const oauthCookie = await signToken(
      { state, codeVerifier, exp: Date.now() + OAUTH_TTL_MS },
      env.FIRSTROLE_SESSION_SECRET,
    );
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: `${origin}/auth/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    return new Response(null, {
      status: 302,
      headers: {
        Location: `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
        "Cache-Control": "no-store",
        "Set-Cookie": cookieString(OAUTH_COOKIE, oauthCookie, {
          path: "/auth/google/callback",
          maxAge: 600,
          secure,
        }),
      },
    });
  }

  if (url.pathname === "/auth/google/callback" && request.method === "GET") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.FIRSTROLE_SESSION_SECRET) {
      return Response.json(
        { error: "Google sign-in is not configured on this server." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    const oauthError = url.searchParams.get("error");
    if (oauthError) {
      return new Response("Google sign-in was cancelled or denied.", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const cookies = parseCookies(request);
    const pending = await verifyToken(cookies[OAUTH_COOKIE], env.FIRSTROLE_SESSION_SECRET);
    if (!code || !state || !pending || pending.state !== state) {
      return new Response("Invalid or expired sign-in state. Please try again.", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${origin}/auth/google/callback`,
        grant_type: "authorization_code",
        code_verifier: pending.codeVerifier,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenResponse.ok) {
      return new Response("Could not complete Google token exchange.", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const tokenData = await tokenResponse.json();
    if (!tokenData.access_token) {
      return new Response("Google did not return an access token.", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    const userResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!userResponse.ok) {
      return new Response("Could not verify Google profile.", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const profile = await userResponse.json();
    if (!profile.sub || !profile.email || profile.email_verified !== true) {
      return new Response("A verified Google email address is required.", {
        status: 403,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    const sessionToken = await signToken(
      {
        id: `google:${profile.sub}`,
        email: String(profile.email).toLowerCase(),
        name: String(profile.name || profile.email).slice(0, 80),
        exp: Date.now() + SESSION_TTL_MS,
      },
      env.FIRSTROLE_SESSION_SECRET,
    );

    const headers = new Headers({
      Location: "/",
      "Cache-Control": "no-store",
    });
    headers.append(
      "Set-Cookie",
      cookieString(SESSION_COOKIE, sessionToken, {
        path: "/",
        maxAge: Math.floor(SESSION_TTL_MS / 1000),
        secure,
      }),
    );
    headers.append(
      "Set-Cookie",
      cookieString(OAUTH_COOKIE, "", {
        path: "/auth/google/callback",
        maxAge: 0,
        secure,
      }),
    );
    return new Response(null, { status: 302, headers });
  }

  if (url.pathname === "/auth/logout" && request.method === "POST") {
    if (request.headers.get("origin") !== origin) {
      return Response.json(
        { error: "This action must be made from this workspace." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(
      { ok: true },
      {
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": cookieString(SESSION_COOKIE, "", {
            path: "/",
            maxAge: 0,
            secure,
          }),
        },
      },
    );
  }

  return null;
}
