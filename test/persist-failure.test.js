/* Shortly persist-failure test — node:test, zero dependencies.
   Spawns the real server as a child process with DATA_FILE inside a
   directory that does not exist, so every persist() fails: a failed
   write used to throw inside the request handler and crash the whole
   server process. A create must now answer 500 (with the link rolled
   back, so no 201 is ever claimed for a link that would vanish on
   restart) and the server must keep serving afterwards.
   Run with: npm test */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const net = require("node:net");

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(dataFile) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DATA_FILE: dataFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error("server did not start in time")), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (/Shortly listening on /.test(stdout)) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with code ${code}: ${stderr}`));
    });
  });
  return { child, port, getStderr: () => stderr };
}

test("a failed persist answers 500, rolls the link back, and the server stays up", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-persist-fail-"));
  // The parent directory does not exist, so the atomic write can never
  // succeed (ENOENT) — the same failure a full disk or a read-only
  // volume produces, without needing either.
  const dataFile = path.join(tmpDir, "missing-dir", "data.json");

  const { child, port, getStderr } = await startServer(dataFile);
  try {
    const created = await fetch(`http://127.0.0.1:${port}/api/shorten`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/will-not-persist" }),
    });
    assert.equal(created.status, 500);
    assert.match((await created.json()).error, /could not save link/);

    // The failure is logged to stderr, so the operator can see the
    // store is unwritable.
    assert.match(getStderr(), /cannot persist store/);

    // The server is still alive after the failed write.
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).links, 0);

    // The rolled-back link is not served, so no client can ever
    // follow a short URL that would vanish on restart.
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/links`)).status, 200);
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/links`)).json(), []);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
