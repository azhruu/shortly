/* List lastClicked test — kept in its own file so it runs in a
   separate process with a fresh server and store. Every list entry
   reports lastClicked, null when the link has never been clicked,
   matching the stats endpoint: the field only exists on the stored
   entry after a first click, so unclicked links used to omit it
   from the list response entirely. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  clicked: {
    url: "https://example.com/clicked", clicks: 2,
    created: "2026-01-01T00:00:00.000Z", expiresAt: null,
    lastClicked: "2026-01-02T00:00:00.000Z",
  },
  fresh: {
    url: "https://example.com/fresh", clicks: 0,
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

test("list entries report lastClicked, null when never clicked", async () => {
  const res = await fetch(`${base}/api/links`);
  assert.equal(res.status, 200);
  const byCode = Object.fromEntries((await res.json()).map((link) => [link.code, link]));

  // A clicked link reports its stored last-click time.
  assert.equal(byCode.clicked.lastClicked, "2026-01-02T00:00:00.000Z");
  // A never-clicked link reports null, like the stats endpoint —
  // the key is present, not missing.
  assert.ok("lastClicked" in byCode.fresh);
  assert.equal(byCode.fresh.lastClicked, null);

  // And it agrees with the stats endpoint for the same link.
  const stats = await (await fetch(`${base}/api/links/fresh`)).json();
  assert.equal(stats.lastClicked, byCode.fresh.lastClicked);

  // After a real click, the list entry carries the click time.
  const redirect = await fetch(`${base}/fresh`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  const after = await (await fetch(`${base}/api/links`)).json();
  const fresh = after.find((link) => link.code === "fresh");
  assert.equal(typeof fresh.lastClicked, "string");
  assert.ok(!isNaN(new Date(fresh.lastClicked).getTime()));
});
