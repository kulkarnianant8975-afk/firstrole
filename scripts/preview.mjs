import { createServer } from "node:http";
import { env } from "./runtime-env.mjs";
import { handleAPI } from "../server/api.mjs";
const port = Number(process.env.PORT || 8790);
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
    const headers = new Headers(req.headers);
    headers.set("oai-authenticated-user-id", "local-preview-owner");
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers,
      ...(!["GET", "HEAD"].includes(req.method) ? { body } : {}),
    });
    let response;
    if (req.url.startsWith("/api/")) response = await handleAPI(request, env);
    else {
      const worker = (await import("../dist/server/index.js")).default;
      response = await worker.fetch(request, env);
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e.message);
    res.writeHead(500);
    res.end("Preview error");
  }
}).listen(port, process.env.HOST || "127.0.0.1", () =>
  console.log(`Local: http://127.0.0.1:${port}`),
);
