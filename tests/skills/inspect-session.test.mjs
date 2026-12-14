// Tests for src/skills/doc-detective-inspect/scripts/inspect-session.mjs against a fake inspect.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const helper = path.join(here, "../../src/skills/doc-detective-inspect/scripts/inspect-session.mjs");
const fake = path.join(here, "fake-inspect.mjs");

function run(args, env = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [helper, ...args], {
    encoding: "utf8",
    env: { ...process.env, DOC_DETECTIVE_BIN: fake, ...env },
    timeout: 30000,
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr, ms: Date.now() - started };
}
const dirOf = (handle) => path.join(os.tmpdir(), handle);
const gone = async (handle) => {
  for (let i = 0; i < 50 && fs.existsSync(dirOf(handle)); i++) await new Promise((r) => setTimeout(r, 100));
  return !fs.existsSync(dirOf(handle));
};

describe("inspect-session.mjs", function () {
  this.timeout(30000);

  it("keeps one session across commands and cleans up on close", async () => {
    const start = run(["start", "http://localhost/x", "-o", "x.spec.json"]);
    assert.equal(start.code, 0, start.err);
    const handle = start.out;
    assert.match(handle, /^dd-inspect-session-/);
    assert.ok(fs.existsSync(dirOf(handle)));

    const first = run(["send", handle, '{"id":1,"op":"query","elementText":"Café ✓"}']);
    assert.equal(first.code, 0, first.err);
    const reply = JSON.parse(first.out);
    assert.equal(reply.id, 1);
    assert.equal(reply.result.echo.elementText, "Café ✓");

    const second = run(["send", handle, '{"id":2,"op":"do"}']);
    assert.equal(JSON.parse(second.out).id, 2, "the same process answers the next command");

    const close = run(["close", handle]);
    assert.equal(close.code, 0, close.err);
    assert.ok(await gone(handle), "close deletes the session folder");
    assert.equal(run(["send", handle, '{"op":"tree"}']).code, 1);
  });

  it("exits nonzero with inspect's stderr when inspect exits before ready", () => {
    const r = run(["start", "http://localhost/x"], { FAKE_INSPECT: "exit" });
    assert.equal(r.code, 1);
    assert.match(r.err, /fake failure/);
    assert.match(r.err, /exited before it was ready/);
    assert.ok(r.ms < 10000);
  });

  it("exits nonzero when inspect isn't ready by the deadline", () => {
    const r = run(["start", "http://localhost/x", "--timeout-s", "1"], { FAKE_INSPECT: "hang" });
    assert.equal(r.code, 1);
    assert.match(r.err, /wasn't ready within 1 s/);
  });

  it("send exits nonzero fast after inspect exits, and the folder goes", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const crash = run(["send", handle, '{"op":"crash"}']);
    assert.equal(crash.code, 1);
    assert.match(crash.err, /inspect exited/);
    assert.match(crash.err, /fake crash/);
    assert.ok(await gone(handle));
    const after = run(["send", handle, '{"op":"tree"}']);
    assert.equal(after.code, 1);
    assert.ok(after.ms < 5000);
  });

  it("send exits nonzero at its deadline, and the session still works", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const slow = run(["send", handle, '{"op":"slow"}', "--timeout-s", "1"]);
    assert.equal(slow.code, 1);
    assert.match(slow.err, /within 1 s/);
    // The late reply is dropped, so the next request gets its own reply.
    assert.equal(JSON.parse(run(["send", handle, '{"id":7,"op":"tree"}']).out).id, 7);
    assert.equal(run(["close", handle]).code, 0);
    assert.ok(await gone(handle));
  });

  it("reads the request from stdin with `-`", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const r = spawnSync(process.execPath, [helper, "send", handle, "-"], {
      input: '\uFEFF{"id":9,"op":"tree"}\r\n',
      encoding: "utf8",
      env: { ...process.env, DOC_DETECTIVE_BIN: fake },
    });
    assert.equal(JSON.parse(r.stdout).id, 9, r.stderr);
    run(["close", handle]);
    assert.ok(await gone(handle));
  });

  it("keeps text outside ASCII intact across socket chunks", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const text = "é✓".repeat(60000);
    const r = spawnSync(process.execPath, [helper, "send", handle, "-"], {
      input: JSON.stringify({ id: 1, op: "query", elementText: text }),
      encoding: "utf8",
      env: { ...process.env, DOC_DETECTIVE_BIN: fake },
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).result.echo.elementText === text, "the reply keeps every character");
    run(["close", handle]);
    assert.ok(await gone(handle));
  });

  it("rejects a send with no request once `--timeout-s` is read", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const r = run(["send", handle, "--timeout-s", "1"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /Usage/);
    assert.equal(JSON.parse(run(["send", handle, '{"id":3,"op":"tree"}']).out).id, 3, "the session still works");
    run(["close", handle]);
    assert.ok(await gone(handle));
  });

  it("answers a null or non-object message without ending the session", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const { port } = JSON.parse(fs.readFileSync(path.join(dirOf(handle), "session.json"), "utf8"));
    for (const raw of ["null", "42", '"x"', '{"token":{"toString":null}}', '{"token":["a"]}']) {
      const reply = await new Promise((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1");
        let out = "";
        s.setEncoding("utf8");
        s.on("data", (d) => { out += d; });
        s.on("end", () => resolve(out));
        s.on("error", reject);
        s.write(raw + "\n");
      });
      assert.match(JSON.parse(reply).error, /Couldn't read the message/, raw);
    }
    assert.equal(JSON.parse(run(["send", handle, '{"id":4,"op":"tree"}']).out).id, 4, "the session still works");
    run(["close", handle]);
    assert.ok(await gone(handle));
  });

  it("close returns only after inspect stops and the folder is gone", () => {
    const handle = run(["start", "http://localhost/x"], { FAKE_INSPECT: "linger" }).out;
    const close = run(["close", handle], { FAKE_INSPECT: "linger" });
    assert.equal(close.code, 0, close.err);
    assert.ok(!fs.existsSync(dirOf(handle)), "the folder is gone when close returns");
  });

  it("at the shutdown deadline, close stops inspect and confirms it exited before it returns", () => {
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dd-inspect-test-")), "pid");
    const env = { FAKE_INSPECT: "stuck", FAKE_PID_FILE: pidFile };
    const handle = run(["start", "http://localhost/x"], env).out;
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    const close = run(["close", handle], env);
    assert.equal(close.code, 0, close.err);
    assert.ok(close.ms >= 4500, `close waited for the deadline (${close.ms} ms)`);
    assert.ok(!fs.existsSync(dirOf(handle)), "the folder is gone when close returns");
    assert.throws(() => process.kill(pid, 0), "inspect is gone when close returns");
    fs.rmSync(path.dirname(pidFile), { recursive: true, force: true });
  });

  it("stops inspect's process group when inspect exits on its own (POSIX)", async function () {
    if (process.platform === "win32") this.skip(); // taskkill on a stale PID could hit another process
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dd-inspect-test-")), "pid");
    const handle = run(["start", "http://localhost/x"], { FAKE_INSPECT: "orphan", FAKE_PID_FILE: pidFile }).out;
    const kid = Number(fs.readFileSync(pidFile, "utf8"));
    run(["send", handle, '{"op":"crash"}']);
    assert.ok(await gone(handle));
    const alive = () => { try { process.kill(kid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 20 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!alive(), "the group's other process is stopped");
    fs.rmSync(path.dirname(pidFile), { recursive: true, force: true });
  });

  it("answers every close when two overlap", async () => {
    const env = { FAKE_INSPECT: "linger" };
    const handle = run(["start", "http://localhost/x"], env).out;
    const runAsync = (args) => new Promise((resolve) => {
      const p = spawn(process.execPath, [helper, ...args], { env: { ...process.env, DOC_DETECTIVE_BIN: fake, ...env } });
      let out = "", err = "";
      p.stdout.on("data", (d) => { out += d; });
      p.stderr.on("data", (d) => { err += d; });
      p.on("close", (code) => resolve({ code, out: out.trim(), err }));
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // `slow` holds inspect for 2 s, so both closes reach it before it answers the first.
    const slow = runAsync(["send", handle, '{"op":"slow"}']);
    await wait(500);
    const first = runAsync(["close", handle]);
    await wait(300);
    const second = runAsync(["close", handle]);
    for (const r of [await first, await second]) {
      assert.equal(r.code, 0, r.err);
      assert.equal(JSON.parse(r.out).result.echo.op, "close", "each close gets its own reply");
    }
    await slow;
    assert.ok(await gone(handle));
  });

  it("prints the ready line with `ready`", async () => {
    const handle = run(["start", "http://localhost/x"]).out;
    const r = run(["ready", handle]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), { event: "ready", tests: [{ testId: "cart", steps: 5 }], test: "cart" });
    run(["close", handle]);
    assert.ok(await gone(handle));
    assert.equal(run(["ready", handle]).code, 1, "no session, no ready line");
  });

  it("rejects a `--timeout-s` that isn't finite or overflows a timer, and keeps large ones", async () => {
    for (const value of ["Infinity", "2147484", "1e400", "0", "-1", "x"]) {
      const r = run(["send", "dd-inspect-session-x", "{}", "--timeout-s", value]);
      assert.equal(r.code, 1, value);
      assert.match(r.err, /Couldn't read `--timeout-s`/, value);
    }
    const handle = run(["start", "http://localhost/x", "--timeout-s", "2147473"]).out;
    assert.match(handle, /^dd-inspect-session-/);
    assert.equal(run(["close", handle, "--timeout-s", "2147473"]).code, 0);
    assert.ok(await gone(handle));
  });

  it("rejects a handle that isn't one `start` printed", () => {
    const r = run(["send", "../../etc", "{}"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /Couldn't read the handle/);
  });
});
