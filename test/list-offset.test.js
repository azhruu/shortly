/* List offset test — kept in its own file so it runs in a separate
   process with a fresh server and store. ?offset=N skips entries
   after filtering and sorting and before ?limit=, so limit+offset
   pages through the list; a blank offset starts from the first
   entry, an offset past the end is an empty list, and anything
   that is not a non-negative whole number is a 400. */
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

test("offset skips entries after sorting and filtering, before limit; blank starts at first", async () => {
  assert.deepEqual(await codes("?offset=0"), ["bravo", "alpha", "charlie"]);
  assert.deepEqual(await codes("?offset=1"), ["alpha", "charlie"]);
  assert.deepEqual(await codes("?offset=2"), ["charlie"]);
  // An offset at or past the end is an empty list, not an error.
  assert.deepEqual(await codes("?offset=3"), []);
  assert.deepEqual(await codes("?offset=99"), []);

  // The skip applies after sorting: page two of most-clicked first.
  assert.deepEqual(await codes("?sort=clicks&limit=2&offset=0"), ["alpha", "charlie"]);
  assert.deepEqual(await codes("?sort=clicks&limit=2&offset=2"), ["bravo"]);
  assert.deepEqual(await codes("?sort=clicks&offset=1"), ["charlie", "bravo"]);
  // And after filtering: only live links, skipping the first.
  assert.deepEqual(await codes("?expired=false&offset=1"), ["alpha"]);

  // A blank offset is "not set", like a blank limit or sort.
  for (const query of ["", "?offset=", "?offset", "?offset=%20%20"]) {
    assert.deepEqual(await codes(query), ["bravo", "alpha", "charlie"], query);
  }

  // Anything that is not a non-negative whole number is a 400.
  for (const query of ["?offset=-1", "?offset=1.5", "?offset=ten", "?offset=%201"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    await bad.text();
  }
});
