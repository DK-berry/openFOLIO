import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/desktop/storage-ledger/route";
import { librarySession } from "@/server/library-session";
import { storageLedgerV1 } from "@/shared/storage-ledger-v1";

let original: string, current: string, prior: string;
const privateName = "PRIVATE_ATTACHMENT_SECRET";
const restored = "restored-" + randomUUID();
function library(path: string) {
  mkdirSync(join(path, "pdfs", privateName), { recursive: true });
  writeFileSync(join(path, "pdfs", privateName, "paper.pdf"), "attachment");
  writeFileSync(join(path, "app.db"), "readonly");
}
function generation(version: string) {
  const entry = join(original, version, "entry");
  const id = "a".repeat(32);
  mkdirSync(entry, { recursive: true });
  writeFileSync(join(entry, "current"), id);
  const base = join(original, version, id);
  library(base);
  writeFileSync(join(base, "active-library"), "base");
  return base;
}
beforeEach(() => {
  original = realpathSync(mkdtempSync(join(tmpdir(), "folio-storage-")));
  library(original);
  generation("v0.10");
  generation("v0.11");
  generation("v0.12");
  generation("v0.13");
  generation("v0.14");
  generation("v0.15");
  generation("v0.16");
  generation("v0.17");
  prior = generation("v0.18");
  current = generation("v0.19");
  vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", original);
  vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", current);
  vi.stubEnv("FOLIO_DATA_DIR", current);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(original, { recursive: true, force: true });
});
const request = (session = librarySession) =>
  GET(
    new Request("http://localhost/api/desktop/storage-ledger", {
      headers: { "X-Library-Session": session },
    }),
  );

it("counts logical attachment bytes across all generations without opening SQLite or creating locks", async () => {
  library(join(prior, restored));
  writeFileSync(join(prior, "active-library"), restored);
  writeFileSync(join(prior, restored, ".previous-library"), "base");
  writeFileSync(join(prior, restored, "app.db-wal"), "wal");
  const before = readdirSync(original, { recursive: true }).sort();
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const raw = await response.text();
  for (const value of [original, privateName, restored, librarySession])
    expect(raw).not.toContain(value);
  const result = storageLedgerV1.parse(JSON.parse(raw));
  expect(result.generations.map((row) => row.generation)).toEqual([
    "v0.19",
    "v0.18",
    "v0.17",
    "v0.16",
    "v0.15",
    "v0.14",
    "v0.13",
    "v0.12",
    "v0.11",
    "v0.10",
    "v0.9",
  ]);
  expect(result.generations[0].libraries).toMatchObject([
    { kind: "base", protectReason: "active" },
  ]);
  expect(result.generations[1]).toMatchObject({
    databaseBytes: 19,
    attachmentBytes: 20,
    logicalBytes: 39,
    libraries: [
      { kind: "base", protectReason: "rollback_chain" },
      { kind: "restored", protectReason: "fallback" },
    ],
  });
  expect(result.logicalBytes).toBe(219);
  expect(readdirSync(original, { recursive: true }).sort()).toEqual(before);
});

it("refuses stale sessions and unsafe trees without exposing filesystem details", async () => {
  symlinkSync(original, join(prior, "clips"), "junction");
  expect((await request("stale")).status).toBe(403);
  const response = await request();
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain(original);
});

it("distinguishes rollback predecessors from pending, retained and unpublished copies", async () => {
  const next = "restored-" + randomUUID();
  const orphan = "restored-" + randomUUID();
  for (const name of [restored, next, orphan]) library(join(current, name));
  const unpublished = join(original, "v0.19", "b".repeat(32));
  library(unpublished);
  const run = join(current, ".imports", randomUUID());
  library(join(run, "candidate"));
  writeFileSync(
    join(run, "manifest.json"),
    JSON.stringify({ previous: restored, files: [] }),
  );
  writeFileSync(join(current, "next-library"), next);
  const ledger = storageLedgerV1.parse(await (await request()).json());
  const libraries = ledger.generations[0].libraries;
  expect(libraries.map((item) => item.protectReason).sort()).toEqual([
    "active",
    "pending",
    "pending",
    "retained",
    "retained",
    "rollback_chain",
  ]);
  expect(ledger.generations[0].logicalBytes).toBe(108);
});
