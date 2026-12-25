/* Health totalClicks test — kept in its own file so it runs in a
   separate process with a fresh server and store. GET /health
   reports totalClicks, the sum of every link's click count, so a
   monitor can chart traffic without fetching and summing the whole
   link list. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  popular: {
    url: "https://example.com/popular", clicks: 7,
    created: "2026-01-01T00:00:00.000Z", expiresAt: null,
  },
  quiet: {
    url: "https://example.com/quiet", clicks: 0,
    created: "2026-01-02T00:00:00.000Z", expiresAt: null,
  },
  // A hand-edited entry with no click count at all counts as 0,
  // the same normalisation load() applies.
  uncounted: {
    url: "https://example.com/uncounted",
    created: "2026-01-03T00:00:00.000Z", expiresAt: null,
  },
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

test("GET /health reports totalClicks across all links", async () => {
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.status, "ok");
  assert.equal(health.links, 3);
  assert.equal(health.totalClicks, 7);

  // A real click moves the total; a HEAD probe does not.
  const redirect = await fetch(`${base}/quiet`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  const head = await fetch(`${base}/popular`, { method: "HEAD", redirect: "manual" });
  assert.equal(head.status, 302);

  const after = await (await fetch(`${base}/health`)).json();
  assert.equal(after.totalClicks, 8);
});
