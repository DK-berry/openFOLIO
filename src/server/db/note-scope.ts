import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { z } from "zod";
import type { Repository } from "./index";

// A backup copies SQLite rows too. Select a random namespace by physical
// database identity so a restored copy cannot claim the original drafts.
// Neither the filename nor the fingerprint leaves the engine.
function scopeKey(repo: Repository) {
  const prefix = "reader:note-library:";
  if (repo.client.memory) return prefix + "memory";
  const file = statSync(repo.client.name, { bigint: true });
  const identity = [file.dev, file.ino, file.birthtimeNs].join("/");
  return prefix + createHash("sha256").update(identity).digest("hex");
}

function read(repo: Repository, key: string) {
  const value = repo.client
    .prepare("SELECT value_json FROM v3_cache WHERE key=?")
    .pluck()
    .get(key);
  return typeof value === "string" ? z.uuid().parse(JSON.parse(value)) : undefined;
}

export function noteScope(repo: Repository) {
  const key = scopeKey(repo);
  const current = read(repo, key);
  if (current) return current;
  // The first reader can race another connection. Keep the winning UUID
  // across restarts without introducing a new schema or expiring drafts.
  repo.client
    .prepare(
      "INSERT OR IGNORE INTO v3_cache(key,value_json,expires_at) VALUES(?,?,'9999-12-31T23:59:59.999Z')",
    )
    .run(key, JSON.stringify(randomUUID()));
  return z.uuid().parse(read(repo, key));
}

export function ownsNoteScope(repo: Repository, expected: string) {
  return read(repo, scopeKey(repo)) === expected;
}
