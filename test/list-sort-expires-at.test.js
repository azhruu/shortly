/* List sort by expiresAt test — kept in its own file so it runs in
   a separate process with a fresh server and store.
   ?sort=expiresAt orders soonest to expire first, with
   never-expiring links last and ties broken by code. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
// Seed distinct expiry times so the order is deterministic; bravo
// and delta never expire, so they come last by code, and echo has
// already expired, so its past date sorts first of all.
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  bravo: { url: "https://example.com/bravo", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  alpha: { url: "https://example.com/alpha", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: "2030-06-01T00:00:00.000Z" },
  delta: { url: "https://example.com/delta", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  charlie: { url: "https://example.com/charlie", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: "2029-01-01T00:00:00.000Z" },
  echo: { url: "https://example.com/echo", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: "2020-01-01T00:00:00.000Z" },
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

test("sort=expiresAt: soonest expiry first, never-expiring last", async () => {
  assert.deepEqual(await codes("?sort=expiresAt"),
    ["echo", "charlie", "alpha", "bravo", "delta"]);

  // Combines with the expired filter: what dies next among live links.
  assert.deepEqual(await codes("?sort=expiresAt&expired=false"),
    ["charlie", "alpha", "bravo", "delta"]);

  // Combines with limit: the next two links to expire.
  assert.deepEqual(await codes("?sort=expiresAt&expired=false&limit=2"),
    ["charlie", "alpha"]);

  // A padded or wrongly-cased value is still a 400.
  for (const query of ["?sort=%20expiresAt", "?sort=expiresat"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    assert.match((await bad.json()).error, /sort must be/);
  }
});
