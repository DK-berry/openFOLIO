import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test as base } from "@playwright/test";
import Database from "better-sqlite3";

// Run the production bundle with a live work runner, no account environment,
// and an empty private library. Never reuse a developer or desktop server.
type Library = {
  origin: string;
  restart(): Promise<void>;
  counts(): Record<string, number>;
};
const companion = /^\/api\/(?:work-items|work-artifacts|watches|reader)(?:\/|$)/;

// The standalone launcher changes cwd to its own directory. Copy its small
// manifests, link immutable build assets, and give the server a disposable
// working directory. Do not copy the full dependency tree per test.
function stageServer(directory: string) {
  const output = resolve(".next/standalone");
  mkdirSync(join(directory, ".next"), { recursive: true });
  for (const file of ["server.js", "package.json"])
    copyFileSync(join(output, file), join(directory, file));
  for (const entry of readdirSync(join(output, ".next"), { withFileTypes: true })) {
    const source = join(output, ".next", entry.name);
    const target = join(directory, ".next", entry.name);
    if (entry.isDirectory()) symlinkSync(source, target, "junction");
    else copyFileSync(source, target);
  }
  for (const folder of ["node_modules", "src", "drizzle"])
    symlinkSync(join(output, folder), join(directory, folder), "junction");
  mkdirSync(join(directory, "data"));
  for (const asset of [".next/static", "public", "data/presets"])
    symlinkSync(resolve(asset), join(directory, asset), "junction");
}

export const test = base.extend<{ library: Library }>({
  library: async ({ context }, provide) => {
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    await new Promise<void>((done) => socket.close(() => done()));
    if (!address || typeof address === "string" || [3210, 13210].includes(address.port))
      throw Error("No isolated loopback port");
    const port = String(address.port);
    const origin = "http://127.0.0.1:" + port;
    const root = mkdtempSync(join(realpathSync(tmpdir()), "openfolio-dual-core-"));
    const data = join(root, "data");
    const database = join(data, "app.db");
    const app = join(root, "app");
    const errors: string[] = [];
    let server: ChildProcess | undefined;

    async function stop() {
      const child = server;
      server = undefined;
      if (!child || child.exitCode !== null || child.signalCode) return;
      const exited = once(child, "close");
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 4000);
      try {
        await exited;
      } finally {
        clearTimeout(force);
      }
    }
    async function start() {
      const guard = pathToFileURL(resolve("tests/interop/offline.mjs")).href;
      const child = spawn(process.execPath, ["--import", guard, join(app, "server.js")], {
        cwd: app,
        env: {
          NODE_ENV: "production",
          HOSTNAME: "127.0.0.1",
          PORT: port,
          NEXT_TELEMETRY_DISABLED: "1",
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: root,
          USERPROFILE: root,
          APPDATA: root,
          LOCALAPPDATA: root,
          TMPDIR: root,
          TMP: root,
          TEMP: root,
          FOLIO_DISABLE_LLM: "1",
          FOLIO_ENABLE_SCHEDULES: "0",
          FOLIO_DATA_DIR: data,
          FOLIO_DB_PATH: database,
          FOLIO_CLOUD_STORAGE_DIR: join(root, "cloud"),
          FOLIO_DOWNLOADS_DIR: join(root, "downloads"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      server = child;
      let log = "";
      const append = (chunk: Buffer) => {
        log = (log + chunk).slice(-3000);
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
        const ok = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1500) })
          .then((r) => r.ok)
          .catch(() => false);
        if (ok) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error(
        "Temporary server unavailable (" +
          child.exitCode +
          "): " +
          log.replaceAll(root, "<temporary library>"),
      );
    }
    function counts() {
      const db = new Database(database, { readonly: true, fileMustExist: true });
      try {
        return Object.fromEntries(
          [
            "watch_bindings",
            "work_events",
            "work_items",
            "work_usage",
            "work_receipts",
            "jobs",
          ].map((name) => [
            name,
            Number(
              db
                .prepare("SELECT count(*) FROM " + name)
                .pluck()
                .get(),
            ),
          ]),
        );
      } finally {
        db.close();
      }
    }
    try {
      stageServer(app);
      for (const directory of [data, join(root, "cloud"), join(root, "downloads")])
        mkdirSync(directory);
      context.on("weberror", (error) => errors.push(error.error().message));
      context.on("request", (req) => {
        const path = new URL(req.url()).pathname;
        if (companion.test(path) && !req.headers()["x-library-session"])
          errors.push("Missing session on " + path);
      });
      context.on("response", (res) => {
        const path = new URL(res.url()).pathname;
        if (
          companion.test(path) &&
          res.status() >= 400 &&
          !(res.status() === 409 && path.endsWith("/decision"))
        )
          errors.push(path + " HTTP " + res.status());
      });
      await context.route("**/*", (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin) {
          errors.push("Unexpected browser destination");
          return route.abort();
        }
        return route.continue();
      });
      await start();
      expect(
        (
          await context.request.patch(origin + "/api/profile", {
            data: { onboardingCompleted: true },
          })
        ).ok(),
      ).toBe(true);
      await provide({
        origin,
        counts,
        restart: async () => {
          await stop();
          await start();
        },
      });
      expect(server?.exitCode).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await stop();
      rmSync(root, { recursive: true, force: true });
    }
  },
});
