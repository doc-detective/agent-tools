// A stand-in for `doc-detective record --stdio`, so the helper's tests run without Chrome.
// FAKE_RECORD=exit: exit before ready. FAKE_RECORD=hang: never get ready.
// FAKE_RECORD=linger: on close, reply and then exit 1.5 s later.
// FAKE_RECORD=stuck: on close, reply and never exit; writes its pid to FAKE_PID_FILE.
// FAKE_RECORD=orphan: start a child in its own process group, write its pid to FAKE_PID_FILE.
// Requests: {"op":"slow"} replies after 2 s, {"op":"crash"} exits, {"op":"close"} replies and exits.
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const mode = process.env.FAKE_RECORD;
const [command, ...rest] = process.argv.slice(2);
if (command !== "record" || !rest.includes("--stdio")) {
  process.stderr.write(`Couldn't run: expected \`record ... --stdio\`, got \`${process.argv.slice(2).join(" ")}\`.\n`);
  process.exit(2);
}
if (mode === "exit") {
  process.stderr.write("Couldn't open the page: fake failure.\n");
  process.exit(1);
}
if (mode === "orphan") {
  const kid = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  fs.writeFileSync(process.env.FAKE_PID_FILE, String(kid.pid));
}
if (mode === "stuck") {
  fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid));
  setInterval(() => {}, 1000);
}
if (mode === "hang") setInterval(() => {}, 1000);
else {
  process.stdout.write(JSON.stringify({ event: "ready" }) + "\n");
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.op === "slow") await new Promise((r) => setTimeout(r, 2000));
    if (request.op === "crash") {
      process.stderr.write("fake crash\n");
      process.exit(3);
    }
    process.stdout.write(JSON.stringify({ id: request.id ?? null, ok: true, result: { echo: request } }) + "\n");
    if (request.op === "close" && mode !== "stuck") setTimeout(() => process.exit(0), mode === "linger" ? 1500 : 0);
  }
}
