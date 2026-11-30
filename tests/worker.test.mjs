import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
test("production Worker serves the HTML and every built asset with the right type", async () => {
  const { default: worker } = await import("../dist/server/index.js");
  const page = await worker.fetch(new Request("https://firstrole.test/"), {});
  assert.equal(page.status, 200);
  assert.match(await page.text(), /FirstRole/);
  assert.match(
    page.headers.get("Content-Security-Policy"),
    /script-src 'self'/,
  );
  for (const file of readdirSync("dist/client/assets")) {
    const r = await worker.fetch(
      new Request("https://firstrole.test/assets/" + file),
      {},
    );
    assert.equal(r.status, 200);
    assert.equal(
      (await r.arrayBuffer()).byteLength,
      readFileSync("dist/client/assets/" + file).byteLength,
    );
    if (file.endsWith(".woff2"))
      assert.equal(r.headers.get("content-type"), "font/woff2");
  }
  assert.equal(
    (await worker.fetch(new Request("https://firstrole.test/unknown.js"), {}))
      .status,
    404,
  );
  assert.equal(
    (await worker.fetch(new Request("https://firstrole.test/api/state"), {}))
      .status,
    503,
  );
});
