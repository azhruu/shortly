/* List search test — kept in its own file so it runs in a separate
   process with a fresh server and store. The list endpoint accepts
   ?q=text: only entries whose code or target URL contains the text
   (case-insensitively) come back, so a dashboard with a search box
   need not fetch the whole store to find one link. A blank ?q=
   means "no search", matching a blank expired filter, and the
   search combines with that filter before sort/offset/limit, so
   X-Total-Count counts the search matches. */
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
  alpha: { url: "https://example.org/Alpha-Path", clicks: 5, created: "2026-01-02T00:00:00.000Z", expiresAt: null },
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

test("?q= matches code or target URL, case-insensitively", async () => {
  // Matches against the target URL's host.
  assert.deepEqual(await page("?q=EXAMPLE.COM"), { total: "2", codes: ["bravo", "charlie"] });
  // Matches the code, whatever the case typed.
  assert.deepEqual(await page("?q=ALPHA"), { total: "1", codes: ["alpha"] });
  // Matches text that appears only in the target URL's path.
  assert.deepEqual(await page("?q=alpha-path"), { total: "1", codes: ["alpha"] });
  // No match is an empty list with a zero total, not an error.
  assert.deepEqual(await page("?q=no-such-link"), { total: "0", codes: [] });
});

test("a blank ?q= means no search, and search combines with the other filters", async () => {
  assert.deepEqual(await page("?q="), { total: "3", codes: ["bravo", "alpha", "charlie"] });
  assert.deepEqual(await page("?q=%20%20"), { total: "3", codes: ["bravo", "alpha", "charlie"] });

  // The expired filter narrows the search matches further.
  assert.deepEqual(await page("?q=example.com&expired=false"), { total: "1", codes: ["bravo"] });
  assert.deepEqual(await page("?q=example.com&expired=true"), { total: "1", codes: ["charlie"] });

  // Sort and limit apply to the matches; the total counts them all.
  assert.deepEqual(await page("?q=example&sort=clicks&limit=2"), { total: "3", codes: ["alpha", "charlie"] });
});
