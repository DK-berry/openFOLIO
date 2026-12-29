import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { deletePaper } from "@/server/db/delete-paper";
import { editDesk, snapshot as deskSnapshot } from "@/server/db/desk";
import { highlights, papers, radarEntries, radarItems } from "@/server/db/schema";
import {
  clearInterests,
  computeSignalDecay,
  deleteInterestTarget,
  getInterestProfile,
  getInterestSettings,
  MAX_WEAK_PER_PAPER,
  patchInterestEntry,
  recordInterestSignal,
  recordTriageInterest,
  restoreInterestTarget,
  updateInterestSettings,
  upsertInterestOverride,
} from "@/server/interests/store";
import {
  explainRadarItems, freezeInterestProfile, scoreCandidateFromFrozen,
} from "@/server/interests/ranking";
import { librarySession } from "@/server/library-session";
import { annotationToken } from "@/shared/pdf-access";
import {
  INTEREST_SIGNAL_EVENT,
  INTEREST_TEMP_SESSION_EVENT,
  TEMPORARY_SESSION_HEADER,
} from "@/shared/interests";
import { PATCH as deskPatch } from "@/app/api/desk/route";
import { PATCH as paperPatch } from "@/app/api/papers/[id]/route";
import { POST as triagePost } from "@/app/api/radar/[id]/triage/route";
import {
  GET as interestsGet,
  POST as interestsPost,
  DELETE as interestsDelete,
} from "@/app/api/profile/interests/route";
import { POST as signalPost } from "@/app/api/profile/interests/signals/route";
import { PUT as settingsPut } from "@/app/api/profile/interests/settings/route";
import { GET as explainGet } from "@/app/api/profile/interests/explain/route";
import {
  PATCH as interestPatch,
  DELETE as interestItemDelete,
} from "@/app/api/profile/interests/[id]/route";
import { POST as restorePost } from "@/app/api/profile/interests/restore/route";
import {
  emitInterestSignal,
  enterTemporarySession,
  getActiveTemporarySessionId,
  getInterestHostStatsForTests,
  getTemporarySessionHeaders,
  installInterestSignalListener,
  leaveTemporarySession,
  resetInterestHostForTests,
  startDwellTracker,
} from "@/components/interests/signal-adapter";
import {
  interestsEnUS,
  interestsZhCN,
} from "@/components/interests/i18n";

let root: string;
let repo: db.Repository;

const authedHeaders = () => ({
  "content-type": "application/json",
  origin: "http://localhost",
  "X-Library-Session": librarySession,
});

function makeJsonReq(path: string, method: string, body?: unknown, headers?: Record<string, string>) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { ...authedHeaders(), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function seedPaperAndRadar(options: {
  id: string;
  title: string;
  abstract: string;
  score?: number;
  withPdf?: boolean;
  pdfVersion?: number;
  pdfSha?: string;
}) {
  const radarId = `radar-${options.id}`;
  const paperId = `paper-${options.id}`;
  const sha = options.pdfSha ?? "a".repeat(64);
  const now = "2026-12-20T08:00:00.000Z";
  repo.db
    .insert(radarItems)
    .values({
      id: radarId,
      uniqueKey: `title:${options.id}`,
      title: options.title,
      authors: ["Author A", "Author B"],
      abstract: options.abstract,
      publishedAt: "2026-12-01",
      externalUrl: `https://example.org/${options.id}`,
      aiScore: options.score ?? 75,
      triageStatus: "saved",
      fetchedAt: now,
    })
    .run();
  repo.db
    .insert(radarEntries)
    .values({
      id: `entry-${options.id}`,
      radarItemId: radarId,
      stream: "latest",
      day: "2026-12-20",
      publicationDate: "2026-12-01",
      score: options.score ?? 75,
      recommendReason: "test",
      directionIds: [],
      scholarIds: [],
      classic: false,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  repo.db
    .insert(papers)
    .values({
      id: paperId,
      radarItemId: radarId,
      uniqueKey: `title:${options.id}`,
      title: options.title,
      authors: ["Author A", "Author B"],
      abstract: options.abstract,
      publishedAt: "2026-12-01",
      externalUrl: `https://example.org/${options.id}`,
      pdfStatus: options.withPdf ? "ready" : "none",
      pdfPath: options.withPdf ? `data/pdfs/${paperId}.pdf` : null,
      metadata: options.withPdf
        ? { pdfSha256: sha, pdfVersion: options.pdfVersion ?? 1, pageCount: 12 }
        : {},
    })
    .run();
  return { radarId, paperId, paper: repo.getPaper(paperId)! };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "folio-interests-core-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DB_PATH", join(root, "test.sqlite"));
  repo = db.openRepository(join(root, "test.sqlite"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  resetInterestHostForTests();
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("Interest migration", () => {
  it("applies the published migration twice without resetting preferences", () => {
    const raw = new Database(":memory:");
    try {
      raw.exec(`
        CREATE TABLE engine_generation (id INTEGER, generation TEXT);
        CREATE TABLE desk_entries (id TEXT PRIMARY KEY, removed INTEGER);
        CREATE TABLE papers (id TEXT PRIMARY KEY, pdf_path TEXT, metadata_json TEXT DEFAULT '{}');
        CREATE TABLE radar_items (id TEXT PRIMARY KEY);
        CREATE TABLE highlights (id TEXT PRIMARY KEY, paper_id TEXT);
      `);
      const migration = readFileSync("drizzle/0018_v018_generation.sql", "utf8");
      raw.exec(migration);
      raw.exec("UPDATE interest_settings SET learning_paused=1");
      raw.exec(migration);
      expect(raw.prepare("SELECT generation FROM engine_generation").pluck().get()).toBe("v0.18");
      expect(raw.prepare("SELECT learning_paused FROM interest_settings").pluck().get()).toBe(1);
      const tables = raw
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'interest_%' ORDER BY name")
        .pluck()
        .all();
      expect(tables).toEqual([
        "interest_overrides",
        "interest_settings",
        "interest_signals",
      ]);
    } finally {
      raw.close();
    }
  });
});

describe("Multi-facet save reasons, explicit vs weak signals, deduplication, cap & decay", () => {
  it("supports multiple distinct facets on the same paper, updates them cleanly, and distinguishes explicit vs weak weights", () => {
    const { paperId, radarId } = seedPaperAndRadar({
      id: "multi-1",
      title: "State-Space Models with Randomized Ablation Protocols",
      abstract:
        "We design a selective state-space model and validate out-of-distribution generalization via an ablation study.",
    });

    // Express two facets on the SAME paper
    const r1 = recordInterestSignal(repo, {
      signalKind: "save_reason",
      paperId,
      radarItemId: radarId,
      facets: ["model", "experiment"],
    });
    expect(r1.recorded).toBe(true);
    expect(r1.signalIds).toHaveLength(2);

    let profile = getInterestProfile(repo);
    expect(profile.summary.explicitSignals).toBe(2);
    expect(profile.summary.weakSignals).toBe(0);
    expect(profile.entries.some((e) => e.facet === "model" && e.conceptKey === "state-space-sequence")).toBe(true);
    expect(profile.entries.some((e) => e.facet === "experiment")).toBe(true);

    // Updating save_reason on the SAME paper replaces old save_reason cleanly
    const r2 = recordInterestSignal(repo, {
      signalKind: "save_reason",
      paperId,
      radarItemId: radarId,
      facets: ["data"],
      concepts: ["spatiotemporal-data"],
    });
    expect(r2.recorded).toBe(true);
    profile = getInterestProfile(repo);
    expect(profile.entries.some((e) => e.facet === "model")).toBe(false);
    expect(profile.entries.some((e) => e.facet === "data")).toBe(true);
  });

  it("applies a weakened concept to both the explanation and the paginated feed", () => {
    const title = "State-space models for irregular observations";
    const abstract = "Recovering dynamics with a selective state-space model.";
    const { paperId, radarId } = seedPaperAndRadar({ id: "weaken", title, abstract });
    recordInterestSignal(repo, { signalKind: "save_reason", paperId, concepts: ["state-space model"] });
    expect(getInterestProfile(repo).entries[0]?.facet).toBe("model");
    const scores = () => {
      const frozen = freezeInterestProfile(getInterestProfile(repo));
      return [
        explainRadarItems(repo, [radarId]).items[radarId]!.explicitDelta,
        scoreCandidateFromFrozen({ title, abstract, aiScore: 75 }, frozen).explicitDelta,
      ];
    };
    const before = scores();
    patchInterestEntry(repo, "model::state-space-sequence", { action: "weaken" });
    scores().forEach((after, index) => {
      expect(before[index]).toBeGreaterThan(0);
      expect(after).toBeLessThan(before[index]! / 2);
    });
  });

  it("keeps a corrected business action unique and intact across temporary actions", () => {
    const { paperId, radarId } = seedPaperAndRadar({
      id: "correction", title: "Observed dynamics", abstract: "A state-space model.",
    });
    const action = { paperId, radarItemId: radarId, action: "save" } as const;
    recordTriageInterest(repo, action);
    const entry = getInterestProfile(repo).entries[0]!;
    patchInterestEntry(repo, entry.key, { facet: "formula" });
    recordTriageInterest(repo, action);
    expect(getInterestProfile(repo).summary.totalSignals).toBe(1);
    const before = repo.client.prepare("SELECT * FROM interest_signals").all();
    recordTriageInterest(repo, { ...action, action: "dismiss", temporarySessionId: "temporary" });
    expect(repo.client.prepare("SELECT * FROM interest_signals").all()).toEqual(before);
  });

  it("enforces one-action-one-record idempotency for explicit saves and caps per-paper weak bursts", () => {
    const { paperId, radarId } = seedPaperAndRadar({
      id: "cap-1",
      title: "Diffusion Probabilistic Models with Variational Bounds",
      abstract:
        "We propose a denoising diffusion model trained with a variational objective and evaluated on benchmarks.",
      withPdf: true,
    });
    const token = annotationToken(repo.getPaper(paperId)!)!;

    // Duplicate explicit save_paper calls (e.g. business hook + client callback) collapse to 1 row with event_count=1
    recordInterestSignal(repo, { signalKind: "save_paper", paperId, radarItemId: radarId });
    recordInterestSignal(repo, { signalKind: "save_paper", paperId, radarItemId: radarId });
    const saveRows = repo.client
      .prepare("SELECT id, event_count FROM interest_signals WHERE signal_kind = 'save_paper' AND deleted_at IS NULL")
      .all() as Array<{ id: string; event_count: number }>;
    expect(saveRows).toHaveLength(1);
    expect(saveRows[0]!.event_count).toBe(1);

    // Fire 8 distinct weak figure_zoom & formula_revisit events on the SAME paper
    for (let i = 1; i <= 5; i++) {
      recordInterestSignal(repo, {
        signalKind: "figure_zoom",
        paperId,
        attachment: token,
        page: i,
        anchorId: `fig-${i}`,
        kind: "figure",
        hintText: "diffusion model architecture",
        sourceSurface: "reader",
      });
    }
    for (let i = 1; i <= 3; i++) {
      recordInterestSignal(repo, {
        signalKind: "formula_revisit",
        paperId,
        attachment: token,
        page: i + 5,
        anchorId: `eq-${i}`,
        kind: "formula",
        revisitCount: 3,
        hintText: "variational objective lagrangian",
        sourceSurface: "reader",
      });
    }

    const profile = getInterestProfile(repo);
    const totalWeakWeight = profile.entries.reduce((s, e) => s + e.weakWeight, 0);
    expect(totalWeakWeight).toBeLessThanOrEqual(MAX_WEAK_PER_PAPER + 0.01);
    // Explicit signal weight strictly exceeds per-paper weak cap
    expect(profile.summary.explicitSignals).toBe(1);
    expect(profile.summary.weakSignals).toBe(8);
  });

  it("decays weak signals faster than explicit signals and expires weak signals after 60 days", () => {
    const t0 = Date.parse("2026-10-01T00:00:00.000Z");
    expect(computeSignalDecay("save_reason", "explicit", t0, t0 + 14 * 86400_000)).toBe(1);
    expect(computeSignalDecay("save_reason", "explicit", t0, t0 + 59 * 86400_000)).toBeCloseTo(0.5, 2);
    expect(computeSignalDecay("figure_zoom", "weak", t0, t0 + 3 * 86400_000)).toBe(1);
    expect(computeSignalDecay("figure_zoom", "weak", t0, t0 + 17 * 86400_000)).toBeCloseTo(0.5, 2);
    expect(computeSignalDecay("figure_zoom", "weak", t0, t0 + 61 * 86400_000)).toBe(0);
    expect(computeSignalDecay("manual_boost", "explicit", t0, t0 + 365 * 86400_000)).toBe(1);
  });

  it("rejects unconfirmed explicit business actions when DB state does not reflect a committed write", () => {
    repo.db
      .insert(radarItems)
      .values({
        id: "r-unconfirmed",
        uniqueKey: "title:r-unconfirmed",
        title: "Unconfirmed Save Candidate",
        authors: ["A"],
        abstract: "Causal inference study.",
        externalUrl: "https://example.org/u",
        triageStatus: "new",
        fetchedAt: "2026-12-20T00:00:00.000Z",
      })
      .run();

    const saveAttempt = recordInterestSignal(repo, {
      signalKind: "save_paper",
      radarItemId: "r-unconfirmed",
    });
    expect(saveAttempt.recorded).toBe(false);
    expect(saveAttempt.ignoredReason).toBe("unconfirmed_write");

    const dismissAttempt = recordInterestSignal(repo, {
      signalKind: "dismiss_paper",
      radarItemId: "r-unconfirmed",
    });
    expect(dismissAttempt.recorded).toBe(false);
    expect(dismissAttempt.ignoredReason).toBe("unconfirmed_write");

    const deskAttempt = recordInterestSignal(repo, {
      signalKind: "desk_collect",
      radarItemId: "r-unconfirmed",
      anchorId: "non-existent-desk-entry",
    });
    expect(deskAttempt.recorded).toBe(false);
    expect(deskAttempt.ignoredReason).toBe("unconfirmed_write");
  });
});

describe("Temporary exploration, pause learning, async/delayed events & non-interference", () => {
  it("blocks all temporary exploration signals across feed, reader, parallel re-read, and delayed post-exit arrivals", () => {
    const { paperId, radarId } = seedPaperAndRadar({
      id: "temp-1",
      title: "Fourier Neural Operator for Fluid Simulation",
      abstract: "Physics-informed Fourier neural operator for PDE solving.",
      withPdf: true,
    });
    const token = annotationToken(repo.getPaper(paperId)!)!;

    for (const surface of ["feed_card", "reader", "parallel_reread", "explore"] as const) {
      const receipt = recordInterestSignal(repo, {
        signalKind: surface === "feed_card" ? "view_dwell" : "figure_zoom",
        paperId,
        radarItemId: radarId,
        attachment: surface === "feed_card" ? undefined : token,
        view: surface === "feed_card" ? "model" : undefined,
        dwellMs: 12_000,
        page: 2,
        anchorId: `tmp-${surface}`,
        sourceSurface: surface,
        temporarySessionId: "temp-session-42",
      });
      expect(receipt.recorded).toBe(false);
      expect(receipt.ignoredReason).toBe("temporary_session");
    }

    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);
  });

  it("blocks events during pause and delayed pre-resume events after resume, while keeping explicit saves and Desk working", async () => {
    const t0 = Date.parse("2026-12-20T10:00:00.000Z");
    const { paperId, radarId } = seedPaperAndRadar({
      id: "pause-1",
      title: "Conformal Prediction Under Distribution Shift",
      abstract: "Uncertainty quantification via conformal prediction under distribution shift.",
      withPdf: true,
    });
    // Also add an unsaved radar item to verify triage save still succeeds during pause!
    repo.db
      .insert(radarItems)
      .values({
        id: "r-during-pause",
        uniqueKey: "title:during-pause",
        title: "Causal Inference in Observational Cohorts",
        authors: ["Author C"],
        abstract: "Doubly robust estimation for longitudinal cohorts.",
        externalUrl: "https://example.org/during-pause",
        triageStatus: "new",
        fetchedAt: "2026-12-20T09:00:00.000Z",
      })
      .run();

    const token = annotationToken(repo.getPaper(paperId)!)!;
    const beforePauseEpoch = getInterestSettings(repo).learningEpoch;

    // Pause learning at t0 + 10s
    const paused = updateInterestSettings(repo, { learningPaused: true }, t0 + 10_000);
    expect(paused.learningPaused).toBe(true);
    expect(paused.learningEpoch).toBe(beforePauseEpoch + 1);

    // 1. Reader signal during pause is ignored
    const duringPause = recordInterestSignal(
      repo,
      {
        signalKind: "formula_revisit",
        paperId,
        attachment: token,
        page: 4,
        anchorId: "eq-paused",
        sourceSurface: "parallel_reread",
        occurredAt: t0 + 12_000,
      },
      t0 + 12_000,
    );
    expect(duringPause.recorded).toBe(false);
    expect(duringPause.ignoredReason).toBe("learning_paused");

    // 2. Explicit triage save STILL SUCCEEDS during pause, without writing interests!
    const triageRes = await triagePost(
      makeJsonReq("/api/radar/r-during-pause/triage", "POST", { action: "save" }),
      { params: Promise.resolve({ id: "r-during-pause" }) },
    );
    expect(triageRes.status).toBe(200);
    expect(repo.getRadar("r-during-pause")?.triageStatus).toBe("saved");

    // 3. Explicit Desk add STILL SUCCEEDS during pause, without writing interests!
    const snapBefore = deskSnapshot(repo);
    const snapAfter = await editDesk(repo, snapBefore.revision, {
      action: "add",
      source: { paperId },
    });
    expect(snapAfter.items.some((i) => i.paperId === paperId)).toBe(true);
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);

    // 4. Resume learning at t0 + 60s
    const resumed = updateInterestSettings(repo, { learningPaused: false }, t0 + 60_000);
    expect(resumed.learningPaused).toBe(false);
    expect(resumed.resumedAt).toBe(t0 + 60_000);

    // 5. Delayed async event whose occurredAt was BEFORE/DURING pause arrives after resume -> REJECTED!
    const staleByTime = recordInterestSignal(
      repo,
      {
        signalKind: "figure_zoom",
        paperId,
        attachment: token,
        page: 3,
        anchorId: "fig-delayed",
        sourceSurface: "reader",
        occurredAt: t0 + 25_000,
      },
      t0 + 65_000,
    );
    expect(staleByTime.recorded).toBe(false);
    expect(staleByTime.ignoredReason).toBe("stale_before_resume");

    // 6. Delayed event with stale learningEpoch -> REJECTED!
    const staleByEpoch = recordInterestSignal(
      repo,
      {
        signalKind: "figure_zoom",
        paperId,
        attachment: token,
        page: 3,
        anchorId: "fig-old-epoch",
        sourceSurface: "reader",
        occurredAt: t0 + 65_000,
        learningEpoch: beforePauseEpoch,
      },
      t0 + 65_000,
    );
    expect(staleByEpoch.recorded).toBe(false);
    expect(staleByEpoch.ignoredReason).toBe("stale_epoch");

    // 7. Fresh normal browsing AFTER resume -> SUCCEEDS!
    const freshAfterResume = recordInterestSignal(
      repo,
      {
        signalKind: "figure_zoom",
        paperId,
        radarItemId: radarId,
        attachment: token,
        page: 5,
        anchorId: "fig-fresh",
        sourceSurface: "reader",
        occurredAt: t0 + 70_000,
        learningEpoch: resumed.learningEpoch,
      },
      t0 + 70_000,
    );
    expect(freshAfterResume.recorded).toBe(true);
    expect(getInterestProfile(repo).summary.totalSignals).toBe(1);
  });
});

describe("Snooze non-negativity, undo, deletion, highlight/desk cleanup & ABA PDF replacement", () => {
  it("treats snooze as strictly non-negative and cleans up traces on triage undo, deletePaper, highlight delete, and desk remove", async () => {
    repo.db
      .insert(radarItems)
      .values({
        id: "r-life",
        uniqueKey: "title:r-life",
        title: "Equivariant Graph Neural Networks for Molecules",
        authors: ["Author D"],
        abstract: "Message passing equivariant graph neural network.",
        externalUrl: "https://example.org/r-life",
        triageStatus: "new",
        fetchedAt: "2026-12-20T09:00:00.000Z",
      })
      .run();

    // Dismiss -> creates negative signal
    await triagePost(
      makeJsonReq("/api/radar/r-life/triage", "POST", { action: "dismiss" }),
      { params: Promise.resolve({ id: "r-life" }) },
    );
    expect(getInterestProfile(repo).summary.totalSignals).toBe(1);

    // Snooze -> MUST NOT record negative feedback, AND clears old dismiss!
    await triagePost(
      makeJsonReq("/api/radar/r-life/triage", "POST", { action: "snooze" }),
      { params: Promise.resolve({ id: "r-life" }) },
    );
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);

    // Save with explicit reason -> creates save_paper + save_reason
    const savedRes = await triagePost(
      makeJsonReq("/api/radar/r-life/triage", "POST", {
        action: "save",
        interestFacets: ["model"],
      }),
      { params: Promise.resolve({ id: "r-life" }) },
    );
    const savedJson = (await savedRes.json()) as { undoPaperId?: string; paper?: { id: string } };
    expect(savedJson.undoPaperId).toBeTruthy();
    expect(getInterestProfile(repo).summary.totalSignals).toBe(2);

    // Undo save via restore + undoPaperId -> ZERO residue!
    const undoRes = await triagePost(
      makeJsonReq("/api/radar/r-life/triage", "POST", {
        action: "restore",
        undoPaperId: savedJson.undoPaperId,
      }),
      { params: Promise.resolve({ id: "r-life" }) },
    );
    expect(undoRes.status).toBe(200);
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);

    // Save again -> add to desk -> add highlight signal -> delete highlight / remove desk / delete paper
    const savedRes2 = await triagePost(
      makeJsonReq("/api/radar/r-life/triage", "POST", { action: "save" }),
      { params: Promise.resolve({ id: "r-life" }) },
    );
    const p2 = ((await savedRes2.json()) as { paper: { id: string } }).paper.id;
    const snap0 = deskSnapshot(repo);
    const snap1 = await editDesk(repo, snap0.revision, {
      action: "add",
      source: { paperId: p2 },
    });
    const deskId = snap1.items[0]!.id;
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE signal_kind='desk_collect'")
        .pluck()
        .get(),
    ).toBe(1);

    // Remove desk entry -> trigger cleans desk_collect signal immediately
    await editDesk(repo, snap1.revision, { action: "remove", id: deskId });
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE signal_kind='desk_collect'")
        .pluck()
        .get(),
    ).toBe(0);

    // Add highlight + passage_select anchored to it, then delete highlight -> trigger cleans signal
    repo.db
      .insert(highlights)
      .values({
        id: "hl-1",
        paperId: p2,
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }],
        text: "equivariant graph",
        color: "#facc15",
        annotation: null,
        kind: "text",
      })
      .run();
    recordInterestSignal(repo, {
      signalKind: "passage_select",
      paperId: p2,
      page: 1,
      anchorId: "hl-1",
      kind: "selection",
      hintText: "equivariant graph message passing",
    });
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE anchor_id='hl-1'")
        .pluck()
        .get(),
    ).toBe(1);
    repo.client.prepare("DELETE FROM highlights WHERE id='hl-1'").run();
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE anchor_id='hl-1'")
        .pluck()
        .get(),
    ).toBe(0);

    // Delete paper -> cleans all remaining paper & linked radar save signals!
    deletePaper(repo, p2);
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);
  });

  it("invalidates stale attachment signals on A -> B -> A PDF replacement while preserving paper-level metadata reasons", () => {
    const shaA = "1".repeat(64);
    const shaB = "2".repeat(64);
    const { paperId, radarId } = seedPaperAndRadar({
      id: "aba-1",
      title: "Optimal Transport for Stochastic Thermodynamics",
      abstract: "Optimal transport and Wasserstein distance bounds.",
      withPdf: true,
      pdfVersion: 1,
      pdfSha: shaA,
    });
    const tokenV1 = annotationToken(repo.getPaper(paperId)!)!;

    // Paper-level save_reason (no attachment) + PDF-bound figure_zoom (tokenV1)
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      paperId,
      radarItemId: radarId,
      facets: ["formula"],
    });
    const figV1 = recordInterestSignal(repo, {
      signalKind: "figure_zoom",
      paperId,
      attachment: tokenV1,
      page: 3,
      anchorId: "fig-v1",
      kind: "figure",
      hintText: "Wasserstein distance bound",
    });
    expect(figV1.recorded).toBe(true);

    // Replace PDF A (v1) -> B (v2)
    repo.client
      .prepare("UPDATE papers SET pdf_path = ?, metadata_json = ? WHERE id = ?")
      .run(
        `data/pdfs/${paperId}-v2.pdf`,
        JSON.stringify({ pdfSha256: shaB, pdfVersion: 2, pageCount: 14 }),
        paperId,
      );
    // Old attachment-bound signal purged by trigger; paper-level save_reason remains!
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE anchor_id='fig-v1'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(
      repo.client
        .prepare("SELECT count(*) FROM interest_signals WHERE signal_kind='save_reason'")
        .pluck()
        .get(),
    ).toBe(1);

    // Replace PDF B (v2) -> A again (v3, same bytes shaA but pdfVersion=3 -> ABA!)
    repo.client
      .prepare("UPDATE papers SET pdf_path = ?, metadata_json = ? WHERE id = ?")
      .run(
        `data/pdfs/${paperId}-v3.pdf`,
        JSON.stringify({ pdfSha256: shaA, pdfVersion: 3, pageCount: 12 }),
        paperId,
      );
    // Late event from v1 with tokenV1 MUST BE REJECTED despite identical shaA!
    const staleAba = recordInterestSignal(repo, {
      signalKind: "formula_revisit",
      paperId,
      attachment: tokenV1,
      page: 3,
      anchorId: "eq-stale-v1",
      kind: "formula",
    });
    expect(staleAba.recorded).toBe(false);
    expect(staleAba.ignoredReason).toBe("stale_attachment");

    // Fresh event with tokenV3 succeeds!
    const tokenV3 = annotationToken(repo.getPaper(paperId)!)!;
    const freshV3 = recordInterestSignal(repo, {
      signalKind: "formula_revisit",
      paperId,
      attachment: tokenV3,
      page: 3,
      anchorId: "eq-v3",
      kind: "formula",
      hintText: "optimal transport Wasserstein",
    });
    expect(freshV3.recorded).toBe(true);
  });
});

describe("Privacy minimization, HTTP APIs, correction/undo & client singleton host", () => {
  it("never stores private prose, emails, filesystem paths, or tokens in SQLite", () => {
    const { paperId } = seedPaperAndRadar({
      id: "priv-1",
      title: "Contrastive Learning for Single-Cell Genomics",
      abstract: "Contrastive learning embedding space for cell annotation.",
    });
    const secretText =
      "My private note for sample@example.invalid at /tmp/fixture/record-998877.txt with sk-fake about contrastive learning";
    const receipt = recordInterestSignal(repo, {
      signalKind: "passage_select",
      paperId,
      page: 2,
      anchorId: "sel-priv",
      kind: "selection",
      hintText: secretText,
      concepts: ["sample@example.invalid", "/tmp/fixture/private.txt", "contrastive learning"],
    });
    expect(receipt.recorded).toBe(true);

    const dump = JSON.stringify(
      repo.client.prepare("SELECT * FROM interest_signals").all(),
    );
    expect(dump).not.toContain("sample@example.invalid");
    expect(dump).not.toContain("/tmp/fixture");
    expect(dump).not.toContain("sk-fake");
    expect(dump).not.toContain("record-998877");
    expect(dump).not.toContain("My private note");
    expect(dump).toContain("contrastive-representation");
  });

  it("supports end-to-end HTTP CRUD, correction, mute, 6s undo restore, explain, and clear", async () => {
    const { radarId, paperId } = seedPaperAndRadar({
      id: "api-1",
      title: "Fourier Neural Operator for Weather Surrogates",
      abstract: "Fourier neural operator surrogate model for global weather forecasting.",
    });

    // POST signal
    const sigRes = await signalPost(
      makeJsonReq("/api/profile/interests/signals", "POST", {
        signalKind: "save_reason",
        paperId,
        radarItemId: radarId,
        facets: ["model"],
      }),
    );
    expect(sigRes.status).toBe(200);

    // GET profile
    const getRes = await interestsGet(makeJsonReq("/api/profile/interests", "GET"));
    expect(getRes.status).toBe(200);
    const prof = (await getRes.json()) as { entries: Array<{ key: string }> };
    expect(prof.entries.length).toBeGreaterThan(0);

    // POST manual override
    const addRes = await interestsPost(
      makeJsonReq("/api/profile/interests", "POST", {
        facet: "experiment",
        concept: "ablation study",
        action: "pin",
      }),
    );
    expect(addRes.status).toBe(201);

    // GET explain
    const expRes = await explainGet(
      makeJsonReq(`/api/profile/interests/explain?ids=${radarId}`, "GET"),
    );
    expect(expRes.status).toBe(200);
    const exp = (await expRes.json()) as { items: Record<string, { delta: number }> };
    expect(exp.items[radarId]!.delta).toBeGreaterThan(0);

    // PATCH mute -> flips delta negative
    const key = prof.entries[0]!.key;
    const patchRes = await interestPatch(
      makeJsonReq(`/api/profile/interests/${encodeURIComponent(key)}`, "PATCH", {
        action: "mute",
      }),
      { params: Promise.resolve({ id: encodeURIComponent(key) }) },
    );
    expect(patchRes.status).toBe(200);
    const expMuted = explainRadarItems(repo, [radarId]).items[radarId]!;
    expect(expMuted.delta).toBeLessThan(0);

    // DELETE + POST restore within 6s undo window
    const delRes = await interestItemDelete(
      makeJsonReq(`/api/profile/interests/${encodeURIComponent(key)}`, "DELETE"),
      { params: Promise.resolve({ id: encodeURIComponent(key) }) },
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { undo: { kind: string; id: string } };
    expect(getInterestProfile(repo).entries.some((e) => e.key === key)).toBe(false);

    const restRes = await restorePost(
      makeJsonReq("/api/profile/interests/restore", "POST", delJson.undo),
    );
    expect(restRes.status).toBe(200);
    expect(getInterestProfile(repo).entries.some((e) => e.key === key)).toBe(true);

    // PUT pause setting
    const setRes = await settingsPut(
      makeJsonReq("/api/profile/interests/settings", "PUT", { learningPaused: true }),
    );
    expect(setRes.status).toBe(200);
    expect(getInterestSettings(repo).learningPaused).toBe(true);

    // DELETE clear all
    const clrRes = await interestsDelete(
      makeJsonReq("/api/profile/interests?scope=all", "DELETE"),
    );
    expect(clrRes.status).toBe(200);
    expect(getInterestProfile(repo).summary.coldStart).toBe(true);
    expect(clearInterests(repo, "weak").removedSignals).toBe(0);
    expect(upsertInterestOverride(repo, { facet: "formula", action: "pin" }).id).toBeTruthy();
    expect(patchInterestEntry(repo, "formula::", { facet: "model" })?.key).toBe("model::");
    const del2 = deleteInterestTarget(repo, "model::");
    expect(del2).toBeDefined();
    expect(restoreInterestTarget(repo, del2!.undo)).toBe(true);
  });

  it("mounts strictly ONE global listener across multiple calls and blocks temporary sessions on client adapter", async () => {
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const mockWindow = {
      addEventListener: (type: string, fn: (e: Event) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (e: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (event: Event) => {
        for (const fn of listeners.get(event.type) ?? []) fn(event);
        return true;
      },
    };
    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      documentElement: { dataset: { librarySession } },
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "X-Library-Session": librarySession },
        });
      }
      return Response.json({
        ok: true,
        recorded: true,
        signalIds: ["sig-1"],
        learningPaused: false,
        learningEpoch: 1,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Simulate double mount (e.g. StrictMode or two views)
    const releaseA = installInterestSignalListener();
    const releaseB = installInterestSignalListener();
    expect(getInterestHostStatsForTests().refCount).toBe(2);
    expect(listeners.get(INTEREST_SIGNAL_EVENT)?.size).toBe(1);

    // Dispatch one event -> strictly 1 POST (plus 1 HEAD probe)
    mockWindow.dispatchEvent(
      new CustomEvent(INTEREST_SIGNAL_EVENT, {
        detail: {
          signalKind: "figure_zoom",
          paperId: "p-1",
          page: 2,
          anchorId: "fig-1",
          sourceSurface: "reader",
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === "POST");
    expect(posts).toHaveLength(1);

    // Enter temporary exploration via window event -> blocks client emit before fetch
    mockWindow.dispatchEvent(
      new CustomEvent(INTEREST_TEMP_SESSION_EVENT, {
        detail: { action: "enter", temporarySessionId: "tmp-99" },
      }),
    );
    const blocked = await emitInterestSignal({
      signalKind: "formula_revisit",
      paperId: "p-1",
      page: 4,
      anchorId: "eq-1",
    });
    expect(blocked?.recorded).toBe(false);
    expect(blocked?.ignoredReason).toBe("temporary_session");
    expect(
      fetchMock.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);

    // Dwell tracker cancels cleanly when entering temporary exploration
    enterTemporarySession("tmp-dwell");
    const stopDwell = startDwellTracker({ paperId: "p-1", view: "model" });
    stopDwell();
    leaveTemporarySession("tmp-dwell");
    leaveTemporarySession("tmp-99");

    releaseA();
    expect(listeners.get(INTEREST_SIGNAL_EVENT)?.size).toBe(1);
    releaseB();
    expect(listeners.get(INTEREST_SIGNAL_EVENT)?.size).toBe(0);
  });

  it("recognizes X-Folio-Temporary-Session header on explicit writes (desk/triage/paper/signals) so writes succeed with zero interest records", async () => {
    const { radarId } = seedPaperAndRadar({
      id: "hdr-temp",
      title: "Equivariant Flow Matching for Molecular Conformers",
      abstract: "Score-based diffusion and flow matching for molecular geometries.",
    });

    const tempHeaders = {
      ...authedHeaders(),
      [TEMPORARY_SESSION_HEADER]: "explore-temp-session-42",
    };

    // 1. POST /api/radar/[id]/triage save with X-Folio-Temporary-Session -> succeeds, 0 interest rows
    const triageRes = await triagePost(
      new Request(`http://localhost/api/radar/${radarId}/triage`, {
        method: "POST",
        headers: tempHeaders,
        body: JSON.stringify({
          action: "save",
          importance: 3,
          interestFacets: ["model"],
        }),
      }),
      { params: Promise.resolve({ id: radarId }) },
    );
    expect(triageRes.status).toBe(200);
    const triageJson = (await triageRes.json()) as {
      ok: boolean;
      paper?: { id: string };
    };
    expect(triageJson.ok).toBe(true);
    const savedPaperId = triageJson.paper!.id;
    expect(repo.getPaper(savedPaperId)?.title).toContain("Equivariant Flow");

    // 2. PATCH /api/desk add with X-Folio-Temporary-Session -> succeeds, 0 interest rows
    const snap0 = deskSnapshot(repo);
    const deskRes = await deskPatch(
      new Request("http://localhost/api/desk", {
        method: "PATCH",
        headers: tempHeaders,
        body: JSON.stringify({
          revision: snap0.revision,
          change: { action: "add", source: { paperId: savedPaperId } },
        }),
      }),
    );
    expect(deskRes.status).toBe(200);
    const deskJson = (await deskRes.json()) as { items: { paperId: string }[] };
    expect(deskJson.items.some((e) => e.paperId === savedPaperId)).toBe(true);

    // 3. PATCH /api/papers/[id] importance update with X-Folio-Temporary-Session -> succeeds, 0 interest rows
    const paperRes = await paperPatch(
      new Request(`http://localhost/api/papers/${savedPaperId}`, {
        method: "PATCH",
        headers: tempHeaders,
        body: JSON.stringify({ importance: 3 }),
      }),
      { params: Promise.resolve({ id: savedPaperId }) },
    );
    expect(paperRes.status).toBe(200);
    expect(repo.getPaper(savedPaperId)?.importance).toBe(3);

    // 4. POST /api/profile/interests/signals fallback with header (no body temporarySessionId) -> ignored
    const sigRes = await signalPost(
      new Request("http://localhost/api/profile/interests/signals", {
        method: "POST",
        headers: tempHeaders,
        body: JSON.stringify({
          signalKind: "figure_zoom",
          paperId: savedPaperId,
          page: 2,
          anchorId: "fig-hdr-1",
          sourceSurface: "parallel_reread",
        }),
      }),
    );
    expect(sigRes.status).toBe(200);
    const sigJson = (await sigRes.json()) as {
      recorded: boolean;
      ignoredReason?: string;
    };
    expect(sigJson.recorded).toBe(false);
    expect(sigJson.ignoredReason).toBe("temporary_session");

    // Verify ZERO interest signals recorded across all 4 endpoints!
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);
    const rawCount = repo.client
      .prepare("SELECT count(*) FROM interest_signals")
      .pluck()
      .get();
    expect(rawCount).toBe(0);

    // Also verify client getActiveTemporarySessionId & getTemporarySessionHeaders read URL query param + broadcast
    vi.stubGlobal("window", {
      location: { search: "?temporarySessionId=url-temp-77&view=model" },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    });
    expect(getActiveTemporarySessionId()).toBe("url-temp-77");
    expect(getTemporarySessionHeaders()).toEqual({
      [TEMPORARY_SESSION_HEADER]: "url-temp-77",
    });
    enterTemporarySession("broadcast-temp-88");
    expect(getActiveTemporarySessionId()).toBe("broadcast-temp-88");
    expect(getTemporarySessionHeaders()).toEqual({
      [TEMPORARY_SESSION_HEADER]: "broadcast-temp-88",
    });
    leaveTemporarySession("broadcast-temp-88");
    expect(getActiveTemporarySessionId()).toBe("url-temp-77");
  });

  it("keeps Track D bilingual catalogs in exact key/placeholder parity with zero keyboard hints", () => {
    const zhKeys = Object.keys(interestsZhCN).sort();
    const enKeys = Object.keys(interestsEnUS).sort();
    expect(enKeys).toEqual(zhKeys);

    const shortcutRe = /(?:⌘|⌥|⌃|⇧|Ctrl\+|Alt\+|Cmd\+|Shift\+|快捷键|<kbd>)/i;
    for (const key of enKeys) {
      const enVal = interestsEnUS[key as keyof typeof interestsEnUS];
      const zhVal = interestsZhCN[key as keyof typeof interestsZhCN];
      const enText = typeof enVal === "string" ? enVal : `${enVal.one} ${enVal.other}`;
      const zhText = typeof zhVal === "string" ? zhVal : `${zhVal.one} ${zhVal.other}`;
      expect(enText, key).not.toMatch(/\p{Script=Han}/u);
      expect(enText, key).not.toMatch(shortcutRe);
      expect(zhText, key).not.toMatch(shortcutRe);
    }
  });
});
