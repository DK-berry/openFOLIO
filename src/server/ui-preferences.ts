import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getDataDir } from "./pipeline/pdf";
import {
  clientPrefsEnvelopeSchema,
  clientPrefsPatchSchema,
  type ClientPrefs,
  type ClientPrefsPatch,
} from "@/shared/client-prefs";

// Kept alongside ui-preferences.v1.json (which is owned by the native Tauri
// locale loader with a strict 256-byte cap) so device-level UI preferences
// survive desktop random-port restarts, library switches, and upgrades without
// interfering with the native locale file.
export const CLIENT_PREFS_FILENAME = "client-preferences.v1.json";
const MAX_PREFS_BYTES = 4096;

const globalPrefs = globalThis as typeof globalThis & {
  folioMemoryClientPrefs?: ClientPrefs;
};

function resolvePrefsLocation(): { memory: true } | { memory: false; file: string } {
  const originalRoot = process.env.OPENFOLIO_ORIGINAL_ROOT?.trim();
  if (originalRoot) {
    return { memory: false, file: join(originalRoot, CLIENT_PREFS_FILENAME) };
  }
  const explicitDataDir = process.env.FOLIO_DATA_DIR?.trim();
  if (explicitDataDir) {
    return { memory: false, file: join(explicitDataDir, CLIENT_PREFS_FILENAME) };
  }
  if (process.env.FOLIO_DB_PATH?.trim() === ":memory:") {
    return { memory: true };
  }
  return { memory: false, file: join(getDataDir(), CLIENT_PREFS_FILENAME) };
}

export function clientPreferencesPath(): string | null {
  const loc = resolvePrefsLocation();
  return loc.memory ? null : loc.file;
}

export function readClientPreferences(): ClientPrefs {
  const loc = resolvePrefsLocation();
  if (loc.memory) {
    return { ...(globalPrefs.folioMemoryClientPrefs ?? {}) };
  }
  try {
    const dir = dirname(loc.file);
    const dirStat = lstatSync(dir, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return {};
    }
    const stat = lstatSync(loc.file, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PREFS_BYTES) {
      return {};
    }
    const raw = JSON.parse(
      readFileSync(/*turbopackIgnore: true*/ loc.file, "utf8"),
    ) as unknown;
    const parsed = clientPrefsEnvelopeSchema.safeParse(raw);
    return parsed.success ? { ...parsed.data.prefs } : {};
  } catch {
    return {};
  }
}

export function patchClientPreferences(patch: ClientPrefsPatch): ClientPrefs {
  const validPatch = clientPrefsPatchSchema.parse(patch);
  const current = readClientPreferences();
  const next: ClientPrefs = { ...current, ...validPatch };
  const loc = resolvePrefsLocation();
  if (loc.memory) {
    globalPrefs.folioMemoryClientPrefs = next;
    return { ...next };
  }

  const dir = dirname(loc.file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dirStat = lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error("Invalid preferences directory");
  }
  const existing = lstatSync(loc.file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error("Invalid preferences target");
  }

  const payload = JSON.stringify({ version: 1, prefs: next }) + "\n";
  if (Buffer.byteLength(payload, "utf8") > MAX_PREFS_BYTES) {
    throw new Error("Preferences payload exceeds limit");
  }

  const temp = join(dir, `.client-prefs-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, payload, { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, loc.file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return next;
}

export function resetMemoryClientPreferencesForTests() {
  delete globalPrefs.folioMemoryClientPrefs;
}
