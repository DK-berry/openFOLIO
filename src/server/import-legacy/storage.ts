import Database from "better-sqlite3";
import { managedGenerations, previousGenerations } from "./schema-registry";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  readdirSync,
  copyFileSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { opendir, open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const attachmentRoots = ["pdfs", "parsed", "clips", "logos"] as const;
export const validRun = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or inconsistent library");
}
export function stripWindowsVerbatimPrefix(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return input;
  const driveMatch = /^\\\\\?\\([A-Za-z]:[\\/].*)$/.exec(input);
  if (driveMatch) return driveMatch[1]!;
  const uncMatch = /^\\\\\?\\UNC\\(.+)$/i.exec(input);
  if (uncMatch) return "\\\\" + uncMatch[1]!;
  return input;
}

export function normalizeRealPath(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const stripped = stripWindowsVerbatimPrefix(input, platform);
  if (platform !== "win32") return stripped;
  return stripped.replace(
    /^([a-z]):([\\/])/,
    (_, drive: string, slash: string) => drive.toUpperCase() + ":" + slash,
  );
}

export function directory(path: string) {
  const cleaned = stripWindowsVerbatimPrefix(path);
  const full = normalizeRealPath(resolve(/*turbopackIgnore: true*/ cleaned));
  requireSafe(
    lstatSync(full).isDirectory() &&
      normalizeRealPath(realpathSync(/*turbopackIgnore: true*/ full)) === full,
  );
  return full;
}
export function regular(file: string) {
  const st = lstatSync(file);
  requireSafe(st.isFile() && st.nlink === 1);
  return st;
}
export function child(root: string, key: string) {
  const target = resolve(root, key),
    rel = relative(root, target);
  requireSafe(rel && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(":"));
  return target;
}
export function sync(path: string) {
  if (process.platform === "win32" && lstatSync(path).isDirectory()) return;
  const fd = openSync(path, process.platform === "win32" ? "r+" : "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function durable(path: string, value: string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, value);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
// Never let SQLite create or update a WAL index in the selected source.
// Capture a stable DB + WAL pair, then let SQLite recover the private copy.
// A checkpoint, new transaction or journal change during capture rejects it.
function privateSnapshot(root: string) {
  const uid = process.getuid?.();
  const parent = join(realpathSync(tmpdir()), "openfolio-import-" + (uid ?? "user"));
  requireSafe(
    !parent.startsWith(root + sep) && parent !== root && !root.startsWith(parent + sep),
  );
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  directory(parent);
  const st = lstatSync(parent);
  requireSafe(uid === undefined || (st.uid === uid && (st.mode & 0o077) === 0));
  // Never reap on age alone. PID reuse or an inaccessible process keeps the snapshot.
  for (const name of readdirSync(parent)) {
    if (!/^folio-snapshot-[A-Za-z0-9]{6}$/.test(name)) continue;
    const old = join(parent, name);
    try {
      directory(old);
      const owner = join(old, "owner.json");
      const meta = regular(owner);
      if (meta.size > 256 || (uid !== undefined && meta.uid !== uid)) continue;
      const { pid, createdAt, folder } = JSON.parse(readFileSync(owner, "utf8"));
      if (
        !Number.isSafeInteger(pid) ||
        pid < 1 ||
        !Number.isSafeInteger(createdAt) ||
        createdAt <= 0 ||
        createdAt > Date.now() ||
        folder !== name
      )
        continue;
      try {
        process.kill(pid, 0);
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") continue;
      }
      if (
        !readdirSync(old).every(
          (f) =>
            /^(?:owner\.json|(?:app|snapshot)\.db(?:-(?:wal|shm|journal))?)$/.test(f) &&
            regular(join(old, f)),
        )
      )
        continue;
      const retired = join(parent, "retired-" + randomUUID());
      renameSync(old, retired);
      rmSync(retired, { recursive: true, force: true });
    } catch {
      /* Invalid, inaccessible or already reclaimed by a concurrent import. */
    }
  }
  const temp = mkdtempSync(join(parent, "folio-snapshot-"));
  durable(
    join(temp, "owner.json"),
    JSON.stringify({
      pid: process.pid,
      createdAt: Date.now(),
      folder: temp.slice(parent.length + 1),
    }),
  );
  return temp;
}
// SQLite deliberately ignores torn or uncommitted WAL tails. Do not silently
// import such a prefix. A recycled WAL may retain frames of an older salt.
function verifyWal(db: Database.Database, wal: string) {
  const bytes = regular(wal).size;
  if (!bytes) return;
  const [{ log }] = db.pragma("wal_checkpoint(NOOP)") as { log: number }[];
  const frame = 24 + Number(db.pragma("page_size", { simple: true }));
  const end = 32 + frame * log;
  requireSafe(log >= 0 && bytes >= end && (bytes - 32) % frame === 0);
  if (bytes === end) return;
  requireSafe(log > 0);
  const fd = openSync(wal, "r");
  try {
    const salt = Buffer.alloc(8),
      next = Buffer.alloc(8);
    requireSafe(
      readSync(fd, salt, 0, 8, 16) === 8 &&
        readSync(fd, next, 0, 8, end + 8) === 8 &&
        !salt.equals(next),
    );
  } finally {
    closeSync(fd);
  }
}

export function readDb(root: string) {
  const file = join(directory(root), "app.db");
  const fingerprint = () => {
    requireSafe(!lstatSync(file + "-journal", { throwIfNoEntry: false }));
    const describe = (path: string) => {
      regular(path);
      const st = lstatSync(path, { bigint: true });
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("/");
    };
    return (
      describe(file) +
      "|" +
      (lstatSync(file + "-wal", { throwIfNoEntry: false }) ? describe(file + "-wal") : "")
    );
  };
  const before = fingerprint();
  const temp = privateSnapshot(root);
  const path = join(temp, "app.db");
  let db: Database.Database | undefined;
  try {
    for (const suffix of ["", "-wal"]) {
      if (suffix && !before.split("|")[1]) continue;
      copyFileSync(
        file + suffix,
        path + suffix,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
    }
    requireSafe(before === fingerprint());
    db = new Database(path, { readonly: true, fileMustExist: true, timeout: 2000 });
    db.pragma("query_only=ON");
    db.pragma("trusted_schema=OFF");
    db.pragma("temp_store=MEMORY");
    if (before.split("|")[1]) verifyWal(db, path + "-wal");
    const client = db;
    return {
      db: client,
      snapshot: join(temp, "snapshot.db"),
      unchanged: () => before === fingerprint(),
      close() {
        client.close();
        rmSync(temp, { recursive: true, force: true });
      },
    };
  } catch (e) {
    db?.close();
    rmSync(temp, { recursive: true, force: true });
    throw e;
  }
}
export function check(db: Database.Database) {
  requireSafe(
    db.pragma("integrity_check", { simple: true }) === "ok" &&
      !(db.pragma("foreign_key_check") as unknown[]).length,
  );
}
export function sizeOfTree(path: string): number {
  const root = directory(path);
  let bytes = 0;
  for (const entry of readdirSync(/* turbopackIgnore: true */ root, {
    withFileTypes: true,
  })) {
    const file = join(root, entry.name);
    bytes += entry.isDirectory() ? sizeOfTree(file) : regular(file).size;
  }
  return bytes;
}

// Estimate before creating a private SQLite image. Manual import holds a
// second temporary backup. Account for both peaks on a shared volume.
export function checkCopySpace(source: string, target: string, manual = false) {
  const temporary = realpathSync(tmpdir());
  const bytes = (name: string) =>
    markerExists(source, name) ? regular(join(source, name)).size : 0;
  const image = bytes("app.db") + bytes("app.db-wal");
  const settings = manual
    ? 0
    : bytes("desktop.json") + bytes("ai-models.json") + bytes("proxy.txt");
  // An APFS clone needs metadata, not another full PDF allocation. Keep the
  // SQLite reserve on both volumes. A streaming fallback rechecks real space.
  const mayClone = process.platform === "darwin" &&
    lstatSync(directory(source)).dev === lstatSync(directory(target)).dev;
  const attachments = mayClone ? 0 : attachmentRoots.reduce(
    (sum, name) =>
      sum + (markerExists(source, name) ? sizeOfTree(join(source, name)) : 0),
    0,
  );
  const required = new Map<number, { path: string; bytes: number }>();
  for (const [path, size] of [
    [temporary, image * (manual ? 2 : 1)],
    [target, image * 2 + attachments + settings],
  ] as const) {
    const dev = lstatSync(directory(path)).dev;
    required.set(dev, { path, bytes: size + (required.get(dev)?.bytes ?? 0) });
  }
  for (const { path, bytes } of required.values()) {
    const { bavail, bsize } = statfsSync(path);
    requireSafe(bavail * bsize >= bytes + 16 * 1024 * 1024);
  }
}

const run = promisify(execFile);
async function cloneAttachment(
  file: string,
  target: string,
  source: ReturnType<typeof regular>,
  signal?: AbortSignal,
) {
  const parent = directory(dirname(target));
  if (source.dev !== lstatSync(parent).dev) return false;
  requireSafe(!lstatSync(target, { throwIfNoEntry: false }));
  try {
    // FICLONE alone silently byte-copies on unsupported filesystems. FORCE
    // makes that observable, so the fallback remains bounded and cancellable.
    copyFileSync(file, target,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE | constants.COPYFILE_FICLONE_FORCE,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST" ||
        lstatSync(target, { throwIfNoEntry: false })) throw error;
    // Darwin libuv 1.52 returns ENOSYS even on APFS. System cp -c uses
    // clonefile(2), -n refuses a raced destination. No shell or private env.
    if (process.platform !== "darwin" || (error as NodeJS.ErrnoException).code !== "ENOSYS")
      return false;
    try {
      await run("/bin/cp", ["-cn", file, target], {
        env: { NODE_ENV: process.env.NODE_ENV },
        signal,
      });
    } catch (failure) {
      signal?.throwIfAborted();
      if (lstatSync(target, { throwIfNoEntry: false })) throw failure;
      return false;
    }
  }
  const copy = regular(target);
  requireSafe(copy.dev === source.dev && copy.ino !== source.ino && copy.size === source.size);
  const fd = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await fd.stat();
    requireSafe(info.nlink === 1 && info.dev === copy.dev && info.ino === copy.ino);
    await fd.chmod(0o600);
    await fd.sync();
  } finally {
    await fd.close();
  }
  return true;
}

export type FileRecord = { key: string; size: number; sha256: string };
export async function inventory(root: string, to?: string, signal?: AbortSignal) {
  const list: FileRecord[] = [];
  async function walk(dir: string) {
    signal?.throwIfAborted();
    const path = directory(child(root, dir));
    if (to) mkdirSync(child(to, dir), { mode: 0o700 });
    for await (const entry of await opendir(path)) {
      signal?.throwIfAborted();
      const key = dir + "/" + entry.name;
      if (entry.isDirectory()) {
        await walk(key);
        continue;
      }
      requireSafe(!entry.name.includes("\\") && !entry.name.includes(":"));
      const file = child(root, key);
      const st = regular(file);
      requireSafe(normalizeRealPath(realpathSync(file)) === normalizeRealPath(file));
      const input = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const digest = createHash("sha256");
      let size = 0;
      try {
        const info = await input.stat();
        requireSafe(info.nlink === 1 && info.ino === st.ino && info.dev === st.dev);
        const target = to && child(to, key);
        const cloned = target && await cloneAttachment(file, target, st, signal);
        if (target && !cloned && process.platform === "darwin") {
          const { bavail, bsize } = statfsSync(dirname(target));
          requireSafe(bavail * bsize >= st.size + 16 * 1024 * 1024);
        }
        const output = target && !cloned ? await open(target, "wx", 0o600) : null;
        try {
          for await (const chunk of input.createReadStream({ autoClose: false })) {
            signal?.throwIfAborted();
            size += chunk.length;
            digest.update(chunk);
            if (output) await output.writeFile(chunk);
          }
          await output?.sync();
        } finally {
          await output?.close();
        }
      } finally {
        await input.close();
      }
      const after = regular(file);
      requireSafe(
        st.dev === after.dev && st.ino === after.ino && size === st.size &&
          after.size === st.size && st.mtimeMs === after.mtimeMs && st.ctimeMs === after.ctimeMs,
      );
      list.push({ key, size, sha256: digest.digest("hex") });
    }
    if (to) sync(child(to, dir));
  }
  for (const dir of attachmentRoots)
    if (
      lstatSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ root, dir), {
        throwIfNoEntry: false,
      })
    )
      await walk(dir);
  return list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
export function assertSame(a: unknown, b: unknown) {
  requireSafe(JSON.stringify(a) === JSON.stringify(b));
}
export function marker(root: string, name: string) {
  const path = join(directory(root), name);
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  requireSafe(regular(path).size <= 64);
  return readFileSync(path, "utf8");
}

export function managed(root: string) {
  return (
    !!process.env.OPENFOLIO_ORIGINAL_ROOT && root === process.env.OPENFOLIO_LIBRARY_ROOT
  );
}

// Older managed roots have their own explicit base marker. Never use the
// unversioned parent pointer to select a library from a later generation.
export function publishedRoot(versions: string) {
  directory(versions);
  const id = marker(join(/* turbopackIgnore: true */ versions, "entry"), "current");
  requireSafe(id && /^[a-f0-9]{32}$/.test(id));
  return directory(join(/* turbopackIgnore: true */ versions, id));
}

export function managedSelection(root: string, name = "active-library") {
  const value = marker(root, name);
  requireSafe(value && (value === "base" ||
    (value.startsWith("restored-") && validRun.test(value.slice(9)))));
  return value;
}

export function pointer(root: string, name = "active-library") {
  const value = marker(root, name);
  if (value === undefined && !managed(root)) return "";
  if (value === "base" && managed(root)) {
    regular(join(root, "app.db"));
    return "";
  }
  requireSafe(value !== undefined);
  requireSafe(value.startsWith("restored-") && validRun.test(value.slice(9)));
  regular(join(directory(join(/* turbopackIgnore: true */ root, value)), "app.db"));
  return value;
}
// Desktop switches are requests until the next process has passed health.
export function requestSwitch(root: string, value: string) {
  requireSafe(managed(root) && !markerExists(root, "next-library"));
  const current = pointer(root);
  requireSafe(
    join(/* turbopackIgnore: true */ root, current) === process.env.FOLIO_DATA_DIR,
  );
  const temp = join(root, ".pointer-" + randomUUID());
  durable(temp, value || "base");
  renameSync(temp, join(root, "next-library"));
}

export function markerExists(root: string, name: string) {
  return !!lstatSync(join(root, name), { throwIfNoEntry: false });
}

// Reject both a legacy desktop parent and any direct target inside its
// older managed trees, including attempts to create a missing file through a symlink.
export function requireWritableLocation(root: string) {
  const cleaned = stripWindowsVerbatimPrefix(root);
  let existing = resolve(/*turbopackIgnore: true*/ cleaned);
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = dirname(existing);
    requireSafe(parent !== existing);
    existing = parent;
  }
  const target = normalizeRealPath(
    resolve(
      normalizeRealPath(realpathSync(/*turbopackIgnore: true*/ existing)),
      relative(existing, resolve(/*turbopackIgnore: true*/ cleaned)),
    ),
  );
  requireSafe(!target.split(sep).some((part) => previousGenerations.includes(part.toLowerCase())));
  const owner = basename(target).startsWith("restored-") ? dirname(target) : target;
  for (const path of new Set([owner, target]))
    requireSafe(managedGenerations.every((name) => !markerExists(path, name)));
}

export function lockLibrary(root: string) {
  directory(root);
  requireWritableLocation(root);
  // An ownerless pre-upgrade marker cannot be safely stolen.
  requireSafe(!lstatSync(join(root, ".library-switch"), { throwIfNoEntry: false }));
  const path = join(root, ".library-switch.sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) regular(path + suffix);
  }
  const lock = new Database(path, { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    throw error;
  }
}

export async function locked<T>(root: string, work: () => T | Promise<T>) {
  const lock = lockLibrary(root);
  try {
    return await work();
  } finally {
    lock.close();
  }
}
