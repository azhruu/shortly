/* List limit test — kept in its own file so it runs in a separate
   process with a fresh server and store. ?limit=N caps the list
   endpoint after filtering and sorting; a blank limit lists
   everything and anything that is not a positive whole number is
   a 400. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  bravo: { url: "https://example.com/bravo", clicks: 1, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
  alpha: { url: "https://example.com/alpha", clicks: 5, created: "2026-01-02T00:00:00.000Z", expiresAt: null },
  charlie: { url: "https://example.com/charlie", clicks: 3, created: "2026-01-03T00:00:00.000Z", expiresAt: "2020-01-01T00:00:00.000Z" },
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

test("limit caps the list after sorting and filtering; blank lists all", async () => {
  assert.deepEqual(await codes("?limit=1"), ["bravo"]);
  assert.deepEqual(await codes("?limit=2"), ["bravo", "alpha"]);
  // A limit larger than the list returns the whole list.
  assert.deepEqual(await codes("?limit=99"), ["bravo", "alpha", "charlie"]);

  // The cap applies after sorting: the two most-clicked links.
  assert.deepEqual(await codes("?sort=clicks&limit=2"), ["alpha", "charlie"]);
  // And after filtering: only live links, capped at one.
  assert.deepEqual(await codes("?expired=false&limit=1"), ["bravo"]);
  assert.deepEqual(await codes("?expired=true&limit=5"), ["charlie"]);

  // A blank limit is "not set", like a blank sort or expired filter.
  for (const query of ["", "?limit=", "?limit", "?limit=%20%20"]) {
    assert.deepEqual(await codes(query), ["bravo", "alpha", "charlie"], query);
  }

  // Anything that is not a positive whole number is a 400.
  for (const query of ["?limit=0", "?limit=-1", "?limit=1.5", "?limit=ten", "?limit=%202"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    assert.match((await bad.json()).error, /limit must be/);
  }
});
