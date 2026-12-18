#!/usr/bin/env node
// Keep one `doc-detective inspect --stdio` session open across shell commands.
//
//   node inspect-session.mjs start <url | --app ...> -o <file> [--timeout-s 60]
//   node inspect-session.mjs ready <handle>                    (inspect's `ready` line: the tests, and the one chosen)
//   node inspect-session.mjs send <handle> '<json request>' [--timeout-s 30]   (`-` reads it from stdin)
//   node inspect-session.mjs close <handle> [--timeout-s 30]
//
// `start` launches a detached server that owns inspect and prints a handle.
// `send` passes one request to it over a 127.0.0.1 socket guarded by a random
// token, and prints the one reply line. Requests never touch the disk. The
// server keeps its port and token in a private temp folder, and deletes the
// folder when it ends for any reason.
//
// DOC_DETECTIVE_BIN overrides `npx doc-detective`. A `.js` path runs with node.
// Stdlib only.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const PREFIX = "dd-inspect-session-";
const LOG_LIMIT = 64 * 1024;

function fail(message, log) {
  if (log) process.stderr.write(log.endsWith("\n") ? log : log + "\n");
  process.stderr.write(message + "\n");
  process.exit(1);
}

// Pull `--timeout-s N` out of argv; the rest passes through untouched.
function takeTimeout(args, fallback) {
  const i = args.indexOf("--timeout-s");
  if (i === -1) return fallback;
  const value = Number(args[i + 1]);
  // The client waits 10 s past it, and a Node timer fires at once past 2^31 - 1 ms.
  if (!(Number.isFinite(value) && value > 0 && (value + 10) * 1000 <= 2147483647))
    fail("Couldn't read `--timeout-s`. Give a number of seconds above 0, up to 2147473.");
  args.splice(i, 2);
  return value;
}

function sessionDir(handle) {
  if (!new RegExp(`^${PREFIX}[A-Za-z0-9]+$`).test(handle || ""))
    fail(`Couldn't read the handle \`${handle}\`. Use the one \`start\` printed.`);
  return path.join(os.tmpdir(), handle);
}

function inspectCommand(args) {
  const bin = process.env.DOC_DETECTIVE_BIN;
  if (bin && /\.[cm]?js$/.test(bin)) return { cmd: process.execPath, args: [bin, "inspect", ...args] };
  const [cmd, ...pre] = bin ? [bin] : ["npx", "doc-detective"];
  return { cmd, args: [...pre, "inspect", ...args] };
}

function killTree(child) {
  if (process.platform === "win32") {
    // taskkill on a stale PID could stop an unrelated process.
    if (child.exitCode !== null || child.signalCode !== null) return;
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
  } else {
    // The group outlives its leader: Chrome may still run after inspect exits.
    try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
  }
}

// ─── server (runs detached, owns inspect) ────────────────────

function serve(dir, timeoutS, inspectArgs) {
  const status = (value) => {
    process.stdout.write(JSON.stringify(value) + "\n");
    process.stdout.end();
  };
  process.stdout.on("error", () => {});
  let log = "";
  let ready = false;
  let ended = false;
  const pending = []; // FIFO of reply handlers; inspect replies in order
  const token = crypto.randomBytes(32).toString("hex");

  let { cmd, args } = inspectCommand(inspectArgs);
  const win = process.platform === "win32";
  // npx is npx.cmd on Windows, and a .cmd needs cmd.exe, which expands `%` in a URL. Run npm's
  // npx-cli.js with node instead, so no shell sees the arguments.
  const npxCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
  if (win && /^npx(\.cmd)?$/i.test(cmd) && fs.existsSync(npxCli)) [cmd, args] = [process.execPath, [npxCli, ...args]];
  const shell = win && !/\.exe$/i.test(cmd);
  const quote = (a) => `"${a.replace(/"/g, '""')}"`;
  const child = spawn(shell ? [cmd, ...args].map(quote).join(" ") : cmd, shell ? [] : args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: !win, // own process group, so killTree reaches Chrome too
    shell,
  });
  child.stdin.on("error", () => {});
  child.stderr.on("data", (d) => { log = (log + d).slice(-LOG_LIMIT); });
  const server = net.createServer(onConnection);
  const closeReplies = []; // close replies wait until inspect has stopped and the folder is gone

  function end(code) {
    if (ended) return;
    ended = true;
    killTree(child);
    while (pending.length) pending.shift()({ error: "Couldn't get a reply: inspect exited.", log, exited: true });
    server.close();
    // Report close only once inspect's exit is confirmed; give up 2 s after the kill.
    const finish = (stopped) => {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const reply of closeReplies) reply(stopped ? null : { error: "Couldn't confirm that inspect stopped.", log });
      setTimeout(() => process.exit(code), 100).unref();
    };
    if (child.exitCode !== null || child.signalCode !== null) return finish(true);
    const confirm = setTimeout(() => finish(false), 2000);
    child.once("exit", () => { clearTimeout(confirm); finish(true); });
  }

  const startTimer = setTimeout(() => {
    status({ ok: false, message: `Couldn't start inspect: it wasn't ready within ${timeoutS} s.`, log });
    end(1);
  }, timeoutS * 1000);

  child.on("error", (e) => { log += `\n${e.message}`; });
  child.on("exit", () => {
    if (!ready && !ended) {
      clearTimeout(startTimer);
      status({ ok: false, message: "Couldn't start inspect: it exited before it was ready.", log });
    }
    end(ready ? 0 : 1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => end(1));
  process.on("uncaughtException", (e) => { log += `\n${e.stack}`; end(1); });

  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    if (!ready) {
      if (!/"event"\s*:\s*"ready"/.test(line)) return;
      ready = true;
      clearTimeout(startTimer);
      server.listen(0, "127.0.0.1", () => {
        fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify({ port: server.address().port, token, ready: line }), { mode: 0o600 });
        status({ ok: true });
      });
      return;
    }
    const handler = pending.shift();
    if (handler) handler({ reply: line });
  });

  // One connection = one request: {"token","request","timeoutS","close"}.
  function onConnection(socket) {
    socket.on("error", () => {});
    const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });
    lines.on("error", () => {}); // a client that exits early resets the socket
    lines.once("line", (raw) => {
      const answer = (value) => socket.end(JSON.stringify(value) + "\n");
      let msg;
      try { msg = JSON.parse(raw); } catch {}
      if (!msg || typeof msg !== "object" || typeof msg.token !== "string") return answer({ error: "Couldn't read the message." });
      const given = Buffer.from(msg.token);
      if (given.length !== token.length || !crypto.timingSafeEqual(given, Buffer.from(token)))
        return answer({ error: "Couldn't use the session: the token doesn't match." });
      if (ended) return answer({ error: "Couldn't get a reply: inspect exited.", log });
      let done = false;
      const timer = setTimeout(() => {
        done = true; // the late reply still arrives; its handler just drops it
        answer({ error: `Couldn't get a reply within ${msg.timeoutS} s.`, log });
        if (msg.close) end(0);
      }, msg.timeoutS * 1000);
      pending.push((result) => {
        if (done) return;
        clearTimeout(timer);
        if (!msg.close) return answer(result);
        // Reply once inspect has stopped (end() runs on its exit), or at the shutdown deadline.
        closeReplies.push((error) => answer(error ?? result));
        child.stdin.end();
        setTimeout(() => end(0), 5000).unref();
      });
      child.stdin.write(String(msg.request).replace(/[\r\n]+/g, " ") + "\n");
    });
  }
}

// ─── clients ─────────────────────────────────────────────────

async function start(args) {
  const timeoutS = takeTimeout(args, 60);
  if (!args.includes("--stdio")) args.push("--stdio");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  fs.chmodSync(dir, 0o700);
  if (process.platform === "win32") // chmod is a no-op there; drop inherited access, keep only this user
    spawnSync("icacls", [dir, "/inheritance:r", "/grant:r", `${os.userInfo().username}:(OI)(CI)F`], { windowsHide: true });
  const server = spawn(process.execPath, [fileURLToPath(import.meta.url), "__serve", dir, String(timeoutS), ...args], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  server.unref();
  const deadline = setTimeout(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fail(`Couldn't start inspect: no answer within ${timeoutS} s.`);
  }, (timeoutS + 10) * 1000);
  // Read the server's one status line. Don't wait for EOF: on Windows the pipe stays open.
  let out = "";
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    server.stdout.destroy();
    let result;
    try { result = JSON.parse(out.split("\n")[0]); } catch { result = { ok: false, message: "Couldn't start the session server." }; }
    if (!result.ok) {
      fs.rmSync(dir, { recursive: true, force: true });
      fail(result.message, result.log);
    }
    process.stdout.write(path.basename(dir) + "\n");
    process.exit(0);
  };
  server.stdout.on("data", (d) => { out += d; if (out.includes("\n")) settle(); });
  server.stdout.on("end", settle);
}

function talk(handle, request, timeoutS, close) {
  const dir = sessionDir(handle);
  let session;
  try { session = JSON.parse(fs.readFileSync(path.join(dir, "session.json"), "utf8")); } catch {
    if (close) process.exit(0); // already gone
    fail(`Couldn't find the session \`${handle}\`. It ended, or \`start\` failed.`);
  }
  const socket = net.connect(session.port, "127.0.0.1");
  // Backstop in case the server itself hangs; the server enforces timeoutS.
  const backstop = setTimeout(() => fail(`Couldn't get a reply within ${timeoutS} s.`), (timeoutS + 10) * 1000);
  let out = "";
  socket.on("error", () => {
    if (close) { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); } // server already gone
    fail(`Couldn't reach the session \`${handle}\`. It ended.`);
  });
  socket.setEncoding("utf8"); // a character split across chunks stays whole
  socket.on("data", (d) => { out += d; });
  socket.on("end", () => {
    clearTimeout(backstop);
    let result;
    try { result = JSON.parse(out); } catch { fail("Couldn't read the reply from the session server."); }
    if (result.error && !(close && result.exited)) fail(result.error, result.log);
    // Exit once the reply is flushed: a long reply to a pipe would otherwise be cut off.
    process.stdout.write((result.reply ?? "") + "\n", () => process.exit(0));
  });
  socket.write(JSON.stringify({ token: session.token, request, timeoutS, close }) + "\n");
}

const [command, ...rest] = process.argv.slice(2);
// Read `--timeout-s` first, so the count below is of the handle and the request alone.
const timeoutS = ["send", "close"].includes(command) ? takeTimeout(rest, 30) : 0;
if (command === "__serve") serve(rest[0], Number(rest[1]), rest.slice(2));
else if (command === "start") start(rest);
else if (command === "send" && rest.length >= 2) {
  // `-` reads the request from stdin: Windows PowerShell 5.1 strips the quotes from JSON arguments.
  const request = rest[1] === "-" ? fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim() : rest[1];
  talk(rest[0], request, timeoutS, false);
} else if (command === "close" && rest.length >= 1) {
  talk(rest[0], JSON.stringify({ op: "close" }), timeoutS, true);
} else if (command === "ready" && rest.length >= 1) {
  let session;
  try { session = JSON.parse(fs.readFileSync(path.join(sessionDir(rest[0]), "session.json"), "utf8")); } catch {
    fail(`Couldn't find the session \`${rest[0]}\`. It ended, or \`start\` failed.`);
  }
  process.stdout.write(session.ready + "\n");
} else {
  fail("Usage: inspect-session.mjs start <url> -o <file> | ready <handle> | send <handle> '<json>' | close <handle>. Add `--timeout-s <n>` to change the wait.");
}
