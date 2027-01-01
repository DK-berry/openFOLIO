import { constants } from "node:fs";
import { opendir, readdir, lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { storageLedgerV1, type StorageLedgerV1 } from "@/shared/storage-ledger-v1";
import { currentGeneration, managedGenerations } from "./schema-registry";
import {
  attachmentRoots,
  child,
  directory,
  managedSelection,
  markerExists,
  pointer,
  publishedRoot,
  regular,
  requireSafe,
  validRun,
} from "./storage";

type Generation = StorageLedgerV1["generations"][number];
type Library = Generation["libraries"][number];
type Bytes = Pick<Library, "databaseBytes" | "attachmentBytes" | "logicalBytes">;

function totals(items: Bytes[]) {
  const result = { databaseBytes: 0, attachmentBytes: 0, logicalBytes: 0 };
  for (const item of items) {
    result.databaseBytes += item.databaseBytes;
    result.attachmentBytes += item.attachmentBytes;
    result.logicalBytes += item.logicalBytes;
  }
  return result;
}

async function treeBytes(root: string, signal?: AbortSignal) {
  let bytes = 0;
  for await (const entry of await opendir(directory(root))) {
    signal?.throwIfAborted();
    const path = child(root, entry.name);
    if (entry.isDirectory()) bytes += await treeBytes(path, signal);
    else {
      const stat = await lstat(path);
      requireSafe(stat.isFile() && stat.nlink === 1);
      bytes += stat.size;
    }
  }
  return bytes;
}

async function measure(
  path: string,
  kind: Library["kind"],
  protectReason: Library["protectReason"],
  signal?: AbortSignal,
): Promise<Library> {
  directory(path);
  let databaseBytes = 0,
    attachmentBytes = 0;
  for (const file of ["app.db", "app.db-wal", "app.db-shm", "app.db-journal"])
    if (markerExists(path, file))
      databaseBytes += regular(join(/* turbopackIgnore: true */ path, file)).size;
  if (markerExists(path, "rollback"))
    databaseBytes += await treeBytes(
      join(/* turbopackIgnore: true */ path, "rollback"),
      signal,
    );
  for (const name of attachmentRoots)
    if (markerExists(path, name))
      attachmentBytes += await treeBytes(
        join(/* turbopackIgnore: true */ path, name),
        signal,
      );
  return {
    kind,
    protectReason,
    databaseBytes,
    attachmentBytes,
    logicalBytes: databaseBytes + attachmentBytes,
  };
}

// stageLibrary writes the previous selector first. Only read that bounded
// field, never a manifest's potentially huge, private attachment inventory.
async function predecessor(run: string) {
  const path = child(run, "manifest.json");
  const stat = regular(path);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat();
    requireSafe(
      current.dev === stat.dev && current.ino === stat.ino && current.nlink === 1,
    );
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128));
    const previous = /^\{"previous":"([^"]*)",/.exec(
      buffer.toString("utf8", 0, bytesRead),
    )?.[1];
    requireSafe(
      previous === "" ||
        (previous?.startsWith("restored-") && validRun.test(previous.slice(9))),
    );
    return previous || "base";
  } finally {
    await file.close();
  }
}

// This walk intentionally never calls listCopies(), opens SQLite, acquires a
// writable lease, follows symbolic links or returns any selector, path or ID.
async function inspectGeneration(
  root: string,
  generation: string,
  versions: string | undefined,
  signal?: AbortSignal,
): Promise<Generation> {
  const current = generation === currentGeneration;
  const active = () => (versions ? managedSelection(root) : pointer(root) || "base");
  const selected = active();
  const data = selected === "base" ? root : directory(child(root, selected));
  regular(join(/* turbopackIgnore: true */ data, "app.db"));
  if (current) requireSafe(data === process.env.FOLIO_DATA_DIR);
  const pending = markerExists(root, "next-library")
    ? managedSelection(root, "next-library")
    : undefined;
  const libraries: Library[] = [];
  const names = (await readdir(root))
    .filter((name) => name.startsWith("restored-") && validRun.test(name.slice(9)))
    .sort();
  const chain = new Set<string>();
  const candidates = [];
  for (const name of names) {
    const path = directory(child(root, name));
    if (markerExists(path, ".previous-library"))
      chain.add(managedSelection(path, ".previous-library"));
  }
  if (markerExists(root, ".imports")) {
    const imports = directory(child(root, ".imports"));
    for (const id of (await readdir(imports)).sort()) {
      requireSafe(validRun.test(id));
      const run = directory(child(imports, id));
      if (markerExists(run, "manifest.json")) chain.add(await predecessor(run));
      if (markerExists(run, "candidate")) candidates.push(child(run, "candidate"));
    }
  }
  if (markerExists(root, "app.db")) names.unshift("base");
  for (const name of names) {
    const path = name === "base" ? root : child(root, name);
    const protection =
      name === selected
        ? current
          ? "active"
          : "fallback"
        : name === pending
          ? "pending"
          : chain.has(name)
            ? "rollback_chain"
            : "retained";
    libraries.push(
      await measure(path, name === "base" ? "base" : "restored", protection, signal),
    );
  }
  for (const candidate of candidates)
    libraries.push(await measure(candidate, "candidate", "pending", signal));
  if (versions) {
    for (const id of (await readdir(versions)).sort()) {
      if (!/^[a-f0-9]{32}$/.test(id)) continue;
      const path = child(versions, id);
      if (path !== root)
        libraries.push(await measure(path, "unpublished", "retained", signal));
    }
    requireSafe(publishedRoot(versions) === root);
  }
  requireSafe(active() === selected);
  return { generation, libraries, ...totals(libraries) };
}

export async function storageLedger(signal?: AbortSignal): Promise<StorageLedgerV1> {
  const original = process.env.OPENFOLIO_ORIGINAL_ROOT;
  const generations: Generation[] = [];
  if (original) {
    directory(original);
    for (const version of managedGenerations) {
      signal?.throwIfAborted();
      if (version !== currentGeneration && !markerExists(original, version)) continue;
      const versions = join(/* turbopackIgnore: true */ original, version);
      const root = publishedRoot(versions);
      if (version === currentGeneration)
        requireSafe(root === process.env.OPENFOLIO_LIBRARY_ROOT);
      generations.push(await inspectGeneration(root, version, versions, signal));
    }
    if (markerExists(original, "app.db") || markerExists(original, "active-library"))
      generations.push(await inspectGeneration(original, "v0.9", undefined, signal));
  }
  return storageLedgerV1.parse({
    version: 1,
    managed: !!original,
    generations,
    ...totals(generations),
  });
}
