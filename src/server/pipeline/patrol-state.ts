import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Repository } from "../db";
import { v3Cache } from "../db/schema";

export const PATROL_STATE_KEY = "patrol:state";
export const PATROL_PERSIST_TTL_MS = 10 * 365 * 86400_000;
export const PATROL_PREFLIGHT_RETRY_MS = 5 * 60_000;
export const PATROL_FAILURE_RETRY_MS = 15 * 60_000;
export const PATROL_MAX_SLOT_CATCHUPS = 3;

export const patrolDeferredReasonSchema = z.enum([
  "network_offline",
  "aborted_network",
  "majority_failed",
  "failed",
]);

export type PatrolDeferredReason = z.infer<typeof patrolDeferredReasonSchema>;

export const patrolStateSchema = z.object({
  lastPatrolAt: z.string().nullable().default(null),
  lastJobId: z.string().nullable().default(null),
  lastInserted: z.number().int().nonnegative().nullable().default(null),
  lastSlotKey: z.string().nullable().default(null),
  activeSlotKey: z.string().nullable().default(null),
  slotRetryCount: z.number().int().nonnegative().default(0),
  nextRetryAt: z.string().nullable().default(null),
  deferredReason: patrolDeferredReasonSchema.nullable().default(null),
  deferredAt: z.string().nullable().default(null),
  deferredSlotKey: z.string().nullable().default(null),
});

export type PatrolState = z.infer<typeof patrolStateSchema>;

const DEFAULT_STATE: PatrolState = {
  lastPatrolAt: null,
  lastJobId: null,
  lastInserted: null,
  lastSlotKey: null,
  activeSlotKey: null,
  slotRetryCount: 0,
  nextRetryAt: null,
  deferredReason: null,
  deferredAt: null,
  deferredSlotKey: null,
};

export function readPatrolState(repo: Repository): PatrolState {
  const row = repo.db
    .select()
    .from(v3Cache)
    .where(eq(v3Cache.key, PATROL_STATE_KEY))
    .get();
  if (!row) return { ...DEFAULT_STATE };
  const parsed = patrolStateSchema.safeParse(row.value);
  return parsed.success ? parsed.data : { ...DEFAULT_STATE };
}

export function writePatrolState(repo: Repository, state: PatrolState) {
  const expiresAt = new Date(Date.now() + PATROL_PERSIST_TTL_MS).toISOString();
  repo.db
    .insert(v3Cache)
    .values({ key: PATROL_STATE_KEY, value: state, expiresAt })
    .onConflictDoUpdate({
      target: v3Cache.key,
      set: { value: state, expiresAt },
    })
    .run();
}

export function recordPatrolJobSettlement(
  repo: Repository,
  outcome: {
    jobId: string;
    trigger: "auto" | "manual";
    status: "succeeded" | "failed";
    inserted: number;
    abortedNetwork?: boolean;
    failureKind?: string | null;
    nowMs?: number;
  },
) {
  if (!repo.isOpen()) return;
  const nowMs = outcome.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  repo.enqueueTransaction(() => {
    const state = readPatrolState(repo);
    const matchesTrackedJob = state.lastJobId === outcome.jobId;
    if (!matchesTrackedJob && outcome.trigger !== "auto") return;

    if (outcome.status === "succeeded") {
      const completedSlot =
        state.activeSlotKey ?? state.deferredSlotKey ?? state.lastSlotKey;
      writePatrolState(repo, {
        ...state,
        lastJobId: outcome.jobId,
        lastInserted: outcome.inserted,
        lastSlotKey: completedSlot,
        activeSlotKey: null,
        slotRetryCount: 0,
        nextRetryAt: null,
        deferredReason: null,
        deferredAt: null,
        deferredSlotKey: null,
      });
      return;
    }

    // Never permanently lock lastSlotKey on a failed patrol!
    const reason: PatrolDeferredReason = outcome.abortedNetwork
      ? "aborted_network"
      : outcome.failureKind === "majority_failed" ||
          outcome.failureKind === "zero_scanned_failed"
        ? "majority_failed"
        : "failed";

    const slotKey = state.activeSlotKey ?? state.deferredSlotKey;
    const canRetry =
      Boolean(slotKey) &&
      outcome.trigger === "auto" &&
      state.slotRetryCount < PATROL_MAX_SLOT_CATCHUPS;

    writePatrolState(repo, {
      ...state,
      lastJobId: outcome.jobId,
      // Explicitly preserve previous successful lastSlotKey (never seal failed slotKey)
      lastSlotKey:
        state.lastSlotKey === slotKey ? null : state.lastSlotKey,
      deferredReason: reason,
      deferredAt: nowIso,
      deferredSlotKey: slotKey,
      nextRetryAt: canRetry
        ? new Date(nowMs + PATROL_FAILURE_RETRY_MS).toISOString()
        : null,
    });
  });
}
