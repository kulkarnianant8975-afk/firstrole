import { createServer } from "node:http";
import { env } from "./runtime-env.mjs";
import { handleAPI } from "../server/api.mjs";
import {
  handleAuth,
  publicOrigin,
  withAuthenticatedHeaders,
} from "../server/auth.mjs";

const port = Number(process.env.PORT || 8790);

function writeResponseHeaders(res, response) {
  const headers = {};
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() !== "set-cookie") headers[key] = value;
  }
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [];
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
}

createServer(async (req, res) => {
  try {
    let body = "";
    for await (const part of req) {
      body += part;
      if (body.length > 16000) {
        res.writeHead(413);
        res.end();
        return;
      }
    }
    const rawRequest = new Request(`http://${req.headers.host || "127.0.0.1"}${req.url}`, {
      method: req.method,
      headers: new Headers(req.headers),
      ...(!["GET", "HEAD"].includes(req.method) ? { body } : {}),
    });
    const origin = publicOrigin(rawRequest, env);
    const baseRequest = new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: rawRequest.headers,
      ...(!["GET", "HEAD"].includes(req.method) ? { body } : {}),
    });

    let response = null;
    if (req.url === "/healthz" && req.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        const latest = await env.DB.prepare(
          "SELECT updated_at, status FROM runs ORDER BY updated_at DESC LIMIT 1",
        ).first();
        response = Response.json(
          {
            ok: true,
            db: "ok",
            lastRunAt: latest?.updated_at || null,
            lastRunStatus: latest?.status || "not-started",
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      } catch {
        response = Response.json({ ok: false, db: "error" }, { status: 503 });
      }
    }
    if (!response && (req.url.startsWith("/auth/") || req.url === "/privacy")) {
      response = await handleAuth(baseRequest, env);
    }
    if (!response) {
      const authedRequest = await withAuthenticatedHeaders(baseRequest, env);
      if (req.url.startsWith("/api/")) {
        response = await handleAPI(authedRequest, env);
      } else {
        const worker = (await import("../dist/server/index.js")).default;
        response = await worker.fetch(authedRequest, env);
      }
    }
    writeResponseHeaders(res, response);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e.message);
    res.writeHead(500);
    res.end("Preview error");
  }
}).listen(port, process.env.HOST || "127.0.0.1", () =>
  console.log(`Local: http://127.0.0.1:${port}`),
);
