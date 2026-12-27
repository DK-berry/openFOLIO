import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { expect, it, vi } from "vitest";

async function fakeShell() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (!address || typeof address === "string" || address.port === 3210) throw Error("Invalid test port");
  const dir = mkdtempSync(join(tmpdir(), "of-session-"));
  const base = "http://127.0.0.1:" + address.port;
  const token = randomBytes(32).toString("hex");
  const secret = randomBytes(24).toString("hex");
  const headers = { authorization: "Bearer " + token };
  copyFileSync("desktop/boot.cjs", join(dir, "boot.cjs"));
  // Exercise the real process-global ring, drain hook and checkpoint callback.
  // IPC releases the two barriers independently of the shell's control pipe.
  buildSync({
    platform: "node",
    bundle: true,
    outfile: join(dir, "server.js"),
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        const { diagnosticSnapshot } = require("./src/server/diagnostics");
        const { onStop, track } = require("./src/server/lifecycle");
        const fs = require("node:fs");
        function mark(step) { fs.appendFileSync("steps", step + "\\n"); }
        globalThis.folioRepository = {
          isOpen: () => true, client: { pragma: mark },
        };
        onStop(() => mark("stopped"));
        function barrier(step) {
          return new Promise(resolve => {
            function release(value) {
              if (value !== step) return;
              process.off("message", release);
              mark(step);
              resolve();
            }
            process.on("message", release);
          });
        }
        globalThis.openfolio.ready(async () => {});
        console.log(globalThis.openfolio.keys.backup);
        console.error(globalThis.openfolio.keys.backup);
        require("node:http").createServer((req, res) => {
          if (req.url === "/locale") return res.end(JSON.stringify(globalThis.openfolio.uiLocale));
          if (req.url === "/locale/save") {
            return globalThis.openfolio.native("set_ui_locale", {preference:"zh-CN"})
              .then(state => res.end(JSON.stringify(state)), () => res.writeHead(500).end());
          }
          if (req.url === "/locale/read") {
            return globalThis.openfolio.native("get_ui_locale")
              .then(state => res.end(JSON.stringify(state)), () => res.writeHead(500).end());
          }
          if (req.url === "/timings") return res.end(JSON.stringify(diagnosticSnapshot()));
          if (req.url === "/hold") {
            track(barrier("task"));
            barrier("request").then(() => res.end("finished"));
            return res.write("started ");
          }
          res.end(req.headers["x-nonce"]);
        }).listen(+process.env.PORT, "127.0.0.1");
      `,
    },
  });
  const child = spawn(process.execPath, ["boot.cjs"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "pipe", "ipc"],
    env: {
      NODE_ENV: "test", HOSTNAME: "127.0.0.1",
      PORT: String(address.port), SystemRoot: process.env.SystemRoot,
    },
  });
  const closed = once(child, "close");
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw Error("Expected piped shell control channels");
  let logs = "";
  stdout.on("data", chunk => { logs += chunk; });
  stderr.on("data", chunk => { logs += chunk; });
  const send = (...frames: unknown[]) =>
    stdin.write(frames.map((frame) => JSON.stringify(frame) + "\n").join(""));
  const close = async () => {
    if (child.exitCode === null) stdin.end();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    send({
      OPENFOLIO_SESSION_TOKEN: token, keys: { backup: secret },
      uiLocale: { preference: "system", locale: "en-US" },
      timing: { event: "native-spawn", bucket: 1, path: secret },
    });
    await vi.waitFor(() => expect(logs).toContain("listening"), { timeout: 3000 });
    expect((await fetch(base + "/api/health", { headers })).status).toBe(200);
    expect((await fetch(base + "/api/models", { headers })).status).toBe(401);
    expect((await fetch(base + "/_session", { headers, method: "POST" })).status).toBe(401);
    send(
      { v: 2, kind: "healthy", timing: { event: "native-healthy", bucket: 2 } },
      { v: 2, kind: "timing", timing: { event: "native-ready", bucket: 3, title: secret } },
      { v: 2, kind: "timing", timing: { event: secret, bucket: 0 } },
      { v: 2, kind: "timing", timing: { event: "native-ready", bucket: 99 } },
    );
    await vi.waitFor(() => expect(logs).toContain("activated"));
    expect(await (await fetch(base + "/_launch")).text()).toContain('lang="en"');
    const exchange = await fetch(base + "/_session", { headers, method: "POST" });
    expect(exchange.status).toBe(204);
    expect((await fetch(base + "/api/health", { headers })).status).toBe(401);
    expect((await fetch(base + "/_session", { headers, method: "POST" })).status).toBe(401);
    const cookie = exchange.headers.get("set-cookie")!.split(";")[0];
    return {
      token, secret, child, closed, send, close, logs: () => logs,
      steps: () => readFileSync(join(dir, "steps"), "utf8").trim().split("\n"),
      get: (path: string) => fetch(base + path, { headers: { cookie, "x-nonce": "ignored" } }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

it("uses the native locale from startup and only switches after validated v2 acknowledgements", async () => {
  const shell = await fakeShell();
  try {
    const initial = { preference: "system", locale: "en-US" };
    const chosen = { preference: "zh-CN", locale: "zh-CN" };
    expect(await (await shell.get("/locale")).json()).toEqual(initial);
    const write = shell.get("/locale/save");
    await vi.waitFor(() => expect(shell.logs()).toContain('"op":"set_ui_locale"'));
    expect(await (await shell.get("/locale")).json()).toEqual(initial);
    shell.send({ v: 2, seq: 1, kind: "result", payload: chosen });
    expect(await (await write).json()).toEqual(chosen);
    expect(await (await shell.get("/locale")).json()).toEqual(chosen);
    const read = shell.get("/locale/read");
    await vi.waitFor(() => expect(shell.logs()).toContain('"op":"get_ui_locale"'));
    shell.send({ v: 2, seq: 2, kind: "result", payload: { preference: "en-US", locale: "zh-CN" } });
    expect((await read).status).toBe(500);
    expect(await (await shell.get("/locale")).json()).toEqual(chosen);
  } finally {
    await shell.close();
  }
});

it("limits the bootstrap bearer, varies CSP nonces and isolates control output and native timings", async () => {
  const shell = await fakeShell();
  try {
    const first = await shell.get("/triage");
    const nonce = await first.text();
    const policy = first.headers.get("content-security-policy");
    expect(policy).toContain("script-src 'self' 'nonce-" + nonce + "';");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(nonce).not.toBe("ignored");
    expect(await (await shell.get("/triage")).text()).not.toBe(nonce);
    expect(await (await shell.get("/timings")).json()).toEqual({
      version: 1,
      events: [
        { event: "native-spawn", bucket: 1 },
        { event: "native-healthy", bucket: 2 },
        { event: "native-ready", bucket: 3 },
      ],
    });
    expect(shell.logs()).not.toContain(shell.token);
    expect(shell.logs()).not.toContain(shell.secret);
  } finally {
    await shell.close();
  }
});

it.each(["request", "task"])("refuses new HTTP work and ACKs after both barriers when %s finishes first", async (first) => {
  const shell = await fakeShell();
  const second = first === "request" ? "task" : "request";
  try {
    const active = await shell.get("/hold");
    expect(active.status).toBe(200);
    shell.send({ v: 2, kind: "drain" }, { v: 2, kind: "drain" });
    await vi.waitFor(() => expect(shell.steps()).toEqual(["stopped"]));
    expect((await shell.get("/triage")).status).toBe(503);
    shell.child.send(first);
    await vi.waitFor(() => expect(shell.steps()).toEqual(["stopped", first]));
    expect(shell.logs()).not.toContain("drained");
    expect((await shell.get("/triage")).status).toBe(503);
    shell.child.send(second);
    expect(await active.text()).toBe("started finished");
    expect(await shell.closed).toEqual([0, null]);
    expect(shell.steps()).toEqual(["stopped", first, second, "wal_checkpoint(PASSIVE)"]);
    expect(shell.logs().match(/OF:\{"v":2,"op":"drained"\}\n/g)).toHaveLength(1);
  } finally {
    await shell.close();
  }
}, 10_000);
