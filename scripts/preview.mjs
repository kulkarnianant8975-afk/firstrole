import { createServer } from "node:http";
import { env } from "./runtime-env.mjs";
import { handleAPI } from "../server/api.mjs";
import {
  handleAuth,
  publicOrigin,
  withAuthenticatedHeaders,
} from "../server/auth.mjs";
import { handleRazorpayWebhook } from "../server/billing.mjs";
import { handleUnsubscribe } from "../server/job-alerts.mjs";

const port = Number(process.env.PORT || 8790);
const WEBHOOK_PATH = "/billing/razorpay-webhook";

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
    // Payment webhooks and resume PDFs are larger; everything else stays small.
    const limit = req.url === WEBHOOK_PATH ? 256_000
      : req.url.startsWith("/api/resume?") || req.url === "/api/resume" ? 2_200_000
      : req.url === "/mcp" || req.url.startsWith("/mcp/") ? 64_000
      : 16000;
    const parts = [];
    let size = 0;
    for await (const part of req) {
      size += part.length;
      if (size > limit) {
        res.writeHead(413);
        res.end();
        return;
      }
      parts.push(part);
    }
    // Kept as bytes so a PDF upload arrives unchanged.
    const body = Buffer.concat(parts);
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
    if (!response && req.url.startsWith("/alerts/unsubscribe?") && req.method === "GET") {
      response = await handleUnsubscribe(baseRequest, env);
    }
    if (!response && req.url === WEBHOOK_PATH && req.method === "POST") {
      response = await handleRazorpayWebhook(baseRequest, env);
    }
    if (!response && (req.url.startsWith("/auth/") || ["/privacy", "/terms", "/refunds", "/contact"].includes(req.url.split("?")[0]))) {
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
