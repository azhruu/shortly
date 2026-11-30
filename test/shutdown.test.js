/* Shortly graceful-shutdown test — node:test, zero dependencies.
   Spawns the real server as a child process (the SIGTERM/SIGINT
   handlers only live in the require.main branch, so an in-process
   import cannot exercise them), checks it answers /health, sends
   SIGTERM the way docker stop does, and asserts it exits cleanly
   (code 0) instead of being killed mid-request. Run with: npm test */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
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

function get(pathname, port) {
  return new Promise((resolve, reject) => {
    // agent: false, so no idle keep-alive socket is left open — one
    // would hold server.close() up and make the shutdown look slow.
    const req = http.get({ host: "127.0.0.1", port, path: pathname, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("request timed out")));
  });
}

test("SIGTERM shuts the server down gracefully with exit code 0", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-shutdown-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DATA_FILE: path.join(tmpDir, "data.json") },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  try {
    // Wait until the server prints its listening line, so we know it
    // is up before probing it.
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

    assert.equal(await get("/health", port), 200);

    const started = Date.now();
    const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
    child.kill("SIGTERM");
    const { code, signal } = await exited;
    const tookMs = Date.now() - started;

    assert.equal(signal, null);   // exited by itself, not killed
    assert.equal(code, 0);        // clean exit, not an error code
    assert.ok(tookMs < 5000, `shutdown took ${tookMs}ms — should be near-instant`);

    // The port is closed: nothing is left listening after the exit.
    await assert.rejects(get("/health", port), /ECONNREFUSED/);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
