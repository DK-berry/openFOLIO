import { radarEvidence } from "../papers/radar-evidence";
import { inspectPdf, withPdfBudget } from "../pipeline/pdf-worker";
import { scheduleDue, stopping, track } from "../lifecycle";
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { open } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { count, isNotNull, isNull, ne, or } from "drizzle-orm";
import { papers, radarItems } from "@/server/db/schema";
import type { Repository } from "@/server/db";
import { computeUniqueKey, normalizeDoi } from "@/server/connectors/dedupe";
import {
  getDataDir,
  importPaperPdf,
  isValidPdfBuffer,
  MAX_PDF_BYTES,
  sha256Hex,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import type { Paper, PaperInput } from "@/shared";

export interface ImportedDownloadRecord {
  paperId: string;
  title: string;
  doi: string | null;
  fileName: string;
  pageCount: number;
  matchKind: "doi" | "title";
  importedAt: string;
}

export interface DownloadsBridgeStatus {
  enabled: boolean;
  libraryUrl: string;
  watchDir: string;
  available: boolean;
  watching: boolean;
  lastScanAt: string | null;
  pendingPaperCount: number;
  recentImports: ImportedDownloadRecord[];
}

export interface DownloadsScanResult {
  ok: true;
  scannedFiles: number;
  imported: ImportedDownloadRecord[];
  skippedCount: number;
  status: DownloadsBridgeStatus;
}

interface DownloadsBridgeRuntime {
  lastError: string | null;
  lastAttemptAt: string | null;
  lastTrigger: "auto" | "manual" | null;
  reconnectAttempts: number;
  reconnect?: NodeJS.Timeout;
  sweep?: () => void;
  nextScheduledAt?: string;
  watcher: FSWatcher | null;
  watchDir: string | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  scanning: Promise<DownloadsScanResult> | null;
  lastScanAt: string | null;
  recentImports: ImportedDownloadRecord[];
  seenNoMatch: Map<string, string>;
  hints: Map<string, DownloadHint>;
  watchStartedAt: number | null;
}

const globalState = globalThis as typeof globalThis & {
  folioDownloadsBridge?: DownloadsBridgeRuntime;
};

function runtimeState(): DownloadsBridgeRuntime {
  return (globalState.folioDownloadsBridge ??= {
    lastError: null,
    lastAttemptAt: null,
    lastTrigger: null,
    reconnectAttempts: 0,
    watcher: null,
    watchDir: null,
    debounceTimer: null,
    scanning: null,
    lastScanAt: null,
    recentImports: [],
    seenNoMatch: new Map(),
    hints: new Map(),
    watchStartedAt: null,
  });
}

interface DownloadHint {
  id: string;
  pii?: string;
  doi?: string;
  title: string;
  sourceUrl: string;
  registeredAt: number;
  expiresAt: number;
  completed?: ImportedDownloadRecord;
}

// File timestamps may be rounded below the wall-clock time of the write.
const FILE_TIMESTAMP_GRACE_MS = 25;

export function isDownloadPdfFilename(filename: string) {
  return /^(?!\.)[^/\\:\x00-\x1f]+\.pdf$/i.test(filename);
}

export function registerDownloadHint(
  input: Pick<DownloadHint, "doi" | "title" | "sourceUrl">,
) {
  const state = runtimeState();
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;
  const key = input.doi ?? input.sourceUrl;
  const previous = state.hints.get(key);
  const registeredAt =
    previous && previous.expiresAt > now ? previous.registeredAt : now;
  const id = previous && previous.expiresAt > now ? previous.id : randomUUID();
  const pii = URL.parse(input.sourceUrl)
    ?.pathname.match(/\/pii\/(S[A-Z0-9]+)(?=\/|$)/i)?.[1]
    ?.toUpperCase();
  state.hints.delete(key);
  state.hints.set(key, { ...input, id, pii, registeredAt, expiresAt });
  for (const [key, hint] of state.hints) {
    if (hint.expiresAt <= now || state.hints.size > 40) state.hints.delete(key);
  }
  state.seenNoMatch.clear();
  return { hintId: id, expiresAt: new Date(expiresAt).toISOString() };
}

interface DownloadsSettings {
  enabled: boolean;
  libraryUrl: string;
}

function settingsPath() {
  return join(getDataDir(), "downloads-bridge.json");
}

export function readDownloadsSettings(): DownloadsSettings {
  const defaults = { enabled: !globalThis.openfolio, libraryUrl: "" };
  try {
    const saved = JSON.parse(
      readFileSync(/* turbopackIgnore: true */ settingsPath(), "utf8"),
    );
    const url =
      typeof saved?.libraryUrl === "string"
        ? URL.parse(saved.libraryUrl)
        : null;
    return {
      enabled:
        typeof saved?.enabled === "boolean" ? saved.enabled : defaults.enabled,
      libraryUrl:
        url?.protocol === "https:" && !url.username && !url.password
          ? url.href
          : "",
    };
  } catch {
    return defaults;
  }
}

export function saveDownloadsSettings(update: Partial<DownloadsSettings>) {
  const path = settingsPath();
  const temp = `${path}.${randomUUID()}.tmp`;
  mkdirSync(getDataDir(), { recursive: true });
  try {
    writeFileSync(
      temp,
      JSON.stringify({ ...readDownloadsSettings(), ...update }),
      {
        flag: "wx",
        flush: true,
      },
    );
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function initializeDownloadsWatcher(repo: Repository) {
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return;
  if (!readDownloadsSettings().enabled) return;
  await startDownloadsWatcher(repo, { trigger: "auto" });
}

export function resolveDownloadsDir(overrideDir?: string): string {
  const custom = overrideDir?.trim() || process.env.FOLIO_DOWNLOADS_DIR?.trim();
  if (custom) return resolve(/*turbopackIgnore: true*/ custom);
  return join(homedir(), "Downloads");
}

export function formatDisplayDir(dir: string, homeDir = homedir()): string {
  const normalizedHome = homeDir.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!normalizedHome) return dir;
  const normalizedDir = dir.replaceAll("\\", "/").replace(/\/+$/, "");
  const isWinHome = /^[A-Za-z]:(?:\/|$)/.test(normalizedHome);
  const candidate = isWinHome ? normalizedDir.toLowerCase() : normalizedDir;
  const prefix = isWinHome ? normalizedHome.toLowerCase() : normalizedHome;
  if (candidate === prefix) return "~";
  if (
    candidate.startsWith(prefix) &&
    normalizedDir[normalizedHome.length] === "/"
  ) {
    return "~/" + normalizedDir.slice(normalizedHome.length + 1);
  }
  return dir;
}

function normalizeTitle(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function titleMatchesFirstPage(firstPageText: string, title: string): boolean {
  const expectedTitle = normalizeTitle(title);
  if (expectedTitle.length < 12) return false;
  const heading =
    firstPageText
      .slice(0, 2000)
      .split(/^\s*a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b/im)[0] ?? "";
  const lines = heading.split("\n").map(normalizeTitle).filter(Boolean);
  return lines.some((_, index) => {
    let candidate = "";
    for (const line of lines.slice(index)) {
      candidate = candidate ? `${candidate} ${line}` : line;
      if (candidate === expectedTitle) return true;
      if (!expectedTitle.startsWith(candidate)) break;
    }
    return false;
  });
}

async function inspectPdfIdentity(bytes: Buffer): Promise<{
  documentDois: string[];
  firstPageText: string;
} | null> {
  try {
    const { identifiers, firstPageText } = await withPdfBudget(
      () => inspectPdf(bytes, "identity"), { bytes: bytes.byteLength },
    );
    return {
      firstPageText,
      documentDois: identifiers.flatMap((value) => normalizeDoi(value) ?? []),
    };
  } catch {
    return null;
  }
}

function listPendingPapers(repo: Repository): Paper[] {
  return repo.db
    .select()
    .from(papers)
    .where(or(isNull(papers.pdfPath), ne(papers.pdfStatus, "ready")))
    .all();
}

function needsPdf(paper: Paper) {
  return !paper.pdfPath || paper.pdfStatus !== "ready";
}

function findUniqueMatch(
  identity: { documentDois: string[]; firstPageText: string },
  candidates: Pick<Paper, "id" | "doi" | "title">[],
): { paperId: string; matchKind: "doi" | "title" } | null {
  if (identity.documentDois.length > 0) {
    const doiSet = new Set(identity.documentDois);
    if (doiSet.size === 1) {
      const [docDoi] = doiSet;
      const doiMatches = candidates.filter(
        (paper) => normalizeDoi(paper.doi) === docDoi,
      );
      if (doiMatches.length === 1) {
        return { paperId: doiMatches[0]!.id, matchKind: "doi" };
      }
      if (doiMatches.length > 1) return null;
    } else return null;
  }
  const titleMatches = candidates.filter((paper) =>
    titleMatchesFirstPage(identity.firstPageText, paper.title),
  );
  if (titleMatches.length === 1) {
    const paper = titleMatches[0]!;
    if (paper.doi && identity.documentDois.length) return null;
    return { paperId: paper.id, matchKind: "title" };
  }
  return null;
}

function findUnsavedMatch(
  repo: Repository,
  identity: NonNullable<Awaited<ReturnType<typeof inspectPdfIdentity>>>,
  hints: DownloadHint[],
  radarByDoi: Map<string, string[]>,
  filename: string,
) {
  const documentDois = [...new Set(identity.documentDois)];
  if (documentDois.length > 1) return;
  const [documentDoi] = documentDois;
  if (hints.length > 1) return;
  const [hint] = hints;
  const doi = documentDoi ?? hint?.doi;
  const radarIds = doi ? (radarByDoi.get(doi) ?? []) : [];
  if (radarIds.length > 1 || (!radarIds.length && !hint)) return;
  const radar = radarIds[0] ? repo.getRadar(radarIds[0]) : undefined;
  if (
    !documentDoi &&
    radar &&
    !titleMatchesFirstPage(identity.firstPageText, radar.title)
  )
    return;
  const title = radar?.title ?? hint?.title;
  if (!title) return;
  const candidate: PaperInput & { radarItemId?: string } = {
    uniqueKey: radar?.uniqueKey ?? computeUniqueKey({ doi, title }),
    radarItemId: radar?.id,
    directionIds: radar?.matchedDirectionIds,
    title,
    authors: radar?.authors ?? [],
    abstract: radar?.abstract ?? null,
    publishedAt: radar?.publishedAt ?? null,
    doi: doi ?? null,
    arxivId: radar?.arxivId ?? null,
    externalUrl: radar?.externalUrl ?? hint!.sourceUrl,
    oaPdfUrl: radar?.oaPdfUrl ?? null,
    citationCount: radar?.citationCount ?? null,
    metadata: { source: "connector-download", originalFileName: filename,
      ...(radar && { publicationEvidence: radarEvidence(repo.db, radar.id) }) },
  };
  return {
    candidate,
    hint,
    matchKind: documentDoi ? ("doi" as const) : ("title" as const),
  };
}

function verifyDownloadHint(
  hint: DownloadHint,
  identity: NonNullable<Awaited<ReturnType<typeof inspectPdfIdentity>>>,
  filename: string,
) {
  const filenamePii = filename
    .match(/^1-s2\.0-(S[A-Z0-9]+)-main(?: \(\d+\))?\.pdf$/i)?.[1]
    ?.toUpperCase();
  if (filenamePii && hint.pii && filenamePii !== hint.pii) return false;
  const documentDois = [...new Set(identity.documentDois)];
  if (documentDois.length > 1) return false;
  return documentDois[0] && hint.doi
    ? documentDois[0] === hint.doi
    : titleMatchesFirstPage(identity.firstPageText, hint.title);
}

export function downloadsHealth() {
  const {
    watcher,
    lastAttemptAt,
    lastTrigger,
    lastScanAt,
    lastError,
    reconnectAttempts,
    nextScheduledAt,
  } = runtimeState();
  return {
    enabled: readDownloadsSettings().enabled,
    watching: !!watcher,
    lastAttemptAt,
    lastTrigger,
    lastScanAt,
    lastError,
    reconnectAttempts,
    nextScheduledAt,
  };
}

export function getDownloadsBridgeStatus(
  repo?: Repository,
  overrideDir?: string,
): DownloadsBridgeStatus {
  const state = runtimeState();
  const dir = state.watchDir ?? resolveDownloadsDir(overrideDir);
  let pendingPaperCount = 0;
  if (repo?.isOpen()) {
    try {
      pendingPaperCount = repo.db
        .select({ total: count() })
        .from(papers)
        .where(or(isNull(papers.pdfPath), ne(papers.pdfStatus, "ready")))
        .get()!.total;
    } catch {
      pendingPaperCount = 0;
    }
  }
  return {
    ...readDownloadsSettings(),
    watchDir: formatDisplayDir(dir),
    available: existsSync(/*turbopackIgnore: true*/ dir),
    watching: Boolean(state.watcher),
    lastScanAt: state.lastScanAt,
    pendingPaperCount,
    recentImports: [...state.recentImports],
  };
}

export async function scanAndImportDownloadedPdfs(
  repo: Repository,
  options?: {
    dir?: string;
    trigger?: "auto" | "manual";
    maxAgeMs?: number;
    maxFiles?: number;
    forceRescan?: boolean;
    completedDownload?: { filename: string; hintId: string };
  },
): Promise<DownloadsScanResult> {
  const state = runtimeState();
  if (options?.completedDownload) {
    // Wait for any watcher scan so both callers can share the same result.
    while (state.scanning) await state.scanning.catch(() => undefined);
  } else if (
    options?.forceRescan ||
    options?.dir ||
    options?.maxAgeMs !== undefined ||
    options?.maxFiles !== undefined
  ) {
    while (state.scanning) await state.scanning.catch(() => undefined);
  } else if (state.scanning) return state.scanning;

  const run = async (): Promise<DownloadsScanResult> => {
    if (stopping()) throw new Error("下载目录扫描已停止");
    const dir = resolveDownloadsDir(options?.dir);
    state.lastAttemptAt = new Date().toISOString();
    state.lastTrigger = options?.trigger ?? "manual";
    const maxAgeMs = options?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
    const maxFiles = options?.maxFiles ?? 30;
    const now = Date.now();
    if (options?.forceRescan) state.seenNoMatch.clear();

    const imported: ImportedDownloadRecord[] = [];
    let scannedFiles = 0;
    let skippedCount = 0;
    const completed = options?.completedDownload;
    const scopedHint =
      completed &&
      [...state.hints.values()].find(
        (hint) => hint.id === completed.hintId && hint.expiresAt > now,
      );

    if (
      completed &&
      (!scopedHint ||
        !isDownloadPdfFilename(completed.filename) ||
        scopedHint.completed?.fileName === completed.filename)
    ) {
      return {
        ok: true,
        scannedFiles: 0,
        imported:
          scopedHint?.completed?.fileName === completed.filename
            ? [scopedHint.completed]
            : [],
        skippedCount: 0,
        status: getDownloadsBridgeStatus(repo, dir),
      };
    }

    if (!existsSync(/*turbopackIgnore: true*/ dir)) {
      state.lastError = "下载目录不可用";
      return {
        ok: true,
        scannedFiles: 0,
        imported: [],
        skippedCount: 0,
        status: getDownloadsBridgeStatus(repo, dir),
      };
    }

    const pending = listPendingPapers(repo);
    const radarByDoi = new Map<string, string[]>();
    for (const row of repo.db
      .select({ id: radarItems.id, doi: radarItems.doi })
      .from(radarItems)
      .where(isNotNull(radarItems.doi))
      .orderBy(radarItems.id)
      .all()) {
      const doi = normalizeDoi(row.doi);
      if (doi) radarByDoi.set(doi, [...(radarByDoi.get(doi) ?? []), row.id]);
    }
    for (const [key, hint] of state.hints) {
      if (hint.expiresAt <= now) state.hints.delete(key);
    }
    if (!pending.length && !radarByDoi.size && !state.hints.size) {
      state.lastScanAt = new Date().toISOString();
      return {
        ok: true,
        scannedFiles: 0,
        imported: [],
        skippedCount: 0,
        status: getDownloadsBridgeStatus(repo, dir),
      };
    }

    const candidates: Array<{
      fullPath: string;
      fileName: string;
      mtimeMs: number;
      size: number;
      ino: number;
    }> = [];

    const entries = completed
      ? [completed.filename]
      : readdirSync(/*turbopackIgnore: true*/ dir);
    for (const entry of entries) {
      if (!isDownloadPdfFilename(entry)) continue;
      const fullPath = join(/*turbopackIgnore: true*/ dir, entry);
      try {
        const stats = lstatSync(/*turbopackIgnore: true*/ fullPath);
        if (!stats.isFile() || stats.isSymbolicLink()) continue;
        if (stats.size < 8 || stats.size > MAX_PDF_BYTES) {
          skippedCount++;
          continue;
        }
        if (now - stats.mtimeMs > maxAgeMs) continue;
        candidates.push({
          fullPath,
          fileName: basename(fullPath),
          mtimeMs: stats.mtimeMs,
          size: stats.size,
          ino: stats.ino,
        });
      } catch {
        skippedCount++;
      }
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const papersForMatching = repo.db
      .select({
        id: papers.id,
        doi: papers.doi,
        title: papers.title,
      })
      .from(papers)
      .orderBy(papers.id)
      .all();
    const pendingSignature = sha256Hex(
      Buffer.from(
        JSON.stringify([
          papersForMatching,
          pending.map((p) => p.id),
          [...radarByDoi],
        ]),
      ),
    );

    for (const candidate of candidates) {
      if (stopping() || scannedFiles >= maxFiles) break;
      const fingerprint = `${candidate.ino}:${candidate.mtimeMs}:${candidate.size}:${pendingSignature}`;
      if (
        !completed &&
        !options?.forceRescan &&
        state.seenNoMatch.get(candidate.fullPath) === fingerprint
      ) {
        skippedCount++;
        continue;
      }

      scannedFiles++;
      let buffer: Buffer;
      try {
        const file = await open(
          /* turbopackIgnore: true */ candidate.fullPath,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const before = await file.stat();
          if (
            !before.isFile() ||
            before.ino !== candidate.ino ||
            before.size !== candidate.size ||
            before.mtimeMs !== candidate.mtimeMs
          )
            continue;
          buffer = Buffer.alloc(candidate.size);
          const { bytesRead } = await file.read(buffer);
          const after = await file.stat();
          if (
            bytesRead !== buffer.length ||
            after.size !== before.size ||
            after.mtimeMs !== before.mtimeMs
          )
            continue;
        } finally {
          await file.close();
        }
      } catch {
        skippedCount++;
        continue;
      }
      if (!isValidPdfBuffer(buffer)) {
        state.seenNoMatch.set(candidate.fullPath, fingerprint);
        skippedCount++;
        continue;
      }

      const identity = await inspectPdfIdentity(buffer);
      if (!identity) {
        state.seenNoMatch.set(candidate.fullPath, fingerprint);
        skippedCount++;
        continue;
      }

      const matched = findUniqueMatch(identity, papersForMatching);
      const paper = matched && repo.getPaper(matched.paperId);
      const hints = (
        scopedHint ? [scopedHint] : [...state.hints.values()]
      ).filter(
        (hint) =>
          hint.expiresAt > Date.now() &&
          candidate.mtimeMs + FILE_TIMESTAMP_GRACE_MS >= hint.registeredAt &&
          verifyDownloadHint(hint, identity, candidate.fileName),
      );
      if (
        completed &&
        (hints.length !== 1 ||
          (paper &&
            ((paper.doi &&
              scopedHint?.doi &&
              normalizeDoi(paper.doi) !== scopedHint.doi) ||
              (matched?.matchKind === "title" &&
                normalizeTitle(paper.title) !==
                  normalizeTitle(scopedHint!.title)))))
      ) {
        skippedCount++;
        continue;
      }
      const freshDownload =
        candidate.mtimeMs + FILE_TIMESTAMP_GRACE_MS >=
        (state.watchStartedAt ?? 0);
      const unsaved =
        !matched && (freshDownload || hints.length)
          ? findUnsavedMatch(
              repo,
              identity,
              hints,
              freshDownload ? radarByDoi : new Map(),
              candidate.fileName,
            )
          : undefined;
      if ((!paper || !needsPdf(paper)) && !unsaved) {
        state.seenNoMatch.set(candidate.fullPath, fingerprint);
        skippedCount++;
        continue;
      }

      try {
        if (unsaved) {
          const { candidate: input } = unsaved;
          // An in-flight connector import or an ambiguous match must never replace an attachment.
          const conflicts = repo.db
            .select({
              uniqueKey: papers.uniqueKey,
              doi: papers.doi,
              title: papers.title,
              radarId: papers.radarItemId,
            })
            .from(papers)
            .all()
            .some(
              (existing) =>
                existing.uniqueKey === input.uniqueKey ||
                (input.radarItemId && existing.radarId === input.radarItemId) ||
                (input.doi && normalizeDoi(existing.doi) === input.doi) ||
                (!identity.documentDois.length &&
                  normalizeTitle(existing.title) ===
                    normalizeTitle(input.title)),
            );
          if (conflicts) continue;
        }
        const stored = unsaved
          ? await importPaperPdf(
              repo,
              unsaved.candidate,
              new Blob([new Uint8Array(buffer)]).stream(),
              { radarId: unsaved.candidate.radarItemId, verifyExisting: true },
            )
          : await storeAndParsePaperPdf(
              repo,
              paper!.id,
              buffer,
              identity.firstPageText.trim()
                ? { verifyDownload: "browser" }
                : { preservePdf: true },
            );
        const record: ImportedDownloadRecord = {
          paperId: stored.paper.id,
          title: stored.paper.title,
          doi: stored.paper.doi,
          fileName: candidate.fileName,
          pageCount: stored.parsed.pageCount,
          matchKind:
            stored.identity ?? unsaved?.matchKind ?? matched!.matchKind,
          importedAt: new Date().toISOString(),
        };
        imported.push(record);
        if (
          hints.length === 1 &&
          (!stored.paper.doi ||
            !hints[0]!.doi ||
            normalizeDoi(stored.paper.doi) === hints[0]!.doi)
        ) {
          hints[0]!.completed = record;
        }
        state.recentImports = [record, ...state.recentImports].slice(0, 10);
        papersForMatching.push(...(unsaved ? [stored.paper] : []));
        state.seenNoMatch.delete(candidate.fullPath);
      } catch {
        skippedCount++;
      }
    }

    if (state.seenNoMatch.size > 200) {
      state.seenNoMatch.clear();
    }
    state.lastScanAt = new Date().toISOString();
    return {
      ok: true,
      scannedFiles,
      imported,
      skippedCount,
      status: getDownloadsBridgeStatus(repo, dir),
    };
  };

  state.scanning = track(run());
  try {
    const result = await state.scanning;
    if (state.watcher && result.status.available) state.lastError = null;
    return result;
  } catch (error) {
    state.lastError = "下载目录扫描失败";
    throw error;
  } finally {
    state.scanning = null;
  }
}

export async function startDownloadsWatcher(
  repo: Repository,
  options?: { dir?: string; trigger?: "auto" | "manual" },
): Promise<DownloadsScanResult> {
  if (stopping()) throw new Error("下载目录监听已停止");
  const state = runtimeState();
  const dir = resolveDownloadsDir(options?.dir);
  if (state.watchDir && state.watchDir !== dir) stopDownloadsWatcher();
  if (state.reconnect) clearTimeout(state.reconnect);
  state.reconnect = undefined;
  state.watchDir = dir;
  state.lastAttemptAt = new Date().toISOString();
  state.lastTrigger = options?.trigger ?? "manual";
  function reconnect() {
    if (state.watchDir !== dir || state.reconnect) return;
    state.watcher?.close();
    state.watcher = null;
    state.lastError = "下载目录监听中断，等待重连";
    const delay = Math.min(300000, 30000 * 2 ** state.reconnectAttempts++);
    state.nextScheduledAt = new Date(Date.now() + delay).toISOString();
    state.reconnect = setTimeout(() => {
      if (!repo.isOpen()) {
        stopDownloadsWatcher();
        return;
      }
      void startDownloadsWatcher(repo, { dir, trigger: "auto" }).catch(() =>
        console.warn("下载目录重连失败"),
      );
    }, delay).unref();
  }
  const interval = 15 * 60_000;
  if (!state.sweep) {
    state.sweep = scheduleDue(repo, "downloads", interval, async () => {
      if (!state.watcher) return;
      if (!existsSync(/*turbopackIgnore: true*/ dir)) {
        reconnect();
        return;
      }
      state.nextScheduledAt = new Date(Date.now() + interval).toISOString();
      if (!state.scanning) await scanAndImportDownloadedPdfs(repo, { dir, trigger: "auto" });
    }, { deferFirst: true, onClose: stopDownloadsWatcher });
  }
  if (!state.watcher) {
    try {
      state.watcher = watch(dir, { persistent: false }, (event, fileName) => {
        const name = String(fileName ?? "");
        // Some platforms report only the temporary name when a download is renamed.
        if (
          name &&
          !/\.pdf$/i.test(name) &&
          !(
            event === "rename" &&
            /\.(?:crdownload|part|download|tmp)$/i.test(name)
          )
        )
          return;
        if (state.debounceTimer) clearTimeout(state.debounceTimer);
        state.debounceTimer = setTimeout(() => {
          state.debounceTimer = null;
          const watcher = state.watcher;
          void (async () => {
            await state.scanning?.catch(() => undefined);
            if (state.watcher === watcher && watcher && repo.isOpen()) {
              await scanAndImportDownloadedPdfs(repo, { dir, trigger: "auto" });
            }
          })().catch(() => console.warn("下载目录扫描失败"));
        }, 1000);
      });
      state.watchDir = dir;
      state.watchStartedAt = Date.now();
      const watcher = state.watcher;
      watcher.on("error", () => {
        if (state.watcher === watcher) reconnect();
      });
      state.reconnectAttempts = 0;
      state.nextScheduledAt = new Date(Date.now() + interval).toISOString();
    } catch {
      reconnect();
      return {
        ok: true,
        scannedFiles: 0,
        imported: [],
        skippedCount: 0,
        status: getDownloadsBridgeStatus(repo, dir),
      };
    }
  }
  return scanAndImportDownloadedPdfs(repo, {
    dir,
    forceRescan: true,
    trigger: options?.trigger,
  });
}

export function stopDownloadsWatcher(): DownloadsBridgeStatus {
  const state = runtimeState();
  clearTimeout(state.reconnect);
  state.sweep?.();
  state.reconnect = state.sweep = undefined;
  state.nextScheduledAt = undefined;
  state.lastError = null;
  state.reconnectAttempts = 0;
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
  }
  if (state.watcher) {
    state.watcher.close();
    state.watcher = null;
  }
  state.watchDir = null;
  state.watchStartedAt = null;
  return getDownloadsBridgeStatus();
}

export function resetDownloadsBridgeForTests() {
  stopDownloadsWatcher();
  const state = runtimeState();
  state.lastScanAt = null;
  state.lastAttemptAt = state.lastTrigger = null;
  state.recentImports = [];
  state.seenNoMatch.clear();
  state.hints.clear();
}
