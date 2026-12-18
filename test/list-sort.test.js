/* List sort test — kept in its own file so it runs in a separate
   process with a fresh server and store. ?sort=clicks|created|code
   orders the list endpoint; a blank sort keeps insertion order and
   an unknown value is a 400. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
// Seed distinct created times so sort=created is deterministic
// (links created back-to-back can share a millisecond).
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  bravo: { url: "https://example.com/bravo", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  alpha: { url: "https://example.com/alpha", clicks: 0, created: "2026-01-02T00:00:00.000Z", expiresAt: null },
  charlie: { url: "https://example.com/charlie", clicks: 0, created: "2026-01-03T00:00:00.000Z", expiresAt: null },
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

test("sort orders by clicks, created and code; blank keeps insertion order", async () => {

  // Two clicks on alpha, one on charlie, none on bravo.
  for (const code of ["alpha", "alpha", "charlie"]) {
    const res = await fetch(`${base}/${code}`, { redirect: "manual" });
    assert.equal(res.status, 302, code);
    await res.text();
  }

  assert.deepEqual(await codes("?sort=clicks"), ["alpha", "charlie", "bravo"]);
  assert.deepEqual(await codes("?sort=code"), ["alpha", "bravo", "charlie"]);
  // Newest first, by the seeded created times.
  assert.deepEqual(await codes("?sort=created"), ["charlie", "alpha", "bravo"]);

  // A blank sort is "not set", like a blank expired filter.
  for (const query of ["", "?sort=", "?sort", "?sort=%20%20"]) {
    assert.deepEqual(await codes(query), ["bravo", "alpha", "charlie"], query);
  }

  // Sort combines with the expired filter.
  assert.deepEqual(await codes("?expired=false&sort=clicks"),
    ["alpha", "charlie", "bravo"]);
  assert.deepEqual(await codes("?expired=true&sort=clicks"), []);

  // A padded or unknown value is still a 400.
  for (const query of ["?sort=%20clicks", "?sort=newest", "?sort=CLICKS"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    assert.match((await bad.json()).error, /sort must be/);
  }
});
