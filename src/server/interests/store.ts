import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Repository } from "../db";
import { annotationToken } from "@/shared/pdf-access";
import {
  EXPLICIT_SIGNAL_KINDS,
  INTEREST_FACETS,
  TEMPORARY_SESSION_HEADER,
  type InterestAnchorKind,
  type InterestFacet,
  type InterestManualCreateInput,
  type InterestOverrideAction,
  type InterestPatchInput,
  type InterestProfileEntry,
  type InterestProfileResponse,
  type InterestRestoreInput,
  type InterestSettings,
  type InterestSignalInput,
  type InterestSignalKind,
  type InterestSignalReceipt,
  type InterestSourceEvidence,
  type InterestSourceSurface,
  type InterestStrength,
} from "@/shared/interests";
import {
  extractPaperInterestFeatures,
  extractSafeHintConcepts,
  getConceptFamily,
  inferFacetFromContext,
  normalizeConceptKey,
  sanitizeConceptInput,
} from "./concepts";

const DAY_MS = 86_400_000;
const UNDO_WINDOW_MS = 6_000;
export const MAX_WEAK_PER_PAPER = 0.45;
const MIN_VIEW_DWELL_MS = 4_000;
const MAX_SUBJECT_TITLE_CHARS = 240;

type SettingsRow = {
  learning_paused: number;
  paused_at: number | null;
  resumed_at: number | null;
  learning_epoch: number;
  updated_at: string;
};

type SignalRow = {
  id: string;
  dedupe_key: string;
  paper_id: string | null;
  radar_item_id: string | null;
  subject_title: string;
  signal_kind: InterestSignalKind;
  strength: InterestStrength;
  polarity: -1 | 1;
  facet: InterestFacet;
  concept_key: string;
  concept_label: string;
  direction_ids_json: string;
  venue_id: string | null;
  attachment_token: string | null;
  page: number | null;
  anchor_id: string | null;
  anchor_kind: InterestAnchorKind | null;
  source_surface: InterestSourceSurface;
  base_weight: number;
  event_count: number;
  occurred_at: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

type OverrideRow = {
  id: string;
  facet: InterestFacet;
  concept_key: string;
  concept_label: string;
  action: InterestOverrideAction;
  weight_delta: number;
  note: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

type SubjectInfo = {
  paperId: string | null;
  radarItemId: string | null;
  radarTriageStatus: string | null;
  title: string;
  abstract: string | null;
  directionIds: string[];
  venueId: string | null;
  currentAttachment: string | undefined;
};

/**
 * Extracts a non-empty temporary exploration session ID from the shared
 * `X-Folio-Temporary-Session` HTTP header (used by Track C and DeskProvider).
 */
export function readTemporarySessionHeader(
  request?: Request | null,
): string | undefined {
  const raw = request?.headers.get(TEMPORARY_SESSION_HEADER)?.trim();
  if (!raw) return undefined;
  return raw.slice(0, 128);
}

export function getInterestSettings(repo: Repository): InterestSettings {
  const row = repo.client
    .prepare(
      "SELECT learning_paused, paused_at, resumed_at, learning_epoch, updated_at FROM interest_settings WHERE id = 1",
    )
    .get() as SettingsRow | undefined;
  if (!row) {
    return {
      learningPaused: false,
      pausedAt: null,
      resumedAt: null,
      learningEpoch: 1,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    learningPaused: Boolean(row.learning_paused),
    pausedAt: row.paused_at,
    resumedAt: row.resumed_at,
    learningEpoch: row.learning_epoch,
    updatedAt: row.updated_at,
  };
}

export function updateInterestSettings(
  repo: Repository,
  patch: { learningPaused: boolean },
  now = Date.now(),
): InterestSettings {
  return repo.client
    .transaction(() => {
      const current = getInterestSettings(repo);
      if (current.learningPaused === patch.learningPaused) return current;
      const iso = new Date(now).toISOString();
      const nextEpoch = current.learningEpoch + 1;
      const nextPausedAt = patch.learningPaused ? now : current.pausedAt;
      const nextResumedAt = patch.learningPaused ? current.resumedAt : now;
      repo.client
        .prepare(
          `UPDATE interest_settings
           SET learning_paused = ?, paused_at = ?, resumed_at = ?, learning_epoch = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(
          Number(patch.learningPaused),
          nextPausedAt,
          nextResumedAt,
          nextEpoch,
          iso,
        );
      return {
        learningPaused: patch.learningPaused,
        pausedAt: nextPausedAt,
        resumedAt: nextResumedAt,
        learningEpoch: nextEpoch,
        updatedAt: iso,
      };
    })
    .immediate();
}

function resolveSubject(
  repo: Repository,
  paperId?: string,
  radarItemId?: string,
): SubjectInfo | null {
  let paper = paperId ? repo.getPaper(paperId) : undefined;
  let radar = radarItemId ? repo.getRadar(radarItemId) : undefined;
  if (!paper && radar) {
    const linked = repo.client
      .prepare("SELECT id FROM papers WHERE radar_item_id = ?")
      .pluck()
      .get(radar.id) as string | undefined;
    if (linked) paper = repo.getPaper(linked);
  }
  if (!radar && paper?.radarItemId) {
    radar = repo.getRadar(paper.radarItemId);
  }
  if (!paper && !radar) return null;

  const title = (paper?.title ?? radar?.title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SUBJECT_TITLE_CHARS);
  const abstract = paper?.abstract ?? radar?.abstract ?? null;
  const directionIds = paper?.directionIds.length
    ? paper.directionIds
    : (radar?.matchedDirectionIds ?? []);
  const venueId =
    (typeof paper?.metadata.venueId === "string" ? paper.metadata.venueId : null) ??
    radar?.venueId ??
    null;

  return {
    paperId: paper?.id ?? null,
    radarItemId: radar?.id ?? paper?.radarItemId ?? null,
    radarTriageStatus: radar?.triageStatus ?? null,
    title,
    abstract,
    directionIds,
    venueId,
    currentAttachment: paper ? annotationToken(paper) : undefined,
  };
}

function signalBaseWeight(
  kind: InterestSignalKind,
  input: Pick<InterestSignalInput, "importance" | "revisitCount" | "dwellMs">,
): { weight: number; polarity: -1 | 1; strength: InterestStrength } {
  const strength: InterestStrength = EXPLICIT_SIGNAL_KINDS.has(kind)
    ? "explicit"
    : "weak";
  switch (kind) {
    case "save_reason":
      return { weight: 1.0, polarity: 1, strength };
    case "save_paper":
      return {
        weight: input.importance === 3 ? 0.7 : input.importance === 1 ? 0.32 : 0.45,
        polarity: 1,
        strength,
      };
    case "dismiss_paper":
      return { weight: 0.65, polarity: -1, strength };
    case "desk_collect":
      return { weight: 0.6, polarity: 1, strength };
    case "manual_boost":
      return { weight: 1.2, polarity: 1, strength };
    case "manual_mute":
      return { weight: 1.35, polarity: -1, strength };
    case "passage_select":
      return { weight: 0.26, polarity: 1, strength };
    case "figure_zoom":
      return { weight: 0.22, polarity: 1, strength };
    case "formula_revisit": {
      const repeated = (input.revisitCount ?? 1) >= 2 || (input.dwellMs ?? 0) >= 4_000;
      return { weight: repeated ? 0.28 : 0.14, polarity: 1, strength };
    }
    case "view_dwell":
      return { weight: 0.12, polarity: 1, strength };
  }
}

export function computeSignalDecay(
  signalKind: InterestSignalKind,
  strength: InterestStrength,
  occurredAt: number,
  now = Date.now(),
): number {
  if (signalKind === "manual_boost" || signalKind === "manual_mute") return 1;
  const ageDays = Math.max(0, (now - occurredAt) / DAY_MS);
  if (strength === "explicit") {
    return ageDays <= 14 ? 1 : Math.pow(2, -(ageDays - 14) / 45);
  }
  if (ageDays > 60) return 0;
  return ageDays <= 3 ? 1 : Math.pow(2, -(ageDays - 3) / 14);
}

function repeatSaturation(eventCount: number): number {
  return 1 + 0.25 * Math.min(3, Math.log2(Math.max(1, eventCount)));
}

function purgeExpiredSoftDeletes(repo: Repository, now: number) {
  const cutoff = new Date(now - UNDO_WINDOW_MS).toISOString();
  repo.client
    .prepare("DELETE FROM interest_signals WHERE deleted_at IS NOT NULL AND deleted_at < ?")
    .run(cutoff);
  repo.client
    .prepare("DELETE FROM interest_overrides WHERE deleted_at IS NOT NULL AND deleted_at < ?")
    .run(cutoff);
}

/**
 * Unified signal ingestion entry point for A / B / C / D.
 *
 * Enforces:
 * 1. Temporary exploration isolation (`temporarySessionId` -> zero persistence)
 * 2. Learning pause & delayed/stale event protection (`learningPaused`, `resumedAt`, `learningEpoch`)
 * 3. Attachment generation verification (ABA-safe via `annotationToken`)
 * 4. Strict privacy minimization (zero raw passage/note persistence)
 * 5. Deduplication + sublinear repeat counting
 */
export function recordInterestSignal(
  repo: Repository,
  input: InterestSignalInput,
  now = Date.now(),
): InterestSignalReceipt {
  const settings = getInterestSettings(repo);
  const ignored = (
    reason: NonNullable<InterestSignalReceipt["ignoredReason"]>,
  ): InterestSignalReceipt => ({
    ok: true,
    recorded: false,
    ignoredReason: reason,
    signalIds: [],
    learningPaused: settings.learningPaused,
    learningEpoch: settings.learningEpoch,
  });

  // 1. Temporary exploration NEVER writes long-term interest.
  if (input.temporarySessionId && input.temporarySessionId.trim().length > 0) {
    return ignored("temporary_session");
  }

  // 2. Learning pause & stale/delayed event guards.
  if (settings.learningPaused) {
    return ignored("learning_paused");
  }
  if (
    input.learningEpoch !== undefined &&
    input.learningEpoch < settings.learningEpoch
  ) {
    return ignored("stale_epoch");
  }
  const occurredAt =
    input.occurredAt !== undefined
      ? Math.min(input.occurredAt, now + 60_000)
      : now;
  if (settings.resumedAt !== null && occurredAt < settings.resumedAt) {
    return ignored("stale_before_resume");
  }

  // 3. Weak behavioral thresholds.
  if (
    input.signalKind === "view_dwell" &&
    (input.view === "overview" || (input.dwellMs ?? 0) < MIN_VIEW_DWELL_MS)
  ) {
    return ignored("below_threshold");
  }

  // 4. Resolve & verify subject + attachment generation.
  const subject = resolveSubject(repo, input.paperId, input.radarItemId);
  const isManual =
    input.signalKind === "manual_boost" || input.signalKind === "manual_mute";
  if (!subject && !isManual) {
    return ignored("missing_subject");
  }

  let verifiedAttachment: string | null = null;
  if (input.attachment) {
    if (
      !subject?.paperId ||
      !subject.currentAttachment ||
      input.attachment !== subject.currentAttachment
    ) {
      return ignored("stale_attachment");
    }
    verifiedAttachment = subject.currentAttachment;
  }

  // 4b. Verify committed DB state for explicit business actions so failed,
  // rolled-back, or already-undone writes never leave orphaned interest rows.
  if (input.signalKind === "save_paper") {
    const saved = Boolean(subject?.paperId) || subject?.radarTriageStatus === "saved";
    if (!saved) return ignored("unconfirmed_write");
  } else if (input.signalKind === "dismiss_paper") {
    if (subject?.radarTriageStatus !== "dismissed") {
      return ignored("unconfirmed_write");
    }
  } else if (input.signalKind === "desk_collect") {
    const hasDesk = repo.client
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='desk_entries'")
      .get();
    if (hasDesk) {
      const confirmed = input.anchorId
        ? repo.client
            .prepare("SELECT 1 FROM desk_entries WHERE id = ? AND removed = 0")
            .get(input.anchorId)
        : repo.client
            .prepare(
              `SELECT 1 FROM desk_entries
               WHERE removed = 0
                 AND ((? IS NOT NULL AND paper_id = ?) OR (? IS NOT NULL AND radar_id = ?))
               LIMIT 1`,
            )
            .get(
              subject?.paperId ?? null,
              subject?.paperId ?? null,
              subject?.radarItemId ?? null,
              subject?.radarItemId ?? null,
            );
      if (!confirmed) return ignored("unconfirmed_write");
    }
  }

  const { weight: baseWeight, polarity, strength } = signalBaseWeight(
    input.signalKind,
    input,
  );
  const surface: InterestSourceSurface =
    input.sourceSurface ??
    (input.signalKind === "desk_collect"
      ? "desk"
      : input.signalKind === "figure_zoom" ||
          input.signalKind === "formula_revisit" ||
          input.signalKind === "passage_select"
        ? "reader"
        : "triage");

  const inferredFacet = inferFacetFromContext({
    facets: input.facets,
    view: input.view,
    kind: input.kind,
    hintText: input.hintText,
  });

  // Extract privacy-safe concepts (NEVER persist hintText raw!).
  const explicitConcepts: Array<{
    conceptKey: string;
    conceptLabel: string;
    facet: InterestFacet;
  }> = [];
  for (const rawConcept of input.concepts ?? []) {
    const clean = sanitizeConceptInput(rawConcept, inferredFacet);
    if (!clean) continue;
    if (input.signalKind === "save_reason" && !input.facets?.length) {
      // A typed concept can be the only reason. Prefer its known dimension
      // over the generic paper fallback unless the reader chose a dimension.
      clean.facet = getConceptFamily(clean.conceptKey)?.facet ?? inferredFacet;
    }
    explicitConcepts.push(clean);
  }

  const safeHintConcepts = extractSafeHintConcepts(input.hintText, inferredFacet);
  const paperFeatures = subject
    ? extractPaperInterestFeatures(subject.title, subject.abstract)
    : null;

  // Determine the facet+concept rows to record.
  const targets: Array<{
    facet: InterestFacet;
    conceptKey: string;
    conceptLabel: string;
    weightScale: number;
  }> = [];
  const seenTarget = new Set<string>();
  const addTarget = (
    facet: InterestFacet,
    conceptKey: string,
    conceptLabel: string,
    weightScale = 1,
  ) => {
    const k = `${facet}::${conceptKey}`;
    if (seenTarget.has(k)) return;
    seenTarget.add(k);
    targets.push({ facet, conceptKey, conceptLabel, weightScale });
  };

  if (input.signalKind === "save_reason") {
    const chosenFacets = input.facets ?? [];
    for (const facet of chosenFacets) {
      // One record per explicitly selected facet, enriched with the paper's top
      // canonical concept in that facet when available.
      const topHit = (paperFeatures?.concepts ?? []).find(
        (c) => c.facet === facet && c.isCanonical,
      );
      if (topHit) {
        addTarget(facet, topHit.conceptKey, topHit.conceptLabel, 1);
      } else {
        addTarget(facet, "", "", 1);
      }
    }
    for (const concept of explicitConcepts) {
      addTarget(concept.facet, concept.conceptKey, concept.conceptLabel, 1.05);
    }
    // Special case: save_reason with empty facets & empty concepts clears prior save_reason for this subject!
    if (targets.length === 0 && subject) {
      repo.client
        .transaction(() => {
          repo.client
            .prepare(
              `DELETE FROM interest_signals
               WHERE signal_kind = 'save_reason'
                 AND ((paper_id IS NOT NULL AND paper_id = ?)
                   OR (radar_item_id IS NOT NULL AND radar_item_id = ?))`,
            )
            .run(subject.paperId, subject.radarItemId);
        })
        .immediate();
      return {
        ok: true,
        recorded: true,
        signalIds: [],
        learningPaused: settings.learningPaused,
        learningEpoch: settings.learningEpoch,
      };
    }
  } else if (
    input.signalKind === "save_paper" ||
    input.signalKind === "dismiss_paper"
  ) {
    // Strictly one record per save/dismiss action on a subject.
    const chosenFacet = input.facets?.[0];
    const paperCanonical = (paperFeatures?.concepts ?? []).filter((c) => c.isCanonical);
    const matched = chosenFacet
      ? paperCanonical.find((c) => c.facet === chosenFacet)
      : paperCanonical[0];
    if (matched) {
      addTarget(chosenFacet ?? matched.facet, matched.conceptKey, matched.conceptLabel, 0.9);
    } else {
      addTarget(chosenFacet ?? inferredFacet, "", "", 0.85);
    }
  } else {
    // desk_collect, figure_zoom, formula_revisit, passage_select, view_dwell, manual:
    // strictly one record per interaction / anchor.
    const primaryExplicit = explicitConcepts[0];
    const primaryHint = safeHintConcepts[0];
    if (primaryExplicit) {
      addTarget(
        primaryExplicit.facet,
        primaryExplicit.conceptKey,
        primaryExplicit.conceptLabel,
        1,
      );
    } else if (primaryHint) {
      addTarget(primaryHint.facet, primaryHint.conceptKey, primaryHint.conceptLabel, 0.95);
    } else if (paperFeatures) {
      const facetHit = paperFeatures.concepts.find(
        (c) => c.facet === inferredFacet && c.isCanonical,
      );
      if (facetHit) {
        addTarget(inferredFacet, facetHit.conceptKey, facetHit.conceptLabel, 0.85);
      } else {
        addTarget(inferredFacet, "", "", 0.75);
      }
    } else if (isManual) {
      addTarget(inferredFacet, "", "", 1);
    }
  }

  if (targets.length === 0) {
    return ignored("privacy_empty");
  }

  const subjectKey = subject?.paperId ?? subject?.radarItemId ?? "manual";
  const anchorScope = input.anchorId ?? (input.page ? `p${input.page}` : "");
  const iso = new Date(now).toISOString();

  const signalIds = repo.client
    .transaction(() => {
      purgeExpiredSoftDeletes(repo, now);

      // For save_reason, replace previous save_reason signals on the same paper cleanly
      if (input.signalKind === "save_reason" && subject) {
        repo.client
          .prepare(
            `DELETE FROM interest_signals
             WHERE signal_kind = 'save_reason'
               AND ((paper_id IS NOT NULL AND paper_id = ?)
                 OR (radar_item_id IS NOT NULL AND radar_item_id = ?))`,
          )
          .run(subject.paperId, subject.radarItemId);
      }

      const ids: string[] = [];
      const findExisting = repo.client.prepare(
        "SELECT id, event_count, base_weight FROM interest_signals WHERE dedupe_key = ? AND deleted_at IS NULL",
      );
      const updateExisting = repo.client.prepare(
        `UPDATE interest_signals
         SET event_count = ?, base_weight = ?, occurred_at = ?, updated_at = ?,
             attachment_token = coalesce(?, attachment_token),
             page = coalesce(?, page),
             subject_title = CASE WHEN ? <> '' THEN ? ELSE subject_title END
         WHERE id = ?`,
      );
      const insertSignal = repo.client.prepare(
        `INSERT INTO interest_signals (
          id, dedupe_key, paper_id, radar_item_id, subject_title,
          signal_kind, strength, polarity, facet, concept_key, concept_label,
          direction_ids_json, venue_id, attachment_token, page, anchor_id,
          anchor_kind, source_surface, base_weight, event_count, occurred_at,
          created_at, updated_at, deleted_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
      );

      for (const target of targets) {
        // Explicit single-action dedupe keys stay anchored to the action + subject
        // (and anchorId for desk_collect, or facet+concept for save_reason) so a
        // business route hook + client event for the same action collapses into 1 row.
        const dedupeKey =
          input.signalKind === "save_paper" || input.signalKind === "dismiss_paper"
            ? ["explicit", input.signalKind, subjectKey].join("|")
            : input.signalKind === "desk_collect"
              ? ["explicit", "desk_collect", subjectKey, anchorScope].join("|")
              : [
                  strength,
                  input.signalKind,
                  subjectKey,
                  target.facet,
                  target.conceptKey,
                  strength === "weak" ? anchorScope : "",
                ].join("|");

        const existing = findExisting.get(dedupeKey) as
          | { id: string; event_count: number; base_weight: number }
          | undefined;
        const computedWeight = Math.round(baseWeight * target.weightScale * 1000) / 1000;

        if (existing) {
          // Explicit one-shot writes are idempotent (never double-counted);
          // weak revisits increment event_count with sublinear saturation.
          const nextCount =
            strength === "explicit"
              ? 1
              : input.signalKind === "formula_revisit" && input.revisitCount
                ? Math.max(existing.event_count + 1, input.revisitCount)
                : existing.event_count + 1;
          const nextWeight =
            input.signalKind === "save_paper"
              ? computedWeight
              : Math.max(existing.base_weight, computedWeight);
          updateExisting.run(
            nextCount,
            nextWeight,
            occurredAt,
            iso,
            verifiedAttachment,
            input.page ?? null,
            subject?.title ?? "",
            subject?.title ?? "",
            existing.id,
          );
          ids.push(existing.id);
        } else {
          const id = randomUUID();
          insertSignal.run(
            id,
            dedupeKey,
            subject?.paperId ?? null,
            subject?.radarItemId ?? null,
            subject?.title ?? "",
            input.signalKind,
            strength,
            polarity,
            target.facet,
            target.conceptKey,
            target.conceptLabel,
            JSON.stringify(subject?.directionIds ?? []),
            subject?.venueId ?? null,
            verifiedAttachment,
            input.page ?? null,
            input.anchorId ?? null,
            input.kind ?? (subject ? "paper" : null),
            surface,
            computedWeight,
            input.revisitCount ?? 1,
            occurredAt,
            iso,
            iso,
          );
          ids.push(id);
        }
      }
      return ids;
    })
    .immediate();

  return {
    ok: true,
    recorded: signalIds.length > 0,
    signalIds,
    learningPaused: settings.learningPaused,
    learningEpoch: settings.learningEpoch,
  };
}

/**
 * Triage action hook — NEVER throws and NEVER blocks saving/snoozing/restoring papers.
 * - `snooze`: NEVER records negative feedback; removes any prior `dismiss_paper` trace.
 * - `restore` / undo: removes derived triage signals for that radar item & undone paper.
 * - `save`: removes prior `dismiss_paper`; records `save_paper` (+ optional `save_reason`) unless paused/temporary.
 * - `dismiss`: removes prior `save_paper`/`save_reason`; records `dismiss_paper` unless paused/temporary.
 */
export function recordTriageInterest(
  repo: Repository,
  params: {
    radarItemId: string;
    paperId?: string;
    undoPaperId?: string;
    action: "save" | "save_and_queue_pdf" | "dismiss" | "snooze" | "restore";
    importance?: 1 | 2 | 3;
    interestFacets?: InterestFacet[];
    interestConcepts?: string[];
    temporarySessionId?: string;
  },
  now = Date.now(),
) {
  if (params.temporarySessionId?.trim()) return;
  try {
    const clearByKinds = (kinds: InterestSignalKind[]) => {
      const list = JSON.stringify(kinds);
      repo.client
        .prepare(
          `DELETE FROM interest_signals
           WHERE signal_kind IN (SELECT value FROM json_each(?))
             AND (radar_item_id = ? OR (? IS NOT NULL AND paper_id = ?))`,
        )
        .run(
          list,
          params.radarItemId,
          params.undoPaperId ?? params.paperId ?? null,
          params.undoPaperId ?? params.paperId ?? null,
        );
    };

    if (params.action === "snooze") {
      // Snooze is strictly non-negative feedback! Clear any previous dismissal.
      clearByKinds(["dismiss_paper"]);
      return;
    }

    if (params.action === "restore") {
      clearByKinds(["save_paper", "save_reason", "dismiss_paper"]);
      if (params.undoPaperId) {
        repo.client
          .prepare("DELETE FROM interest_signals WHERE paper_id = ?")
          .run(params.undoPaperId);
      }
      return;
    }

    if (params.action === "dismiss") {
      clearByKinds(["save_paper", "save_reason"]);
      recordInterestSignal(
        repo,
        {
          signalKind: "dismiss_paper",
          radarItemId: params.radarItemId,
          paperId: params.paperId,
          facets: params.interestFacets,
          concepts: params.interestConcepts,
          sourceSurface: "triage",
          temporarySessionId: params.temporarySessionId,
          occurredAt: now,
        },
        now,
      );
      return;
    }

    // save / save_and_queue_pdf
    clearByKinds(["dismiss_paper"]);
    recordInterestSignal(
      repo,
      {
        signalKind: "save_paper",
        radarItemId: params.radarItemId,
        paperId: params.paperId,
        importance: params.importance,
        sourceSurface: "triage",
        temporarySessionId: params.temporarySessionId,
        occurredAt: now,
      },
      now,
    );
    if (params.interestFacets?.length || params.interestConcepts?.length) {
      recordInterestSignal(
        repo,
        {
          signalKind: "save_reason",
          radarItemId: params.radarItemId,
          paperId: params.paperId,
          facets: params.interestFacets,
          concepts: params.interestConcepts,
          sourceSurface: "triage",
          temporarySessionId: params.temporarySessionId,
          occurredAt: now,
        },
        now,
      );
    }
  } catch {
    // Interest hooks must never disrupt core library triage mutations.
  }
}

export function recordDeskInterest(
  repo: Repository,
  params: {
    deskEntryId: string;
    paperId?: string | null;
    radarItemId?: string | null;
    attachment?: string;
    page?: number;
    anchorKind?: InterestAnchorKind;
    temporarySessionId?: string;
  },
  now = Date.now(),
) {
  try {
    recordInterestSignal(
      repo,
      {
        signalKind: "desk_collect",
        paperId: params.paperId ?? undefined,
        radarItemId: params.radarItemId ?? undefined,
        anchorId: params.deskEntryId,
        attachment: params.attachment,
        page: params.page,
        kind: params.anchorKind ?? "paper",
        sourceSurface: "desk",
        temporarySessionId: params.temporarySessionId,
        occurredAt: now,
      },
      now,
    );
  } catch {
    // Never disrupt desk mutations.
  }
}

export function cleanupPaperInterestSignals(
  repo: Repository,
  paperId: string,
  radarItemId?: string | null,
) {
  try {
    repo.client
      .prepare("DELETE FROM interest_signals WHERE paper_id = ?")
      .run(paperId);
    if (radarItemId) {
      repo.client
        .prepare(
          `DELETE FROM interest_signals
           WHERE radar_item_id = ?
             AND signal_kind IN ('save_paper', 'save_reason', 'desk_collect')`,
        )
        .run(radarItemId);
    }
  } catch {
    // Cleanup is best-effort inside delete transaction.
  }
}

export function pruneStaleAttachmentSignals(repo: Repository, paperId: string): number {
  const paper = repo.getPaper(paperId);
  if (!paper) {
    return repo.client
      .prepare("DELETE FROM interest_signals WHERE paper_id = ?")
      .run(paperId).changes;
  }
  const token = annotationToken(paper);
  if (!token) {
    return repo.client
      .prepare(
        "DELETE FROM interest_signals WHERE paper_id = ? AND attachment_token IS NOT NULL",
      )
      .run(paperId).changes;
  }
  return repo.client
    .prepare(
      "DELETE FROM interest_signals WHERE paper_id = ? AND attachment_token IS NOT NULL AND attachment_token <> ?",
    )
    .run(paperId, token).changes;
}

export function getPaperInterestSignals(
  repo: Repository,
  paperId?: string,
  radarItemId?: string,
): Array<{
  signalId: string;
  facet: InterestFacet;
  conceptKey: string;
  conceptLabel: string;
  signalKind: InterestSignalKind;
  strength: InterestStrength;
  polarity: -1 | 1;
}> {
  if (!paperId && !radarItemId) return [];
  const rows = repo.client
    .prepare(
      `SELECT id, facet, concept_key, concept_label, signal_kind, strength, polarity
       FROM interest_signals
       WHERE deleted_at IS NULL
         AND ((? IS NOT NULL AND paper_id = ?)
           OR (? IS NOT NULL AND radar_item_id = ?))
       ORDER BY occurred_at DESC, id`,
    )
    .all(
      paperId ?? null,
      paperId ?? null,
      radarItemId ?? null,
      radarItemId ?? null,
    ) as Array<{
    id: string;
    facet: InterestFacet;
    concept_key: string;
    concept_label: string;
    signal_kind: InterestSignalKind;
    strength: InterestStrength;
    polarity: -1 | 1;
  }>;
  return rows.map((row) => ({
    signalId: row.id,
    facet: row.facet,
    conceptKey: row.concept_key,
    conceptLabel: row.concept_label,
    signalKind: row.signal_kind,
    strength: row.strength,
    polarity: row.polarity,
  }));
}

export function getInterestProfileFromClient(
  client: Database.Database,
  now = Date.now(),
): InterestProfileResponse {
  return getInterestProfile({ client } as Repository, now);
}

export function hasActiveInterests(client: Database.Database): boolean {
  const has = client
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='interest_signals'")
    .get();
  if (!has) return false;
  return Boolean(
    client
      .prepare("SELECT 1 FROM interest_signals WHERE deleted_at IS NULL LIMIT 1")
      .get() ||
      client
        .prepare("SELECT 1 FROM interest_overrides WHERE deleted_at IS NULL LIMIT 1")
        .get(),
  );
}

export function getInterestProfile(
  repo: Repository,
  now = Date.now(),
): InterestProfileResponse {
  purgeExpiredSoftDeletes(repo, now);
  const settings = getInterestSettings(repo);

  const signalRows = repo.client
    .prepare(
      "SELECT * FROM interest_signals WHERE deleted_at IS NULL ORDER BY occurred_at DESC, id",
    )
    .all() as SignalRow[];
  const overrideRows = repo.client
    .prepare(
      "SELECT * FROM interest_overrides WHERE deleted_at IS NULL ORDER BY updated_at DESC, id",
    )
    .all() as OverrideRow[];

  // Compute raw decayed weights and apply per-paper weak cap so browsing bursts
  // on a single paper never hijack the entire interest profile.
  const paperWeakTotals = new Map<string, number>();
  const computed = signalRows
    .map((row) => {
      const decay = computeSignalDecay(row.signal_kind, row.strength, row.occurred_at, now);
      if (decay <= 0) return null;
      const sat = repeatSaturation(row.event_count);
      const rawMagnitude = row.base_weight * decay * sat;
      const paperKey = row.paper_id ?? row.radar_item_id ?? row.id;
      if (row.strength === "weak") {
        paperWeakTotals.set(
          paperKey,
          (paperWeakTotals.get(paperKey) ?? 0) + rawMagnitude,
        );
      }
      return { row, decay, rawMagnitude, paperKey };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  type Bucket = {
    key: string;
    facet: InterestFacet;
    conceptKey: string;
    conceptLabel: string;
    conceptLabelEn?: string;
    explicitWeight: number;
    weakWeight: number;
    overrideId: string | null;
    overrideAction: InterestOverrideAction | null;
    overrideDelta: number;
    note: string | null;
    lastOccurredAt: number;
    sources: InterestSourceEvidence[];
  };

  const buckets = new Map<string, Bucket>();
  const getOrCreate = (
    facet: InterestFacet,
    conceptKey: string,
    conceptLabel: string,
  ): Bucket => {
    const key = `${facet}::${conceptKey}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      const family = conceptKey ? getConceptFamily(conceptKey) : undefined;
      bucket = {
        key,
        facet,
        conceptKey,
        conceptLabel: family?.labelZh ?? (conceptLabel || ""),
        conceptLabelEn: family?.labelEn,
        explicitWeight: 0,
        weakWeight: 0,
        overrideId: null,
        overrideAction: null,
        overrideDelta: 0,
        note: null,
        lastOccurredAt: 0,
        sources: [],
      };
      buckets.set(key, bucket);
    } else if (!bucket.conceptLabel && conceptLabel) {
      bucket.conceptLabel = conceptLabel;
    }
    return bucket;
  };

  let explicitSignals = 0;
  let weakSignals = 0;

  for (const { row, decay, rawMagnitude, paperKey } of computed) {
    let magnitude = rawMagnitude;
    if (row.strength === "weak") {
      weakSignals += 1;
      const total = paperWeakTotals.get(paperKey) ?? rawMagnitude;
      if (total > MAX_WEAK_PER_PAPER) {
        magnitude = (rawMagnitude / total) * MAX_WEAK_PER_PAPER;
      }
    } else {
      explicitSignals += 1;
    }

    const signedWeight = Math.round(row.polarity * magnitude * 1000) / 1000;
    const bucket = getOrCreate(row.facet, row.concept_key, row.concept_label);
    if (row.strength === "explicit") bucket.explicitWeight += signedWeight;
    else bucket.weakWeight += signedWeight;
    bucket.lastOccurredAt = Math.max(bucket.lastOccurredAt, row.occurred_at);
    bucket.sources.push({
      signalId: row.id,
      paperId: row.paper_id,
      radarItemId: row.radar_item_id,
      subjectTitle: row.subject_title,
      signalKind: row.signal_kind,
      strength: row.strength,
      polarity: row.polarity,
      page: row.page,
      anchorKind: row.anchor_kind,
      sourceSurface: row.source_surface,
      eventCount: row.event_count,
      effectiveWeight: signedWeight,
      decayFactor: Math.round(decay * 1000) / 1000,
      occurredAt: row.occurred_at,
      hasAttachment: Boolean(row.attachment_token),
    });
  }

  for (const ov of overrideRows) {
    const bucket = getOrCreate(ov.facet, ov.concept_key, ov.concept_label);
    bucket.overrideId = ov.id;
    bucket.overrideAction = ov.action;
    bucket.overrideDelta = ov.weight_delta;
    bucket.note = ov.note || null;
    if (ov.concept_label && !getConceptFamily(ov.concept_key)) {
      bucket.conceptLabel = ov.concept_label;
    }
    const ts = Date.parse(ov.updated_at);
    if (!Number.isNaN(ts)) {
      bucket.lastOccurredAt = Math.max(bucket.lastOccurredAt, ts);
    }
  }

  const facetTotals = Object.fromEntries(
    INTEREST_FACETS.map((facet) => [
      facet,
      { explicitWeight: 0, weakWeight: 0, effectiveWeight: 0, signalCount: 0 },
    ]),
  ) as InterestProfileResponse["facets"];

  const entries: InterestProfileEntry[] = [];
  for (const bucket of buckets.values()) {
    let explicitWeight = bucket.explicitWeight;
    let weakWeight = bucket.weakWeight;
    let effectiveWeight = explicitWeight + weakWeight;

    // Explicit user overrides always take precedence over weak/inferred signals.
    if (bucket.overrideAction === "mute") {
      explicitWeight = Math.min(-1.25, explicitWeight - 1.25);
      effectiveWeight = Math.min(-1.25, -Math.abs(effectiveWeight) - 1.0);
    } else if (bucket.overrideAction === "weaken") {
      // Apply the same reduction to the concept weights used by both the
      // explanation and frozen feed, keeping the explicit correction separate.
      if (effectiveWeight > 0) {
        explicitWeight = explicitWeight * 0.4 - 0.2;
        weakWeight *= 0.4;
      } else {
        explicitWeight -= 0.3;
      }
      effectiveWeight = explicitWeight + weakWeight;
    } else if (bucket.overrideAction === "pin" || bucket.overrideAction === "boost") {
      explicitWeight += bucket.overrideDelta;
      effectiveWeight += bucket.overrideDelta;
    }

    explicitWeight = Math.round(explicitWeight * 1000) / 1000;
    const roundedWeak = Math.round(weakWeight * 1000) / 1000;
    effectiveWeight = Math.round(effectiveWeight * 1000) / 1000;

    const hasExplicit =
      bucket.overrideAction !== null ||
      bucket.sources.some((s) => s.strength === "explicit");
    const hasWeak = bucket.sources.some((s) => s.strength === "weak");
    const entryStrength: InterestProfileEntry["strength"] =
      hasExplicit && hasWeak ? "mixed" : hasExplicit ? "explicit" : "weak";

    entries.push({
      id: bucket.key,
      key: bucket.key,
      facet: bucket.facet,
      conceptKey: bucket.conceptKey,
      conceptLabel: bucket.conceptLabel,
      ...(bucket.conceptLabelEn ? { conceptLabelEn: bucket.conceptLabelEn } : {}),
      explicitWeight,
      weakWeight: roundedWeak,
      effectiveWeight,
      strength: entryStrength,
      overrideId: bucket.overrideId,
      overrideAction: bucket.overrideAction,
      note: bucket.note,
      signalCount: bucket.sources.length,
      lastOccurredAt: bucket.lastOccurredAt,
      sources: bucket.sources.slice(0, 12),
    });

    const f = facetTotals[bucket.facet];
    f.explicitWeight = Math.round((f.explicitWeight + explicitWeight) * 1000) / 1000;
    f.weakWeight = Math.round((f.weakWeight + roundedWeak) * 1000) / 1000;
    f.effectiveWeight = Math.round((f.effectiveWeight + effectiveWeight) * 1000) / 1000;
    f.signalCount += bucket.sources.length + (bucket.overrideAction ? 1 : 0);
  }

  entries.sort(
    (a, b) =>
      Math.abs(b.effectiveWeight) - Math.abs(a.effectiveWeight) ||
      b.lastOccurredAt - a.lastOccurredAt ||
      a.key.localeCompare(b.key),
  );

  const activeEntries = entries.filter(
    (e) => e.effectiveWeight > 0 && e.overrideAction !== "mute",
  ).length;
  const mutedEntries = entries.filter(
    (e) => e.overrideAction === "mute" || e.effectiveWeight < 0,
  ).length;

  return {
    settings,
    facets: facetTotals,
    entries,
    summary: {
      totalSignals: explicitSignals + weakSignals,
      explicitSignals,
      weakSignals,
      activeEntries,
      mutedEntries,
      coldStart: entries.length === 0,
    },
  };
}

function overrideDeltaForAction(action: InterestOverrideAction): number {
  switch (action) {
    case "pin":
      return 1.25;
    case "boost":
      return 0.75;
    case "weaken":
      return -0.45;
    case "mute":
      return -1.5;
  }
}

export function upsertInterestOverride(
  repo: Repository,
  input: InterestManualCreateInput,
  now = Date.now(),
) {
  const sanitized = input.concept
    ? sanitizeConceptInput(input.concept, input.facet)
    : null;
  const conceptKey = sanitized?.conceptKey ?? (input.concept ? normalizeConceptKey(input.concept) : "");
  const conceptLabel = sanitized?.conceptLabel ?? (input.concept?.trim().slice(0, 48) ?? "");
  const delta = overrideDeltaForAction(input.action);
  const iso = new Date(now).toISOString();

  return repo.client
    .transaction(() => {
      purgeExpiredSoftDeletes(repo, now);
      const existing = repo.client
        .prepare(
          "SELECT id FROM interest_overrides WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
        )
        .get(input.facet, conceptKey) as { id: string } | undefined;

      if (existing) {
        repo.client
          .prepare(
            `UPDATE interest_overrides
             SET concept_label = ?, action = ?, weight_delta = ?, note = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(conceptLabel, input.action, delta, input.note ?? "", iso, existing.id);
        return { id: existing.id, key: `${input.facet}::${conceptKey}` };
      }

      const id = randomUUID();
      repo.client
        .prepare(
          `INSERT INTO interest_overrides
           (id, facet, concept_key, concept_label, action, weight_delta, note, created_at, updated_at, deleted_at)
           VALUES (?,?,?,?,?,?,?,?,?,NULL)`,
        )
        .run(
          id,
          input.facet,
          conceptKey,
          conceptLabel,
          input.action,
          delta,
          input.note ?? "",
          iso,
          iso,
        );
      return { id, key: `${input.facet}::${conceptKey}` };
    })
    .immediate();
}

function parseEntryKey(rawId: string): { facet: InterestFacet; conceptKey: string } | null {
  const idx = rawId.indexOf("::");
  if (idx < 0) return null;
  const facet = rawId.slice(0, idx) as InterestFacet;
  if (!(INTEREST_FACETS as readonly string[]).includes(facet)) return null;
  return { facet, conceptKey: rawId.slice(idx + 2) };
}

/**
 * Corrects an existing interest entry (identified by `facet::conceptKey` or override UUID):
 * - Switch facet (`fromFacet -> toFacet`)
 * - Rename concept label
 * - Apply / clear override action (`pin | boost | weaken | mute | null`)
 */
export function patchInterestEntry(
  repo: Repository,
  idOrKey: string,
  patch: InterestPatchInput,
  now = Date.now(),
): { ok: true; key: string } | undefined {
  const iso = new Date(now).toISOString();

  return repo.client
    .transaction(() => {
      purgeExpiredSoftDeletes(repo, now);

      let parsed = parseEntryKey(idOrKey);
      if (!parsed) {
        const ov = repo.client
          .prepare(
            "SELECT facet, concept_key FROM interest_overrides WHERE id = ? AND deleted_at IS NULL",
          )
          .get(idOrKey) as { facet: InterestFacet; concept_key: string } | undefined;
        if (ov) parsed = { facet: ov.facet, conceptKey: ov.concept_key };
        else {
          const sig = repo.client
            .prepare(
              "SELECT facet, concept_key FROM interest_signals WHERE id = ? AND deleted_at IS NULL",
            )
            .get(idOrKey) as { facet: InterestFacet; concept_key: string } | undefined;
          if (sig) parsed = { facet: sig.facet, conceptKey: sig.concept_key };
        }
      }
      if (!parsed) return undefined;

      const targetFacet = patch.facet ?? parsed.facet;
      let targetConceptKey = parsed.conceptKey;
      let targetLabel = patch.conceptLabel;

      if (patch.conceptLabel !== undefined) {
        const clean = sanitizeConceptInput(patch.conceptLabel, targetFacet);
        targetConceptKey = clean?.conceptKey ?? normalizeConceptKey(patch.conceptLabel);
        targetLabel = clean?.conceptLabel ?? patch.conceptLabel.trim().slice(0, 48);
      }

      const moved = targetFacet !== parsed.facet || targetConceptKey !== parsed.conceptKey;
      if (moved || targetLabel !== undefined) {
        const signals = repo.client
          .prepare(
            "SELECT * FROM interest_signals WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
          )
          .all(parsed.facet, parsed.conceptKey) as SignalRow[];

        for (const sig of signals) {
          // Business actions keep their original identity across facet corrections.
          const nextDedupe = ["save_paper", "dismiss_paper", "desk_collect"].includes(sig.signal_kind)
            ? sig.dedupe_key
            : [
                sig.strength,
                sig.signal_kind,
                sig.paper_id ?? sig.radar_item_id ?? "manual",
                targetFacet,
                targetConceptKey,
                sig.strength === "weak"
                  ? (sig.anchor_id ?? (sig.page ? `p${sig.page}` : ""))
                  : "",
              ].join("|");
          const collision = repo.client
            .prepare(
              "SELECT id FROM interest_signals WHERE dedupe_key = ? AND deleted_at IS NULL AND id <> ?",
            )
            .get(nextDedupe, sig.id) as { id: string } | undefined;
          if (collision) {
            repo.client.prepare("DELETE FROM interest_signals WHERE id = ?").run(sig.id);
          } else {
            repo.client
              .prepare(
                `UPDATE interest_signals
                 SET facet = ?, concept_key = ?, concept_label = coalesce(?, concept_label),
                     dedupe_key = ?, updated_at = ?
                 WHERE id = ?`,
              )
              .run(
                targetFacet,
                targetConceptKey,
                targetLabel ?? null,
                nextDedupe,
                iso,
                sig.id,
              );
          }
        }

        const existingOverride = repo.client
          .prepare(
            "SELECT id FROM interest_overrides WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
          )
          .get(parsed.facet, parsed.conceptKey) as { id: string } | undefined;
        if (existingOverride) {
          const collision = repo.client
            .prepare(
              "SELECT id FROM interest_overrides WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL AND id <> ?",
            )
            .get(targetFacet, targetConceptKey, existingOverride.id) as
            | { id: string }
            | undefined;
          if (collision) {
            repo.client
              .prepare("DELETE FROM interest_overrides WHERE id = ?")
              .run(existingOverride.id);
          } else {
            repo.client
              .prepare(
                `UPDATE interest_overrides
                 SET facet = ?, concept_key = ?, concept_label = coalesce(?, concept_label),
                     note = coalesce(?, note), updated_at = ?
                 WHERE id = ?`,
              )
              .run(
                targetFacet,
                targetConceptKey,
                targetLabel ?? null,
                patch.note ?? null,
                iso,
                existingOverride.id,
              );
          }
        }
      }

      if (patch.action === null) {
        repo.client
          .prepare(
            "DELETE FROM interest_overrides WHERE facet = ? AND concept_key = ?",
          )
          .run(targetFacet, targetConceptKey);
      } else if (patch.action !== undefined) {
        const currentLabel =
          targetLabel ??
          getConceptFamily(targetConceptKey)?.labelZh ??
          ((repo.client
            .prepare(
              "SELECT concept_label FROM interest_signals WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL LIMIT 1",
            )
            .pluck()
            .get(targetFacet, targetConceptKey) as string | undefined) ||
            targetConceptKey);
        const existing = repo.client
          .prepare(
            "SELECT id FROM interest_overrides WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
          )
          .get(targetFacet, targetConceptKey) as { id: string } | undefined;
        const delta = overrideDeltaForAction(patch.action);
        if (existing) {
          repo.client
            .prepare(
              `UPDATE interest_overrides
               SET action = ?, weight_delta = ?, concept_label = ?, note = coalesce(?, note), updated_at = ?
               WHERE id = ?`,
            )
            .run(patch.action, delta, currentLabel, patch.note ?? null, iso, existing.id);
        } else {
          repo.client
            .prepare(
              `INSERT INTO interest_overrides
               (id, facet, concept_key, concept_label, action, weight_delta, note, created_at, updated_at, deleted_at)
               VALUES (?,?,?,?,?,?,?,?,?,NULL)`,
            )
            .run(
              randomUUID(),
              targetFacet,
              targetConceptKey,
              currentLabel,
              patch.action,
              delta,
              patch.note ?? "",
              iso,
              iso,
            );
        }
      }

      return { ok: true as const, key: `${targetFacet}::${targetConceptKey}` };
    })
    .immediate();
}

/**
 * Soft-deletes a signal, override, or entire interest entry (`facet::conceptKey`)
 * so the user has a 6-second Undo window.
 */
export function deleteInterestTarget(
  repo: Repository,
  idOrKey: string,
  now = Date.now(),
): { ok: true; undo: InterestRestoreInput } | undefined {
  const iso = new Date(now).toISOString();

  return repo.client
    .transaction(() => {
      purgeExpiredSoftDeletes(repo, now);

      const parsed = parseEntryKey(idOrKey);
      if (parsed) {
        const s = repo.client
          .prepare(
            "UPDATE interest_signals SET deleted_at = ? WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
          )
          .run(iso, parsed.facet, parsed.conceptKey).changes;
        const o = repo.client
          .prepare(
            "UPDATE interest_overrides SET deleted_at = ? WHERE facet = ? AND concept_key = ? AND deleted_at IS NULL",
          )
          .run(iso, parsed.facet, parsed.conceptKey).changes;
        if (s + o === 0) return undefined;
        return {
          ok: true as const,
          undo: { kind: "entry" as const, id: idOrKey },
        };
      }

      const sig = repo.client
        .prepare(
          "UPDATE interest_signals SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
        )
        .run(iso, idOrKey);
      if (sig.changes > 0) {
        return {
          ok: true as const,
          undo: { kind: "signal" as const, id: idOrKey },
        };
      }

      const ov = repo.client
        .prepare(
          "UPDATE interest_overrides SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
        )
        .run(iso, idOrKey);
      if (ov.changes > 0) {
        return {
          ok: true as const,
          undo: { kind: "override" as const, id: idOrKey },
        };
      }

      return undefined;
    })
    .immediate();
}

export function restoreInterestTarget(
  repo: Repository,
  input: InterestRestoreInput,
  now = Date.now(),
): boolean {
  const cutoff = new Date(now - UNDO_WINDOW_MS).toISOString();

  return repo.client
    .transaction(() => {
      if (input.kind === "signal") {
        return (
          repo.client
            .prepare(
              "UPDATE interest_signals SET deleted_at = NULL WHERE id = ? AND deleted_at >= ?",
            )
            .run(input.id, cutoff).changes > 0
        );
      }
      if (input.kind === "override") {
        return (
          repo.client
            .prepare(
              "UPDATE interest_overrides SET deleted_at = NULL WHERE id = ? AND deleted_at >= ?",
            )
            .run(input.id, cutoff).changes > 0
        );
      }
      const parsed = parseEntryKey(input.id);
      if (!parsed) return false;
      const s = repo.client
        .prepare(
          "UPDATE interest_signals SET deleted_at = NULL WHERE facet = ? AND concept_key = ? AND deleted_at >= ?",
        )
        .run(parsed.facet, parsed.conceptKey, cutoff).changes;
      const o = repo.client
        .prepare(
          "UPDATE interest_overrides SET deleted_at = NULL WHERE facet = ? AND concept_key = ? AND deleted_at >= ?",
        )
        .run(parsed.facet, parsed.conceptKey, cutoff).changes;
      return s + o > 0;
    })
    .immediate();
}

export function clearInterests(
  repo: Repository,
  scope: "weak" | "all",
): { removedSignals: number; removedOverrides: number } {
  return repo.client
    .transaction(() => {
      if (scope === "weak") {
        const res = repo.client
          .prepare("DELETE FROM interest_signals WHERE strength = 'weak'")
          .run();
        return { removedSignals: res.changes, removedOverrides: 0 };
      }
      const s = repo.client.prepare("DELETE FROM interest_signals").run().changes;
      const o = repo.client.prepare("DELETE FROM interest_overrides").run().changes;
      return { removedSignals: s, removedOverrides: o };
    })
    .immediate();
}
