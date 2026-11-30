import { readFile, writeFile, mkdir } from "node:fs/promises";
const path = process.argv[2];
if (!path) throw new Error("Pass an absolute destination HTML path.");
const html = await readFile("dist/client/index.html", "utf8");
const script = html.match(/<script[^>]*src="([^"]+)"[^>]*><\/script>/)[1];
const style = html.match(/<link[^>]*href="([^"]+\.css)"[^>]*>/)[1];
let css = await readFile("dist/client" + style, "utf8");
for (const match of [...css.matchAll(/url\(([^)]+)\)/g)]) {
  const url = match[1].replace(/["']/g, "");
  if (url.startsWith("/assets/")) {
    const bytes = await readFile("dist/client" + url);
    css = css.replace(
      match[0],
      `url(data:font/woff2;base64,${bytes.toString("base64")})`,
    );
  }
}
const js = await readFile("dist/client" + script, "utf8");
const output = html
  .replace(/<script[^>]*src="[^"]+"[^>]*><\/script>/, "")
  .replace(/<link[^>]*href="[^"]+\.css"[^>]*>/, `<style>${css}</style>`)
  .replace(
    "</body>",
    `<script>window.__FIRSTROLE_OFFLINE__=true;</script><script type="module">${js.replaceAll("</script", "<\\/script")}</script></body>`,
  );
await writeFile(path, output);
console.log("Exported the standalone fictional-data preview.");
