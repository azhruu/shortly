/* List duplicate-parameter test — kept in its own file so it runs in
   a separate process with a fresh server and store.
   A repeated query parameter on GET /api/links (?limit=1&limit=2) is
   ambiguous — this server would read the first value while other
   frameworks read the last — so it is a 400 naming the parameter,
   not a silent choice between the two values the client sent. Each
   parameter once, alone or combined, still works. */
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

test("a repeated query parameter is 400 naming it", async () => {
  for (const query of [
    "limit=1&limit=2",
    "sort=clicks&sort=code",
    "expired=false&expired=true",
    "q=alpha&q=beta",
    "offset=0&offset=1",
    "limit=1&limit=1",
  ]) {
    const res = await fetch(`${base}/api/links?${query}`);
    assert.equal(res.status, 400, query);
    const body = await res.json();
    assert.match(body.error, /query parameter "(limit|sort|expired|q|offset)" must appear at most once/, query);
  }
});

test("each parameter once still works, alone and combined", async () => {
  const plain = await fetch(`${base}/api/links?limit=1`);
  assert.equal(plain.status, 200);
  assert.equal((await plain.json()).length, 1);

  const combined = await fetch(
    `${base}/api/links?expired=false&sort=clicks&limit=1&offset=0&q=example`);
  assert.equal(combined.status, 200);
  assert.equal(combined.headers.get("x-total-count"), "2");
  const entries = await combined.json();
  assert.deepEqual(entries.map((e) => e.code), ["beta"]);
});
