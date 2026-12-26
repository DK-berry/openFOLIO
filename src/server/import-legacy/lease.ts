import Database from "better-sqlite3";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const leaseName = ".library-use.sqlite";

function localFile(path: string) {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    const sidecar = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (sidecar && (!sidecar.isFile() || sidecar.nlink !== 1))
      throw Error("Unsafe library lock");
  }
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.nlink !== 1)) throw Error("Unsafe library lock");
  return !!st;
}

// A second desktop may still be using the previous library after rollback.
// Keep the lock off app.db so it never holds back WAL checkpoints.
export function holdRestoredLibrary(filename: string) {
  const root = process.env.OPENFOLIO_LIBRARY_ROOT;
  if (!root || filename === ":memory:") return;
  const directory = dirname(resolve(filename));
  if (
    !/^restored-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(
      relative(root, directory),
    )
  )
    return;
  const path = join(root, ".library-switch.sqlite");
  localFile(path);
  const gate = new Database(path, { timeout: 1000 });
  try {
    gate.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
    if (realpathSync(directory) !== directory || !localFile(filename))
      throw Error("Missing restored library");
    const lock = join(directory, leaseName);
    localFile(lock);
    const lease = new Database(lock, { timeout: 0 });
    try {
      lease.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
      return lease;
    } catch (error) {
      lease.close();
      throw error;
    }
  } finally {
    gate.close();
  }
}

// The caller holds the exclusive switch lock throughout scanning and removal.
// This prevents new lease holders from appearing between the check and rename.
export function restoredLibraryInUse(directory: string) {
  const file = join(directory, leaseName);
  if (!localFile(file)) return false;
  const lease = new Database(file, { fileMustExist: true, timeout: 0 });
  try {
    lease.exec("BEGIN EXCLUSIVE");
    return false;
  } catch {
    return true;
  } finally {
    lease.close();
  }
}
