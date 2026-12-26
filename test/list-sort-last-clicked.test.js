/* List sort by lastClicked test — kept in its own file so it runs in
   a separate process with a fresh server and store.
   ?sort=lastClicked orders most recently clicked first, with
   never-clicked links last and ties broken by code. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
// Seed distinct lastClicked times so the order is deterministic;
// bravo and delta were never clicked, so they come last by code.
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  bravo: { url: "https://example.com/bravo", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  alpha: { url: "https://example.com/alpha", clicks: 2, created: "2026-01-01T00:00:00.000Z", expiresAt: null, lastClicked: "2026-01-02T00:00:00.000Z" },
  delta: { url: "https://example.com/delta", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  charlie: { url: "https://example.com/charlie", clicks: 1, created: "2026-01-01T00:00:00.000Z", expiresAt: null, lastClicked: "2026-01-03T00:00:00.000Z" },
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

async function codes(query) {
  const res = await fetch(`${base}/api/links${query}`);
  assert.equal(res.status, 200, query);
  return (await res.json()).map((link) => link.code);
}

test("sort=lastClicked: most recently clicked first, never-clicked last", async () => {
  assert.deepEqual(await codes("?sort=lastClicked"),
    ["charlie", "alpha", "bravo", "delta"]);

  // Combines with limit: the two most recently used links.
  assert.deepEqual(await codes("?sort=lastClicked&limit=2"), ["charlie", "alpha"]);

  // A real click moves bravo to the front.
  const res = await fetch(`${base}/bravo`, { redirect: "manual" });
  assert.equal(res.status, 302);
  await res.text();
  assert.deepEqual(await codes("?sort=lastClicked"),
    ["bravo", "charlie", "alpha", "delta"]);

  // A padded or wrongly-cased value is still a 400.
  for (const query of ["?sort=%20lastClicked", "?sort=lastclicked"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    assert.match((await bad.json()).error, /sort must be/);
  }
});
