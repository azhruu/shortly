/* List total-count test — kept in its own file so it runs in a
   separate process with a fresh server and store. The list endpoint
   answers with an X-Total-Count header: how many entries match the
   expired filter before ?offset=/?limit= slice the page out, so a
   paging client knows how many pages there are without fetching the
   whole list just to count it. The body stays the plain array. */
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

async function page(query) {
  const res = await fetch(`${base}/api/links${query}`);
  assert.equal(res.status, 200, query);
  return { total: res.headers.get("x-total-count"), codes: (await res.json()).map((link) => link.code) };
}

test("X-Total-Count counts matches before offset/limit, after the expired filter", async () => {
  // No paging: the total is the whole list.
  assert.deepEqual(await page(""), { total: "3", codes: ["bravo", "alpha", "charlie"] });

  // A page reports the full match count, not the page size.
  assert.deepEqual(await page("?sort=clicks&limit=2&offset=0"), { total: "3", codes: ["alpha", "charlie"] });
  assert.deepEqual(await page("?sort=clicks&limit=2&offset=2"), { total: "3", codes: ["bravo"] });
  // Past the end the page is empty but the total still says how many match.
  assert.deepEqual(await page("?offset=99"), { total: "3", codes: [] });

  // The expired filter narrows the total; sorting does not change it.
  assert.deepEqual(await page("?expired=false&limit=1"), { total: "2", codes: ["bravo"] });
  assert.deepEqual(await page("?expired=true"), { total: "1", codes: ["charlie"] });
  assert.deepEqual(await page("?sort=code&limit=1"), { total: "3", codes: ["alpha"] });
});
