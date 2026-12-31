/* List unknown-parameter test — kept in its own file so it runs in a
   separate process with a fresh server and store.
   An unknown query parameter on GET /api/links (a typo like ?limt=10
   or ?expird=true) is a 400 naming the parameter, not silently
   ignored: ignoring it would return the whole unfiltered store while
   reporting success, exactly what the parameter was meant to avoid.
   The known parameters keep working, alone and combined. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  alpha: { url: "https://example.com/a", clicks: 3, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  beta: { url: "https://example.com/b", clicks: 9, created: "2026-01-02T00:00:00.000Z", expiresAt: null },
}));

const { server } = require("../server");

let base;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("an unknown query parameter is 400 naming it and the allowed ones", async () => {
  for (const query of ["limt=1", "expird=true", "sort=clicks&limt=1", "page=2"]) {
    const res = await fetch(`${base}/api/links?${query}`);
    assert.equal(res.status, 400, query);
    const body = await res.json();
    assert.match(body.error, /unknown query parameter "(limt|expird|page)"/, query);
    assert.match(body.error, /expired, sort, limit, offset, q/, query);
  }
});

test("the known parameters still work, alone and combined", async () => {
  const plain = await fetch(`${base}/api/links`);
  assert.equal(plain.status, 200);
  assert.equal((await plain.json()).length, 2);

  const combined = await fetch(
    `${base}/api/links?expired=false&sort=clicks&limit=1&offset=0&q=example`);
  assert.equal(combined.status, 200);
  assert.equal(combined.headers.get("x-total-count"), "2");
  const entries = await combined.json();
  assert.deepEqual(entries.map((e) => e.code), ["beta"]);
});
