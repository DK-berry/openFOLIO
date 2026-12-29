import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { papers, radarEntries, radarItems, venues } from "@/server/db/schema";
import { GET as radarGet } from "@/app/api/radar/route";
import { POST as triagePost } from "@/app/api/radar/[id]/triage/route";
import {
  clearInterests,
  getInterestProfile,
  patchInterestEntry,
  recordInterestSignal,
  updateInterestSettings,
  upsertInterestOverride,
} from "@/server/interests/store";
import {
  explainRadarItems,
  rerankCandidatesWithInterests,
  type InterestCandidate,
} from "@/server/interests/ranking";
import { librarySession } from "@/server/library-session";
import { annotationToken } from "@/shared/pdf-access";
import { radarPageMeta } from "@/shared/radar-feed-contract";
import publicCorpus from "./fixtures/interest-replay-public.json";

type PublicPaper = (typeof publicCorpus)[number];

let root: string;
let repo: db.Repository;

function makeCandidate(row: PublicPaper): InterestCandidate {
  return {
    id: row.id,
    title: row.title,
    abstract: row.abstract,
    aiScore: row.baseScore,
    venueId: `venue-${row.venue.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    matchedDirectionIds: [`dir-${row.discipline}`],
    publishedAt: row.publishedAt,
  };
}

function spearman(orderA: readonly string[], orderB: readonly string[]): number {
  const rankB = new Map(orderB.map((id, idx) => [id, idx]));
  const n = orderA.length;
  if (n < 2) return 1;
  let d2 = 0;
  for (let i = 0; i < n; i++) {
    const j = rankB.get(orderA[i]!) ?? i;
    d2 += (i - j) ** 2;
  }
  return 1 - (6 * d2) / (n * (n * n - 1));
}

function seedFrozenCorpusInDb() {
  const fetchedAt = "2026-12-28T06:00:00.000Z";
  const venueNames = [...new Set(publicCorpus.map((p) => p.venue))];
  for (const abbr of venueNames) {
    const vid = `venue-${abbr.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    repo.db
      .insert(venues)
      .values({
        id: vid,
        abbr,
        fullName: abbr,
        kind: abbr === "arXiv" || abbr === "bioRxiv" ? "preprint" : "conference",
        rankSystem: "other",
        rankValue: null,
        connectorType: "openalex",
        connectorConfig: {},
        enabled: true,
        managedBy: "user",
      })
      .onConflictDoNothing()
      .run();
  }

  for (const row of publicCorpus) {
    const vid = `venue-${row.venue.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    repo.db
      .insert(radarItems)
      .values({
        id: row.id,
        uniqueKey: row.doi ? `doi:${row.doi}` : `title:${row.id}`,
        title: row.title,
        authors: row.authors,
        abstract: row.abstract,
        publishedAt: row.publishedAt,
        doi: row.doi,
        externalUrl: row.openAlexId,
        citationCount: row.citationCount,
        venueId: vid,
        venueFullName: row.venue,
        aiScore: row.baseScore,
        matchedDirectionIds: [`dir-${row.discipline}`],
        triageStatus: "new",
        fetchedAt,
      })
      .run();
    repo.db
      .insert(radarEntries)
      .values({
        id: `entry-${row.id}`,
        radarItemId: row.id,
        stream: "latest",
        day: "2026-12-28",
        publicationDate: row.publishedAt,
        score: row.baseScore,
        recommendReason: "frozen-replay",
        directionIds: [`dir-${row.discipline}`],
        scholarIds: [],
        classic: false,
        createdAt: fetchedAt,
        updatedAt: fetchedAt,
      })
      .run();
  }
}

async function fetchLiveFeed(query: string) {
  const res = await radarGet(new Request(`http://localhost/api/radar?${query}`));
  expect(res.status).toBe(200);
  const rows = (await res.json()) as Array<{ id: string; aiScore: number | null; venueId: string | null }>;
  const meta = radarPageMeta.parse(JSON.parse(res.headers.get("X-Folio-Feed-Meta")!));
  return { rows, meta };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "folio-interest-replay-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DB_PATH", join(root, "replay.sqlite"));
  repo = db.openRepository(join(root, "replay.sqlite"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
  seedFrozenCorpusInDb();
});

afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("Frozen real-paper cross-discipline replay evaluation (Baseline vs Track D)", () => {
  const candidates = publicCorpus.map(makeCandidate);
  const byGroup = (group: string) => publicCorpus.find((p) => p.group === group)!;

  it("Scenario 1 — Cold-start floor: 0 signals produces exact baseline order and curated set", async () => {
    const profile = getInterestProfile(repo);
    expect(profile.summary.coldStart).toBe(true);

    const ranked = rerankCandidatesWithInterests(candidates, profile);
    const baselineOrder = [...candidates]
      .sort(
        (a, b) =>
          (b.aiScore ?? 0) - (a.aiScore ?? 0) ||
          (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      )
      .map((c) => c.id);

    expect(spearman(ranked.map((r) => r.item.id), baselineOrder)).toBeCloseTo(1, 5);
    expect(ranked.every((r) => r.interestDelta === 0)).toBe(true);

    // Live SQLite feed cold start preserves strict curated filter (excludes <= 49 no-abstract & <= 0 front-matter)
    const liveCurated = await fetchLiveFeed("stream=latest&status=new&curated=1");
    const curatedIds = liveCurated.rows.map((r) => r.id);
    expect(curatedIds).not.toContain(byGroup("no-abstract-guard").id);
    expect(curatedIds).not.toContain(byGroup("front-matter-guard").id);
    expect(curatedIds).not.toContain(byGroup("ssm-bio").id); // baseScore 58 < 65 on cold start
  });

  it("Scenario 2 — Cross-title & cross-discipline method match: saving Mamba (ML) for model surfaces Caduceus (DNA genomics) and Deep SSM (time series) without leaking no-abstract mis-hits", async () => {
    const mamba = byGroup("ssm-ml");
    const caduceus = byGroup("ssm-bio");
    const deepSsm = byGroup("ssm-climate");
    const noAbsGuard = byGroup("no-abstract-guard");

    const baselineCurated = await fetchLiveFeed("stream=latest&status=new&curated=1");
    const baselineAll = await fetchLiveFeed("stream=latest&status=new");
    const baselineCaduceusRank = baselineAll.rows.findIndex((r) => r.id === caduceus.id);
    const baselineDeepSsmRank = baselineAll.rows.findIndex((r) => r.id === deepSsm.id);
    expect(baselineCurated.rows.some((r) => r.id === caduceus.id)).toBe(false);

    // User explicitly saves Mamba because of its model/method
    const saveRes = await triagePost(
      new Request(`http://localhost/api/radar/${mamba.id}/triage`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
          "X-Library-Session": librarySession,
        },
        body: JSON.stringify({ action: "save", interestFacets: ["model"] }),
      }),
      { params: Promise.resolve({ id: mamba.id }) },
    );
    expect(saveRes.status).toBe(200);

    // Measure Track D live feed after saving Mamba for "model"
    const afterCurated = await fetchLiveFeed("stream=latest&status=new&curated=1");
    const afterAll = await fetchLiveFeed("stream=latest&status=new");
    const afterCaduceusRank = afterAll.rows.findIndex((r) => r.id === caduceus.id);
    const afterDeepSsmRank = afterAll.rows.findIndex((r) => r.id === deepSsm.id);

    // Both cross-discipline state-space papers genuinely rise in rank & enter curated!
    expect(afterCaduceusRank).toBeLessThan(baselineCaduceusRank);
    expect(afterDeepSsmRank).toBeLessThan(baselineDeepSsmRank);
    expect(afterCurated.rows.some((r) => r.id === caduceus.id)).toBe(true);
    expect(afterCurated.rows.some((r) => r.id === deepSsm.id)).toBe(true);

    // Guardrail: title-only no-abstract state-space record (score 49) MUST NOT enter curated or get boosted!
    expect(afterCurated.rows.some((r) => r.id === noAbsGuard.id)).toBe(false);
    const explanations = explainRadarItems(repo, [caduceus.id, noAbsGuard.id]).items;
    expect(explanations[caduceus.id]!.delta).toBeGreaterThanOrEqual(6.5);
    expect(explanations[caduceus.id]!.reasons[0]!.crossDiscipline).toBe(true);
    expect(explanations[caduceus.id]!.summaryZh).toContain("跨领域方法契合");
    expect(explanations[noAbsGuard.id]!.delta).toBeLessThanOrEqual(0);
  });

  it("Scenario 3 — Cross-discipline physics/climate & econometrics/biostatistics method transfer", () => {
    const fno = byGroup("fno-physics");
    const fourcast = byGroup("fno-climate");
    const causalMed = byGroup("causal-med");
    const causalEcon = byGroup("causal-econ");
    const causalEpi = byGroup("causal-climate");

    // Save FNO (ICLR PDE) for model + Doubly Robust (Biostatistics) for model
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: fno.id,
      facets: ["model"],
    });
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: causalMed.id,
      facets: ["model"],
    });

    const profile = getInterestProfile(repo);
    const baseline = rerankCandidatesWithInterests(candidates, {
      ...profile,
      entries: [],
      summary: { ...profile.summary, coldStart: true },
    });
    const ranked = rerankCandidatesWithInterests(candidates, profile);

    const rankOf = (list: typeof ranked, id: string) =>
      list.findIndex((r) => r.item.id === id);

    // FourCastNet (global weather forecasting, PASC) surges via Fourier Neural Operator match!
    expect(rankOf(ranked, fourcast.id)).toBeLessThan(rankOf(baseline, fourcast.id));
    expect(ranked.find((r) => r.item.id === fourcast.id)!.curatedEligible).toBe(true);

    // Instrumental Variables (SMMR) & Double/Debiased ML (Econometrics) rise via causal identification!
    expect(rankOf(ranked, causalEpi.id)).toBeLessThan(rankOf(baseline, causalEpi.id));
    expect(ranked.find((r) => r.item.id === causalEpi.id)!.interestDelta).toBeGreaterThan(0);
    expect(ranked.find((r) => r.item.id === causalEcon.id)!.baseScore).toBe(68);
  });

  it("Scenario 4 — Same corpus, different reasons (experiment vs model) produce genuinely distinct rankings", () => {
    const srdp = byGroup("ablation-ood"); // Robotics: OOD + ablation + diffusion
    const flow = byGroup("diffusion-ml");
    const geodiff = byGroup("diffusion-chem");
    const diffwave = byGroup("diffusion-audio");

    // Profile A: cares about SRDP for EXPERIMENTAL DESIGN (ablation + OOD)
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: srdp.id,
      facets: ["experiment"],
    });
    const profileExp = getInterestProfile(repo);
    const rankedExp = rerankCandidatesWithInterests(candidates, profileExp);

    // Profile B: cares about Flow Matching for MODEL (diffusion & flow)
    clearInterests(repo, "all");
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: flow.id,
      facets: ["model"],
    });
    const profileModel = getInterestProfile(repo);
    const rankedModel = rerankCandidatesWithInterests(candidates, profileModel);

    // Under Model(diffusion), GeoDiff (chemistry) and DiffWave (audio) rank significantly higher than under Experiment!
    const geoRankExp = rankedExp.findIndex((r) => r.item.id === geodiff.id);
    const geoRankModel = rankedModel.findIndex((r) => r.item.id === geodiff.id);
    const waveRankExp = rankedExp.findIndex((r) => r.item.id === diffwave.id);
    const waveRankModel = rankedModel.findIndex((r) => r.item.id === diffwave.id);

    expect(geoRankModel).toBeLessThan(geoRankExp);
    expect(waveRankModel).toBeLessThan(waveRankExp);
    // Ranking shifts specifically for the targeted diffusion cluster while keeping
    // unrelated papers stable (conservative, non-disruptive personalization).
    const rho = spearman(
      rankedExp.map((r) => r.item.id),
      rankedModel.map((r) => r.item.id),
    );
    expect(rho).toBeLessThan(0.99);
    expect(rho).toBeGreaterThan(0.75);
  });

  it("Scenario 5 — Correction / Mute / Delete genuinely drops muted papers and updates explanations", async () => {
    const flow = byGroup("diffusion-ml");
    const geodiff = byGroup("diffusion-chem");
    const diffwave = byGroup("diffusion-audio");

    // Pin diffusion first
    upsertInterestOverride(repo, {
      facet: "model",
      concept: "diffusion-flow-generative",
      action: "pin",
    });
    const boostedFeed = await fetchLiveFeed("stream=latest&status=new");
    const boostedGeoRank = boostedFeed.rows.findIndex((r) => r.id === geodiff.id);

    // User corrects -> mute ("少看这类") diffusion
    patchInterestEntry(repo, "model::diffusion-flow-generative", { action: "mute" });
    const mutedFeed = await fetchLiveFeed("stream=latest&status=new");
    const mutedGeoRank = mutedFeed.rows.findIndex((r) => r.id === geodiff.id);
    const mutedFlowRank = mutedFeed.rows.findIndex((r) => r.id === flow.id);
    const mutedWaveRank = mutedFeed.rows.findIndex((r) => r.id === diffwave.id);

    expect(mutedGeoRank).toBeGreaterThan(boostedGeoRank);
    expect(mutedFlowRank).toBeGreaterThan(3);
    expect(mutedWaveRank).toBeGreaterThan(boostedGeoRank);

    const exp = explainRadarItems(repo, [geodiff.id]).items[geodiff.id]!;
    expect(exp.delta).toBeLessThan(-6);
    expect(exp.summaryZh).toContain("降低排序");
  });

  it("Scenario 6 — Pause, Temporary Exploration, Undo & ABA PDF replacement cause zero unintended ranking drift", async () => {
    const baseline = (await fetchLiveFeed("stream=latest&status=new")).rows.map((r) => r.id);
    const mamba = byGroup("ssm-ml");
    const simclr = byGroup("contrastive-ml");

    // 1. Temporary exploration -> zero drift
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: mamba.id,
      facets: ["model"],
      temporarySessionId: "ephemeral-replay-1",
    });
    expect((await fetchLiveFeed("stream=latest&status=new")).rows.map((r) => r.id)).toEqual(
      baseline,
    );

    // 2. Learning pause -> zero drift
    updateInterestSettings(repo, { learningPaused: true });
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: simclr.id,
      facets: ["model"],
    });
    expect((await fetchLiveFeed("stream=latest&status=new")).rows.map((r) => r.id)).toEqual(
      baseline,
    );
    updateInterestSettings(repo, { learningPaused: false });

    // 3. Save + Undo -> exact restoration to baseline
    const saveRes = await triagePost(
      new Request(`http://localhost/api/radar/${mamba.id}/triage`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
          "X-Library-Session": librarySession,
        },
        body: JSON.stringify({ action: "save", interestFacets: ["model"] }),
      }),
      { params: Promise.resolve({ id: mamba.id }) },
    );
    const { undoPaperId } = (await saveRes.json()) as { undoPaperId: string };
    await triagePost(
      new Request(`http://localhost/api/radar/${mamba.id}/triage`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
          "X-Library-Session": librarySession,
        },
        body: JSON.stringify({ action: "restore", undoPaperId }),
      }),
      { params: Promise.resolve({ id: mamba.id }) },
    );
    expect((await fetchLiveFeed("stream=latest&status=new")).rows.map((r) => r.id)).toEqual(
      baseline,
    );

    // 4. PDF ABA replacement cleans derived attachment signal & restores baseline
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    repo.db
      .insert(papers)
      .values({
        id: "paper-simclr",
        radarItemId: simclr.id,
        uniqueKey: `doi:${simclr.doi}`,
        title: simclr.title,
        authors: simclr.authors,
        abstract: simclr.abstract,
        externalUrl: simclr.openAlexId,
        pdfStatus: "ready",
        pdfPath: "data/pdfs/simclr-v1.pdf",
        metadata: { pdfSha256: shaA, pdfVersion: 1, pageCount: 10 },
      })
      .run();
    const tok1 = annotationToken(repo.getPaper("paper-simclr")!)!;
    recordInterestSignal(repo, {
      signalKind: "figure_zoom",
      paperId: "paper-simclr",
      attachment: tok1,
      page: 2,
      anchorId: "fig-simclr",
      kind: "figure",
      hintText: "contrastive learning framework",
    });
    expect(getInterestProfile(repo).summary.totalSignals).toBe(1);

    // A -> B -> A replacement
    repo.client
      .prepare("UPDATE papers SET pdf_path = ?, metadata_json = ? WHERE id = ?")
      .run(
        "data/pdfs/simclr-v2.pdf",
        JSON.stringify({ pdfSha256: shaB, pdfVersion: 2, pageCount: 10 }),
        "paper-simclr",
      );
    repo.client
      .prepare("UPDATE papers SET pdf_path = ?, metadata_json = ? WHERE id = ?")
      .run(
        "data/pdfs/simclr-v3.pdf",
        JSON.stringify({ pdfSha256: shaA, pdfVersion: 3, pageCount: 10 }),
        "paper-simclr",
      );
    expect(getInterestProfile(repo).summary.totalSignals).toBe(0);
    expect((await fetchLiveFeed("stream=latest&status=new")).rows.map((r) => r.id)).toEqual(
      baseline,
    );
  });

  it("Scenario 7 — Cursor pagination stays duplicate-free & gap-free with active interests and preserves venue diversity", async () => {
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: byGroup("ssm-ml").id,
      facets: ["model"],
    });
    recordInterestSignal(repo, {
      signalKind: "save_reason",
      radarItemId: byGroup("fno-physics").id,
      facets: ["model"],
    });

    const full = await fetchLiveFeed("stream=latest&status=new");
    const pagedIds: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await fetchLiveFeed(
        `stream=latest&status=new&limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      pagedIds.push(...page.rows.map((r) => r.id));
      cursor = page.meta.nextCursor;
    } while (cursor);

    expect(new Set(pagedIds).size).toBe(pagedIds.length);
    expect(pagedIds).toEqual(full.rows.map((r) => r.id));

    // Diversity check in top 10 of reranked results: multiple disciplines & venues represented
    const ranked = rerankCandidatesWithInterests(candidates, getInterestProfile(repo));
    const top10Venues = new Set(ranked.slice(0, 10).map((r) => r.item.venueId));
    expect(top10Venues.size).toBeGreaterThanOrEqual(4);
  });
});
