import {
  readFile,
  readdir,
  mkdir,
  writeFile,
  copyFile,
} from "node:fs/promises";
import { build } from "esbuild";
const assets = {};
const companySources = await readFile("config/company-sources.json", "utf8");
async function walk(dir, prefix = "") {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory())
      await walk(`${dir}/${item.name}`, `${prefix}/${item.name}`);
    else {
      const name = `${prefix}/${item.name}`,
        buf = await readFile(`${dir}/${item.name}`);
      assets[name] = {
        body: buf.toString("base64"),
        type: name.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : name.endsWith(".css")
            ? "text/css; charset=utf-8"
            : name.endsWith(".woff2")
              ? "font/woff2"
              : name.endsWith(".woff")
                ? "font/woff"
                : name.endsWith(".svg")
                  ? "image/svg+xml"
                  : name.endsWith(".png")
                    ? "image/png"
                    : name.endsWith(".webmanifest")
                      ? "application/manifest+json"
                  : "text/html; charset=utf-8",
      };
    }
  }
}
await walk("dist/client");
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await build({
  stdin: {
    contents: `import {handleAPI} from './server/api.mjs';import {handleMCP} from './server/mcp.mjs';import {handleRazorpayWebhook} from './server/billing.mjs';const assets=${JSON.stringify(assets)};const sources=${JSON.stringify(companySources)};export default {async fetch(request,env){env={...env,COMPANY_SOURCES:env.COMPANY_SOURCES??sources};const path=new URL(request.url).pathname;if(path==='/mcp' && request.method==='POST')return handleMCP(request,env);if(path==='/billing/razorpay-webhook' && request.method==='POST')return handleRazorpayWebhook(request,env);if(path.startsWith('/api/'))return handleAPI(request,env);if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});const asset=assets[path]||(path.includes('.')?null:assets['/index.html']);if(!asset)return new Response('Not found',{status:404});const bytes=Uint8Array.from(atob(asset.body),c=>c.charCodeAt(0));return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Type':asset.type,'Cache-Control':path.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','Content-Security-Policy':"default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.razorpay.com; font-src 'self' data:; connect-src 'self' https://*.razorpay.com; frame-src https://api.razorpay.com https://checkout.razorpay.com; object-src 'none'; base-uri 'self'; form-action 'self'"}});}};`,
    resolveDir: process.cwd(),
    sourcefile: "worker-entry.mjs",
  },
  bundle: true,
  format: "esm",
  target: "es2022",
  platform: "browser",
  outfile: "dist/server/index.js",
  // Server-only packages, loaded on demand by the worker process.
  external: ["playwright-core", "@anthropic-ai/sdk", "web-push"],
  minify: true,
});
try {
  await copyFile(".openai/hosting.json", "dist/.openai/hosting.json");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
console.log("Built React app and API Worker.");
