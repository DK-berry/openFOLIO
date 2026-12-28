import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { expect, test as base } from "@playwright/test";
import Database from "better-sqlite3";

const engine = resolve(process.env.OPENFOLIO_TEST_ENGINE || "desktop/src-tauri/engine");

async function pickPort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  await new Promise<void>((done) => socket.close(() => done()));
  if (!address || typeof address === "string" || [3210, 13210].includes(address.port))
    throw Error("Expected an isolated loopback port");
  return address.port;
}

type Library = {
  origin: string;
  version: string;
  directory: string;
  replaceLibrary: () => Promise<Library>;
  restart: () => Promise<Library>;
  restorePrevious: () => Promise<Library>;
  seed: (work: (db: Database.Database) => void) => void;
};

export const test = base.extend<{ openLibrary: (priorEngine?: string) => Promise<Library> }>({
  openLibrary: async ({ context }, provide) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "openfolio-interop-"));
    const origins = new Set<string>();
    const shutdown: (() => Promise<void>)[] = [];
    const errors: string[] = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (origins.has(url.origin)) return route.continue();
      errors.push("Unexpected browser destination");
      return route.abort();
    });
    context.on("weberror", (error) => errors.push(error.error().message));
    try {
      const launch = async (
        port: number,
        existing?: string,
        previous?: string,
        executable = engine,
      ): Promise<Library> => {
        const data = existing ?? mkdtempSync(join(root, "library-"));
        const origin = `http://127.0.0.1:${port}`;
        const token = randomBytes(32).toString("hex");
        const versioned = readFileSync(join(executable, "boot.cjs"), "utf8")
          .includes('report("activated")');
        const versionDir = existsSync(join(executable, "drizzle/0016_v016_reading_plans.sql"))
          ? "v0.16"
          : existsSync(join(executable, "drizzle/0015_v015_generation.sql"))
            ? "v0.15"
            : existsSync(join(executable, "drizzle/0014_v014_generation.sql"))
              ? "v0.14"
              : existsSync(join(executable, "drizzle/0013_v013_platform.sql"))
                ? "v0.13"
                : existsSync(join(executable, "drizzle/0012_v012_gallery_and_board.sql"))
                  ? "v0.12"
                  : existsSync(join(executable, "drizzle/0011_v011_work_and_echo.sql"))
                    ? "v0.11"
                    : "v0.10";
        const selector = join(data, versionDir, "entry", "current");
        const generation = existsSync(selector)
          ? readFileSync(selector, "utf8") : randomBytes(16).toString("hex");
        const folder = versioned ? join(data, versionDir, generation) : data;
        const dbPath = join(folder, "app.db");
        const staging = join(data, "staging");
        mkdirSync(staging, { recursive: true });
        const node = join(executable, process.platform === "win32" ? "node.exe" : "node");
        const guard = pathToFileURL(resolve("tests/interop/offline.mjs")).href;
        const child = spawn(node, ["--import", guard, "boot.cjs"], {
          cwd: executable,
          env: {
            NODE_ENV: "production",
            SystemRoot: process.env.SystemRoot,
            HOME: data,
            USERPROFILE: data,
            APPDATA: data,
            LOCALAPPDATA: data,
            // A private SQLite snapshot must live outside the source library.
            TMPDIR: root,
            TMP: root,
            TEMP: root,
            HOSTNAME: "127.0.0.1",
            PORT: String(port),
            OPENFOLIO_ORIGINAL_ROOT: versioned ? data : undefined,
            OPENFOLIO_LIBRARY_ROOT: folder,
            OPENFOLIO_SMOKE: "1",
            FOLIO_DATA_DIR: folder,
            FOLIO_DOWNLOADS_DIR: staging,
            FOLIO_CLOUD_STORAGE_DIR: join(data, "cloud"),
            FOLIO_DISABLE_SCHEDULERS: "1",
            FOLIO_ENABLE_SCHEDULES: "0",
            FOLIO_DISABLE_LLM: "1",
            NEXT_TELEMETRY_DISABLED: "1",
          },
          stdio: ["pipe", "pipe", "inherit"],
        });
        const ready = Promise.withResolvers<void>();
        const activated = Promise.withResolvers<void>();
        const lines = createInterface({ input: child.stdout });
        lines.on("line", (line) => {
          if (!line.startsWith("OF:")) return;
          const { op } = JSON.parse(line.slice(3));
          if (op === "listening") ready.resolve();
          if (op === "activated") activated.resolve();
        });
        child.once("error", ready.reject);
        const closed = new Promise<void>((done) => {
          child.once("close", (code) => {
            if (code !== 0)
              errors.push(`Engine exited with ${code} (81 = outbound socket)`);
            ready.reject(Error(`Engine failed to start (${code})`));
            done();
          });
        });
        const stop = async () => {
          if (child.exitCode !== null) return;
          child.stdin.end();
          const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
          await closed;
          clearTimeout(timeout);
        };
        shutdown.push(stop);
        child.stdin.write(
          JSON.stringify({ OPENFOLIO_SESSION_TOKEN: token, keys: {} }) + "\n",
        );
        const startup = setTimeout(
          () => ready.reject(Error("Engine startup timed out")),
          15_000,
        );
        await ready.promise.finally(() => clearTimeout(startup));
        origins.add(origin);
        if (versioned) {
          const probe = await context.request.get(origin + "/api/health", {
            headers: { authorization: "Bearer " + token },
          });
          expect(probe.status()).toBe(200);
          child.stdin.write(JSON.stringify({ v: 2, kind: "healthy" }) + "\n");
          const timeout = setTimeout(() => activated.reject(Error("Activation timed out")), 15_000);
          await activated.promise.finally(() => clearTimeout(timeout));
        }
        const login = await context.request.post(origin + "/_session", {
          headers: { authorization: "Bearer " + token },
          maxRedirects: 0,
        });
        expect(login.status()).toBe(204);
        const desktop = await (await context.request.get(origin + "/api/desktop")).json();
        expect(desktop).toMatchObject({
          desktop: true,
          app: { version: expect.any(String) },
        });
        if (!existing) {
          const profile = await context.request.patch(origin + "/api/profile", {
            data: { onboardingCompleted: true },
          });
          expect(await profile.json()).toMatchObject({ totalPapersCount: 0 });
        }
        return {
          origin,
          version: desktop.app.version,
          directory: folder,
          async replaceLibrary() {
            await stop();
            return launch(port, undefined, data);
          },
          async restart() {
            await stop();
            return launch(port, data, previous);
          },
          async restorePrevious() {
            if (!previous) throw Error("Expected another temporary library");
            await stop();
            return launch(port, previous, data);
          },
          seed(work) {
            const db = new Database(dbPath, { fileMustExist: true });
            try {
              db.transaction(work)(db);
            } finally {
              db.close();
            }
          },
        };
      };
      await provide(async (priorEngine) =>
        launch(await pickPort(), undefined, undefined, priorEngine && resolve(priorEngine)),
      );
    } finally {
      await Promise.all(shutdown.map((close) => close()));
      rmSync(root, { recursive: true, force: true });
      expect(errors).toEqual([]);
    }
  },
});
