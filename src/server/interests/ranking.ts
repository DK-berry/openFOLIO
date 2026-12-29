import type Database from "better-sqlite3";
import { eq, inArray } from "drizzle-orm";
import type { Repository } from "../db";
import { papers, radarItems } from "../db/schema";
import { isFrontMatter } from "../ai/scorer";
import {
  INTEREST_FACETS,
  type InterestExplainBatchResponse,
  type InterestExplanation,
  type InterestExplanationReason,
  type InterestFacet,
  type InterestProfileResponse,
} from "@/shared/interests";
import {
  extractPaperInterestFeatures,
  getConceptFamily,
  isCrossDisciplineMatch,
  type PaperInterestFeatures,
} from "./concepts";
import {
  getInterestProfile,
  getInterestProfileFromClient,
  getPaperInterestSignals,
  hasActiveInterests,
} from "./store";

export type FrozenInterestTuple = [key: string, weight: number];

export type InterestCandidate = {
  id: string;
  title: string;
  abstract: string | null;
  aiScore: number | null;
  venueId?: string | null;
  matchedDirectionIds?: string[];
  publishedAt?: string | null;
};

export type CandidateInterestScore = {
  delta: number;
  explicitDelta: number;
  weakDelta: number;
  reasons: InterestExplanationReason[];
  primaryCluster: string | null;
};

const MAX_EXPLICIT_DELTA = 14;
const MAX_WEAK_DELTA = 3.5;
const MAX_TOTAL_DELTA = 14;
const FEATURE_CACHE_LIMIT = 2048;

const featureCache = new Map<string, PaperInterestFeatures>();

function getCachedFeatures(
  title: string,
  abstract: string | null | undefined,
): PaperInterestFeatures {
  const key = `${title}\u0000${abstract ?? ""}`;
  const cached = featureCache.get(key);
  if (cached) return cached;
  const computed = extractPaperInterestFeatures(title, abstract);
  if (featureCache.size >= FEATURE_CACHE_LIMIT) {
    featureCache.delete(featureCache.keys().next().value!);
  }
  featureCache.set(key, computed);
  return computed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const FACET_LABELS_ZH: Record<InterestFacet, string> = {
  problem: "研究问题",
  model: "模型与方法",
  data: "数据与基准",
  experiment: "实验设计",
  formula: "公式与理论",
  finding: "结论与启发",
};

const FACET_LABELS_EN: Record<InterestFacet, string> = {
  problem: "Research problem",
  model: "Model & method",
  data: "Data & benchmark",
  experiment: "Experimental design",
  formula: "Formula & theory",
  finding: "Findings & insight",
};

function matchesCustomConcept(
  conceptKey: string,
  title: string,
  abstract: string | null | undefined,
): string | null {
  if (!conceptKey || conceptKey.length < 2) return null;
  const hay = `${title}\n${abstract ?? ""}`.normalize("NFKC").toLowerCase();
  if (/^[a-z0-9]{1,4}$/.test(conceptKey)) {
    const m = new RegExp(`(?<![a-z0-9])${conceptKey}(?![a-z0-9])`, "i").exec(hay);
    return m?.[0] ?? null;
  }
  const idx = hay.indexOf(conceptKey.toLowerCase());
  if (idx >= 0) return hay.slice(idx, idx + conceptKey.length);
  return null;
}

export function getFrozenInterestSnapshot(
  client: Database.Database,
  now = Date.now(),
): FrozenInterestTuple[] {
  if (!hasActiveInterests(client)) return [];
  return freezeInterestProfile(getInterestProfileFromClient(client, now));
}

/**
 * Serializes the active interest profile into a compact, cursor-safe array of
 * `[key, weight]` tuples with values strictly bounded in `[-1, 1]`.
 *
 * Key prefixes:
 * - `f:<facet>`                -> normalized facet preference
 * - `ce:<facet>::<conceptKey>` -> explicit concept preference
 * - `cw:<facet>::<conceptKey>` -> weak concept preference
 * - `cm:<facet>::<conceptKey>` -> muted concept override (-1)
 */
export function freezeInterestProfile(
  profile: InterestProfileResponse,
): FrozenInterestTuple[] {
  if (profile.summary.coldStart) return [];
  const tuples: FrozenInterestTuple[] = [];

  for (const facet of INTEREST_FACETS) {
    const f = profile.facets[facet];
    if (Math.abs(f.effectiveWeight) >= 0.05) {
      const norm = Math.tanh(f.effectiveWeight / 2.2);
      tuples.push([`f:${facet}`, Math.round(clamp(norm, -1, 1) * 1000) / 1000]);
    }
  }

  for (const entry of profile.entries.slice(0, 28)) {
    if (!entry.conceptKey) continue;
    if (entry.overrideAction === "mute") {
      tuples.push([`cm:${entry.facet}::${entry.conceptKey}`, -1]);
      continue;
    }
    if (Math.abs(entry.explicitWeight) >= 0.05) {
      const norm = Math.tanh(entry.explicitWeight * 0.95);
      tuples.push([
        `ce:${entry.facet}::${entry.conceptKey}`,
        Math.round(clamp(norm, -1, 1) * 1000) / 1000,
      ]);
    }
    if (Math.abs(entry.weakWeight) >= 0.05) {
      const norm = Math.tanh(entry.weakWeight * 1.1);
      tuples.push([
        `cw:${entry.facet}::${entry.conceptKey}`,
        Math.round(clamp(norm, -1, 1) * 1000) / 1000,
      ]);
    }
  }

  return tuples.slice(0, 64);
}

/**
 * Fast, cursor-deterministic candidate scoring from a frozen snapshot.
 * Used directly inside SQLite ranking functions during paginated feed queries.
 */
export function scoreCandidateFromFrozen(
  candidate: Pick<InterestCandidate, "title" | "abstract" | "aiScore">,
  frozen: readonly FrozenInterestTuple[],
): { delta: number; explicitDelta: number; weakDelta: number } {
  if (frozen.length === 0) {
    return { delta: 0, explicitDelta: 0, weakDelta: 0 };
  }
  const hasAbstract = Boolean(candidate.abstract?.trim());
  const blocked =
    isFrontMatter(candidate.title) ||
    (candidate.aiScore !== null && candidate.aiScore <= 29);

  const features = getCachedFeatures(candidate.title, candidate.abstract);
  let explicitRaw = 0;
  let weakRaw = 0;

  for (const [key, value] of frozen) {
    if (key.startsWith("f:")) {
      const facet = key.slice(2) as InterestFacet;
      const richness = features.facetRichness[facet] ?? 0;
      if (richness > 0) {
        const contrib = 2.4 * value * richness;
        if (value > 0) explicitRaw += contrib * 0.65;
        else explicitRaw += contrib;
      }
      continue;
    }

    const prefix = key.slice(0, 3); // ce: | cw: | cm:
    const rest = key.slice(3);
    const sep = rest.indexOf("::");
    if (sep < 0) continue;
    const facet = rest.slice(0, sep) as InterestFacet;
    const conceptKey = rest.slice(sep + 2);

    const exactHit = features.conceptMap.get(`${facet}::${conceptKey}`);
    const crossFacetHit = !exactHit
      ? features.anyFacetConceptMap.get(conceptKey)
      : undefined;
    const customMatch =
      !exactHit && !crossFacetHit && !getConceptFamily(conceptKey)
        ? matchesCustomConcept(conceptKey, candidate.title, candidate.abstract)
        : null;

    if (!exactHit && !crossFacetHit && !customMatch) continue;
    const alignmentScale = exactHit || customMatch ? 1 : 0.4;

    if (prefix === "cm:") {
      explicitRaw -= 10.5 * alignmentScale;
    } else if (prefix === "ce:") {
      explicitRaw += 11.0 * value * alignmentScale;
    } else if (prefix === "cw:") {
      weakRaw += 3.2 * value * alignmentScale;
    }
  }

  let explicitDelta = clamp(explicitRaw, -MAX_EXPLICIT_DELTA, MAX_EXPLICIT_DELTA);
  let weakDelta = clamp(weakRaw, -MAX_WEAK_DELTA, MAX_WEAK_DELTA);
  let delta = clamp(explicitDelta + weakDelta, -MAX_TOTAL_DELTA, MAX_TOTAL_DELTA);

  // Strict high-relevance guardrail: missing-abstract or excluded/front-matter
  // items can NEVER receive a positive boost.
  if (!hasAbstract || blocked) {
    explicitDelta = Math.min(0, explicitDelta);
    weakDelta = Math.min(0, weakDelta);
    delta = Math.min(0, delta);
  }

  return {
    delta: round2(delta),
    explicitDelta: round2(explicitDelta),
    weakDelta: round2(weakDelta),
  };
}

/**
 * Full explainable scoring against the live InterestProfileResponse.
 * Produces decomposed explicit/weak contributions, matched evidence terms
 * actually present in the candidate paper, source paper provenance, and
 * cross-discipline transfer flags.
 */
export function scoreCandidateWithProfile(
  candidate: InterestCandidate,
  profile: InterestProfileResponse,
): CandidateInterestScore {
  if (profile.summary.coldStart) {
    return {
      delta: 0,
      explicitDelta: 0,
      weakDelta: 0,
      reasons: [],
      primaryCluster: null,
    };
  }

  const hasAbstract = Boolean(candidate.abstract?.trim());
  const blocked =
    isFrontMatter(candidate.title) ||
    (candidate.aiScore !== null && candidate.aiScore <= 29);

  const features = getCachedFeatures(candidate.title, candidate.abstract);
  let explicitRaw = 0;
  let weakRaw = 0;
  const reasons: InterestExplanationReason[] = [];
  let primaryCluster: string | null = null;
  let topClusterScore = -Infinity;

  // 1. Concept-level matching (explicit + weak + mute)
  for (const entry of profile.entries) {
    if (!entry.conceptKey) continue;
    const exactHit = features.conceptMap.get(`${entry.facet}::${entry.conceptKey}`);
    const crossFacetHit = !exactHit
      ? features.anyFacetConceptMap.get(entry.conceptKey)
      : undefined;
    const customMatch =
      !exactHit && !crossFacetHit && !getConceptFamily(entry.conceptKey)
        ? matchesCustomConcept(entry.conceptKey, candidate.title, candidate.abstract)
        : null;

    if (!exactHit && !crossFacetHit && !customMatch) continue;
    const alignmentScale = exactHit || customMatch ? 1 : 0.4;
    const matchedTerm =
      exactHit?.matchedTerm ?? crossFacetHit?.matchedTerm ?? customMatch!;

    let entryExplicit = 0;
    let entryWeak = 0;

    if (entry.overrideAction === "mute") {
      entryExplicit = -10.5 * alignmentScale;
    } else {
      if (Math.abs(entry.explicitWeight) >= 0.05) {
        entryExplicit = 11.0 * Math.tanh(entry.explicitWeight * 0.95) * alignmentScale;
      }
      if (Math.abs(entry.weakWeight) >= 0.05) {
        entryWeak = 3.2 * Math.tanh(entry.weakWeight * 1.1) * alignmentScale;
      }
    }

    explicitRaw += entryExplicit;
    weakRaw += entryWeak;
    const contribution = round2(entryExplicit + entryWeak);
    if (Math.abs(contribution) < 0.25) continue;

    if (contribution > topClusterScore) {
      topClusterScore = contribution;
      primaryCluster = `${entry.facet}::${entry.conceptKey}`;
    }

    const sourceTitles = entry.sources.map((s) => s.subjectTitle).filter(Boolean);
    const crossDiscipline =
      contribution > 0 && isCrossDisciplineMatch(features.titleTokens, sourceTitles);

    reasons.push({
      interestKey: entry.key,
      facet: entry.facet,
      conceptKey: entry.conceptKey,
      conceptLabel: entry.conceptLabel || entry.conceptKey,
      ...(entry.conceptLabelEn ? { conceptLabelEn: entry.conceptLabelEn } : {}),
      contribution,
      strength: entry.strength,
      crossDiscipline,
      matchedTerms: [matchedTerm],
      sourcePapers: entry.sources.slice(0, 3).map((s) => ({
        signalId: s.signalId,
        paperId: s.paperId,
        radarItemId: s.radarItemId,
        title: s.subjectTitle,
        signalKind: s.signalKind,
        page: s.page,
      })),
    });
  }

  // 2. Pure facet-level structural preference
  for (const facet of INTEREST_FACETS) {
    const f = profile.facets[facet];
    if (Math.abs(f.effectiveWeight) < 0.1) continue;
    const richness = features.facetRichness[facet] ?? 0;
    if (richness <= 0) continue;
    const norm = Math.tanh(f.effectiveWeight / 2.2);
    const contrib = round2(2.4 * norm * richness * (norm > 0 ? 0.65 : 1));
    if (Math.abs(contrib) < 0.25) continue;
    explicitRaw += contrib;

    // Only include a pure facet reason if no concept reason for this facet already explains it
    if (!reasons.some((r) => r.facet === facet)) {
      const facetEntry = profile.entries.find(
        (e) => e.facet === facet && e.conceptKey === "",
      );
      reasons.push({
        interestKey: `${facet}::`,
        facet,
        conceptKey: "",
        conceptLabel: FACET_LABELS_ZH[facet],
        conceptLabelEn: FACET_LABELS_EN[facet],
        contribution: contrib,
        strength: facetEntry?.strength ?? "explicit",
        crossDiscipline: false,
        matchedTerms: [],
        sourcePapers: (facetEntry?.sources ?? []).slice(0, 2).map((s) => ({
          signalId: s.signalId,
          paperId: s.paperId,
          radarItemId: s.radarItemId,
          title: s.subjectTitle,
          signalKind: s.signalKind,
          page: s.page,
        })),
      });
    }
  }

  let explicitDelta = clamp(explicitRaw, -MAX_EXPLICIT_DELTA, MAX_EXPLICIT_DELTA);
  let weakDelta = clamp(weakRaw, -MAX_WEAK_DELTA, MAX_WEAK_DELTA);
  let delta = clamp(explicitDelta + weakDelta, -MAX_TOTAL_DELTA, MAX_TOTAL_DELTA);

  if (!hasAbstract || blocked) {
    explicitDelta = Math.min(0, explicitDelta);
    weakDelta = Math.min(0, weakDelta);
    delta = Math.min(0, delta);
  }

  reasons.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const filteredReasons =
    !hasAbstract || blocked
      ? reasons.filter((r) => r.contribution < 0).slice(0, 3)
      : reasons.slice(0, 3);

  return {
    delta: round2(delta),
    explicitDelta: round2(explicitDelta),
    weakDelta: round2(weakDelta),
    reasons: filteredReasons,
    primaryCluster,
  };
}

function buildSummaryCopy(
  score: CandidateInterestScore,
  profile: InterestProfileResponse,
): { summaryZh: string; summaryEn: string; mode: InterestExplanation["mode"] } {
  if (profile.summary.coldStart) {
    return {
      mode: profile.settings.learningPaused ? "paused" : "cold_start",
      summaryZh: profile.settings.learningPaused
        ? "兴趣学习已暂停，当前按基线相关性与刊会排序"
        : "冷启动保底：当前按方向量规与刊会相关性排序",
      summaryEn: profile.settings.learningPaused
        ? "Interest learning is paused; showing baseline relevance and venue order"
        : "Cold-start baseline: ranked by direction rubric and venue relevance",
    };
  }

  const mode: InterestExplanation["mode"] = profile.settings.learningPaused
    ? "paused"
    : "personalized";

  const top = score.reasons[0];
  if (!top || Math.abs(score.delta) < 0.25) {
    return {
      mode,
      summaryZh: profile.settings.learningPaused
        ? "学习已暂停；此篇未命中细粒度兴趣调整，按基线排序"
        : "未触发细粒度兴趣加权，保留基线相关性排序",
      summaryEn: profile.settings.learningPaused
        ? "Learning paused; no granular interest adjustment on this paper"
        : "No granular interest adjustment; preserving baseline relevance order",
    };
  }

  const facetZh = FACET_LABELS_ZH[top.facet];
  const facetEn = FACET_LABELS_EN[top.facet];
  const hasSpecificConcept = Boolean(top.conceptKey);
  const labelZh = top.conceptLabel || facetZh;
  const labelEn = top.conceptLabelEn || top.conceptLabel || facetEn;
  const topicZh =
    hasSpecificConcept && labelZh !== facetZh
      ? `${facetZh} · ${labelZh}`
      : facetZh;
  const topicEn =
    hasSpecificConcept && labelEn !== facetEn
      ? `${facetEn} · ${labelEn}`
      : facetEn;
  const evidence = top.matchedTerms[0];
  const sourceTitle = top.sourcePapers[0]?.title;
  const pausePrefixZh = profile.settings.learningPaused ? "（学习已暂停，沿用已有偏好）" : "";
  const pausePrefixEn = profile.settings.learningPaused
    ? "(Learning paused; using saved profile) "
    : "";

  if (score.delta < 0) {
    return {
      mode,
      summaryZh: `${pausePrefixZh}已按纠偏/少看偏好降低排序：${topicZh}${evidence ? `（命中：${evidence}）` : ""}`,
      summaryEn: `${pausePrefixEn}Downranked per your preference: ${topicEn}${evidence ? ` (matched: ${evidence})` : ""}`,
    };
  }

  if (top.crossDiscipline) {
    return {
      mode,
      summaryZh: `${pausePrefixZh}跨领域方法契合：匹配你关注的「${topicZh}」${evidence ? `（原文：${evidence}）` : ""}${sourceTitle ? `，源自《${sourceTitle.slice(0, 36)}${sourceTitle.length > 36 ? "…" : ""}》` : ""}`,
      summaryEn: `${pausePrefixEn}Cross-discipline fit: matches your ${topicEn} interest${evidence ? ` (evidence: ${evidence})` : ""}`,
    };
  }

  const strengthZh = top.strength === "weak" ? "近期阅读信号" : "明确兴趣";
  const strengthEn = top.strength === "weak" ? "recent reading signal" : "explicit interest";
  return {
    mode,
    summaryZh: `${pausePrefixZh}命中${strengthZh}「${topicZh}」${evidence ? `（${evidence}）` : ""}`,
    summaryEn: `${pausePrefixEn}Matches ${strengthEn} in ${topicEn}${evidence ? ` (${evidence})` : ""}`,
  };
}

/**
 * Generates batch verifiable explanations for a set of radar items (and any
 * user-expressed interest signals already attached to those items).
 */
export function explainRadarItems(
  repo: Repository,
  ids: readonly string[],
  now = Date.now(),
  source: "library" | "radar" = "radar",
): InterestExplainBatchResponse {
  const profile = getInterestProfile(repo, now);
  const uniqueIds = [...new Set(ids.filter(Boolean))].slice(0, 50);
  const items: Record<string, InterestExplanation> = {};
  if (uniqueIds.length === 0) {
    return { settings: profile.settings, items };
  }

  const candidates = source === "library"
    ? repo.db.select({
        id: papers.id, title: papers.title, abstract: papers.abstract,
        publishedAt: papers.publishedAt, matchedDirectionIds: papers.directionIds,
        radarItemId: papers.radarItemId,
      }).from(papers).where(inArray(papers.id, uniqueIds)).all()
        .map((paper) => ({ ...paper, paperId: paper.id, aiScore: null }))
    : repo.db.select({
        id: radarItems.id, title: radarItems.title, abstract: radarItems.abstract,
        aiScore: radarItems.aiScore, venueId: radarItems.venueId,
        publishedAt: radarItems.publishedAt, matchedDirectionIds: radarItems.matchedDirectionIds,
        paperId: papers.id, radarItemId: radarItems.id,
      }).from(radarItems).leftJoin(papers, eq(papers.radarItemId, radarItems.id))
        .where(inArray(radarItems.id, uniqueIds)).all();

  for (const row of candidates) {
    const { paperId, radarItemId } = row;
    const score = scoreCandidateWithProfile(row, profile);
    const copy = buildSummaryCopy(score, profile);
    const paperSignals = getPaperInterestSignals(repo, paperId ?? undefined, radarItemId ?? undefined);

    items[row.id] = {
      radarItemId,
      paperId,
      delta: score.delta,
      explicitDelta: score.explicitDelta,
      weakDelta: score.weakDelta,
      mode: copy.mode,
      summaryZh: copy.summaryZh,
      summaryEn: copy.summaryEn,
      reasons: score.reasons,
      paperSignals,
    };
  }

  return { settings: profile.settings, items };
}

export type RankedInterestCandidate<T extends InterestCandidate> = {
  item: T;
  baseScore: number;
  interestDelta: number;
  explicitDelta: number;
  weakDelta: number;
  diversityPenalty: number;
  finalScore: number;
  curatedEligible: boolean;
  reasons: InterestExplanationReason[];
};

/**
 * Pure, deterministic, diversity-aware reranker over a candidate set.
 * Preserves:
 * - Cold-start baseline order when profile is empty
 * - Strict no-abstract / excluded guardrails (never promotes <= 49 no-abstract or <= 29 excluded)
 * - Cross-discipline method-fit elevation (baseScore >= 50 + abstract + strong explicit match)
 * - Bounded cluster/venue diversity penalty so one cluster never crowds out other active facets/venues
 */
export function rerankCandidatesWithInterests<T extends InterestCandidate>(
  candidates: readonly T[],
  profile: InterestProfileResponse,
  options: { curatedThreshold?: number; diversityWindow?: number } = {},
): RankedInterestCandidate<T>[] {
  const threshold = options.curatedThreshold ?? 65;
  const scored = candidates.map((item, originalIndex) => {
    const baseScore = item.aiScore ?? 0;
    const interest = scoreCandidateWithProfile(item, profile);
    const hasAbstract = Boolean(item.abstract?.trim());
    const rawScore = baseScore + interest.delta;
    const curatedEligible =
      (baseScore >= threshold && !(interest.delta <= -6 && rawScore < threshold)) ||
      (hasAbstract &&
        baseScore >= 50 &&
        interest.explicitDelta >= 6.5 &&
        rawScore >= threshold);
    const directionKey = item.matchedDirectionIds?.[0] ?? "";
    const clusterKey = interest.primaryCluster
      ? `${interest.primaryCluster}|${directionKey}`
      : directionKey || item.venueId || null;

    return {
      item,
      originalIndex,
      baseScore,
      interestDelta: interest.delta,
      explicitDelta: interest.explicitDelta,
      weakDelta: interest.weakDelta,
      rawScore,
      curatedEligible,
      reasons: interest.reasons,
      clusterKey,
      venueKey: item.venueId ?? null,
    };
  });

  if (profile.summary.coldStart) {
    return scored
      .sort(
        (a, b) =>
          b.baseScore - a.baseScore ||
          (b.item.publishedAt ?? "").localeCompare(a.item.publishedAt ?? "") ||
          a.originalIndex - b.originalIndex,
      )
      .map((s) => ({
        item: s.item,
        baseScore: s.baseScore,
        interestDelta: 0,
        explicitDelta: 0,
        weakDelta: 0,
        diversityPenalty: 0,
        finalScore: s.baseScore,
        curatedEligible: s.baseScore >= threshold,
        reasons: [],
      }));
  }

  // Greedy MMR-lite diversity pass: keeps top relevance intact while dampening
  // excessive clustering (>2 items from the exact same concept/direction/venue)
  const remaining = [...scored];
  const selected: RankedInterestCandidate<T>[] = [];
  const clusterCounts = new Map<string, number>();
  const venueCounts = new Map<string, number>();
  const distinctVenues = new Set(scored.map((s) => s.venueKey).filter(Boolean)).size;
  const distinctClusters = new Set(scored.map((s) => s.clusterKey).filter(Boolean)).size;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestEffective = -Infinity;
    let bestPenalty = 0;

    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i]!;
      let penalty = 0;
      if (distinctClusters >= 2 && c.clusterKey) {
        const seen = clusterCounts.get(c.clusterKey) ?? 0;
        if (seen >= 2) penalty += 2.5 * (seen - 1);
      }
      if (distinctVenues >= 3 && c.venueKey) {
        const vSeen = venueCounts.get(c.venueKey) ?? 0;
        if (vSeen >= 3) penalty += 1.5 * (vSeen - 2);
      }
      const effective = c.rawScore - penalty;
      if (
        effective > bestEffective ||
        (effective === bestEffective && c.rawScore > remaining[bestIdx]!.rawScore) ||
        (effective === bestEffective &&
          c.rawScore === remaining[bestIdx]!.rawScore &&
          c.originalIndex < remaining[bestIdx]!.originalIndex)
      ) {
        bestIdx = i;
        bestEffective = effective;
        bestPenalty = penalty;
      }
    }

    const picked = remaining.splice(bestIdx, 1)[0]!;
    if (picked.clusterKey) {
      clusterCounts.set(picked.clusterKey, (clusterCounts.get(picked.clusterKey) ?? 0) + 1);
    }
    if (picked.venueKey) {
      venueCounts.set(picked.venueKey, (venueCounts.get(picked.venueKey) ?? 0) + 1);
    }
    selected.push({
      item: picked.item,
      baseScore: picked.baseScore,
      interestDelta: picked.interestDelta,
      explicitDelta: picked.explicitDelta,
      weakDelta: picked.weakDelta,
      diversityPenalty: round2(bestPenalty),
      finalScore: round2(bestEffective),
      curatedEligible: picked.curatedEligible,
      reasons: picked.reasons,
    });
  }

  return selected;
}

/**
 * Helper to check if a single candidate qualifies for cross-discipline
 * curated elevation under a frozen snapshot.
 */
export function isCrossDisciplineCuratedMatch(
  candidate: Pick<InterestCandidate, "title" | "abstract" | "aiScore">,
  baseScore: number,
  frozen: readonly FrozenInterestTuple[],
  threshold = 65,
): boolean {
  if (frozen.length === 0 || baseScore < 50 || !candidate.abstract?.trim()) {
    return false;
  }
  const scored = scoreCandidateFromFrozen(candidate, frozen);
  return scored.explicitDelta >= 6.5 && baseScore + scored.delta >= threshold;
}
