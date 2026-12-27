import {syncText} from "@/i18n/server/sync";
import {requestLocale} from "@/i18n/server/request";
import { randomUUID } from "node:crypto";
import { InvalidInput } from "../http";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  isIncompletePatrol, jobFailureReason,
  patrolStatus,
  patrolTime,
  type JobTicket,
  type PatrolStatus,
  type PatrolUpdateInput,
} from "@/shared";
import type { Repository } from "../db";
import { v3Cache } from "../db/schema";
import { activeJobs, enqueueRadarSync, getJob, retryLatest } from "./job-runner";
import {
  checkNetworkPreflight,
  type NetworkPreflightProbe,
} from "./network-preflight";
import {
  PATROL_FAILURE_RETRY_MS,
  PATROL_MAX_SLOT_CATCHUPS,
  PATROL_PERSIST_TTL_MS,
  PATROL_PREFLIGHT_RETRY_MS,
  readPatrolState,
  writePatrolState,
  type PatrolState,
} from "./patrol-state";
import { offsetDay } from "./radar-sync";

const CONFIG_KEY = "patrol:config";
const TICK_ERROR_KEY = "patrol:lastTickError";
const DAILY_DEFERRED_KEY = "daily:networkDeferred";
const TIMEZONE = "Asia/Shanghai";
const PERSIST_TTL_MS = PATROL_PERSIST_TTL_MS;
const TICK_INTERVAL_MS = 60_000;

const storedConfigSchema = z.object({
  enabled: z.boolean().default(true),
  times: z.array(patrolTime).max(6).default(["08:00", "20:00"]),
  timezone: z.string().default(TIMEZONE),
});

const tickErrorSchema = z.object({ at: z.string(), reason: z.string() });
const networkDeferredSchema = z.object({
  deferredReason: z.literal("network_offline"),
  deferredAt: z.string(),
  nextRetryAt: z.string(),
});

export type PatrolConfig = z.infer<typeof storedConfigSchema>;
export type { PatrolState };

function readPersistent<T>(
  repo: Repository,
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
): T {
  const row = repo.db.select().from(v3Cache).where(eq(v3Cache.key, key)).get();
  if (!row) return fallback;
  const parsed = schema.safeParse(row.value);
  return parsed.success ? parsed.data : fallback;
}

function writePersistent(repo: Repository, key: string, value: unknown) {
  const expiresAt = new Date(Date.now() + PERSIST_TTL_MS).toISOString();
  repo.db
    .insert(v3Cache)
    .values({ key, value, expiresAt })
    .onConflictDoUpdate({
      target: v3Cache.key,
      set: { value, expiresAt },
    })
    .run();
}

export function getPatrolConfig(repo: Repository): PatrolConfig {
  return readPersistent(repo, CONFIG_KEY, storedConfigSchema, {
    enabled: true,
    times: ["08:00", "20:00"],
    timezone: TIMEZONE,
  });
}

export function getPatrolState(repo: Repository): PatrolState {
  return readPatrolState(repo);
}

function shanghaiParts(nowMs = Date.now()) {
  const shifted = new Date(nowMs + 8 * 3600_000);
  const iso = shifted.toISOString();
  return {
    day: iso.slice(0, 10),
    hhmm: iso.slice(11, 16),
  };
}

function shanghaiSlotToIso(day: string, hhmm: string): string {
  return new Date(`${day}T${hhmm}:00+08:00`).toISOString();
}

export function computeNextPatrolAt(
  config: PatrolConfig,
  nowMs = Date.now(),
): string | null {
  if (!config.enabled || config.times.length === 0) return null;
  const sorted = [...new Set(config.times)].sort();
  const { day } = shanghaiParts(nowMs);
  for (const slot of sorted) {
    const slotIso = shanghaiSlotToIso(day, slot);
    if (Date.parse(slotIso) > nowMs) return slotIso;
  }
  const tomorrow = offsetDay(day, 1);
  return shanghaiSlotToIso(tomorrow, sorted[0]!);
}

export function getPatrolStatus(
  repo: Repository,
  nowMs = Date.now(),
  locale = requestLocale(),
): PatrolStatus {
  const config = getPatrolConfig(repo);
  const state = getPatrolState(repo);
  const active = activeJobs(repo).find((j) => j.stream === "latest") ?? null;

  const job = state.lastJobId ? getJob(repo, state.lastJobId) : undefined;
  const t = syncText(locale);
  let lastSummary: string | null = null;
  if (state.deferredReason === "network_offline" && !active) {
    lastSummary = t("offline");
  } else if (state.lastJobId) {
    if (job) {
      if (job.status === "succeeded") {
        lastSummary =
          t("completed",{scanned:job.scanned,added:job.inserted}) +
          (job.partial
            ? " · "+t("remaining",{venues:job.remainingVenues??job.failedVenues.length,scores:job.remainingScores??0})
            : "");
      } else if (jobFailureReason(job) === "cancelled") {
        lastSummary = t("cancelled");
      } else if (job.status === "failed") {
        if (
          state.nextRetryAt &&
          (state.deferredReason === "aborted_network" ||
            state.deferredReason === "majority_failed")
        ) {
          lastSummary = t("retry");
        } else {
          lastSummary =
            jobFailureReason(job) === "recovery"
              ? t("recovery")
              : t("failed");
        }
      } else {
        lastSummary = t("progress",{done:job.completedVenues,total:job.totalVenues});
      }
    }
  } else if (state.lastInserted !== null) {
    lastSummary = t("inserted",{total:state.lastInserted});
  }
  const tickError = readPersistent(
    repo,
    TICK_ERROR_KEY,
    tickErrorSchema.nullable(),
    null,
  );
  if (!active && tickError && tickError.at > (state.lastPatrolAt ?? "")) {
    lastSummary =
      t("tickError");
  }

  const regularNext = computeNextPatrolAt(config, nowMs);
  const retryNext =
    config.enabled &&
    state.nextRetryAt &&
    Date.parse(state.nextRetryAt) > nowMs
      ? state.nextRetryAt
      : null;
  const nextPatrolAt =
    retryNext && (!regularNext || retryNext < regularNext)
      ? retryNext
      : regularNext;

  return patrolStatus.parse({
    enabled: config.enabled,
    times: [...new Set(config.times)].sort(),
    timezone: config.timezone,
    lastPatrolAt: state.lastPatrolAt,
    nextPatrolAt,
    lastSummary,
    activeJob: active,
    retryJob: !active && job && canResume(job) ? job : null,
  });
}

export function updatePatrolConfig(
  repo: Repository,
  patch: PatrolUpdateInput,
  nowMs = Date.now(),
  locale = requestLocale(),
): PatrolStatus {
  const current = getPatrolConfig(repo);
  const next: PatrolConfig = {
    enabled: patch.enabled ?? current.enabled,
    times:
      patch.times !== undefined
        ? [...new Set(patch.times)].sort()
        : current.times,
    timezone: current.timezone || TIMEZONE,
  };
  writePersistent(repo, CONFIG_KEY, next);
  return getPatrolStatus(repo, nowMs,locale);
}

function canResume(job: NonNullable<ReturnType<typeof getJob>>) {
  return !job.continuedBy && isIncompletePatrol(job);
}

function track(repo: Repository, ticket: JobTicket, nowMs: number) {
  const state = getPatrolState(repo);
  if (ticket.jobId === state.lastJobId) return ticket;
  writePatrolState(repo, {
    ...state,
    lastPatrolAt: new Date(nowMs).toISOString(),
    lastJobId: ticket.jobId,
    activeSlotKey: state.deferredSlotKey ?? state.activeSlotKey,
    nextRetryAt: null,
    deferredReason: null,
    deferredAt: null,
    deferredSlotKey: null,
  });
  return ticket;
}

export function triggerPatrol(
  repo: Repository,
  nowMs = Date.now(),
  fresh = false,
): JobTicket {
  return repo.enqueueTransaction(() => {
    const { lastJobId } = getPatrolState(repo);
    const last = lastJobId && getJob(repo, lastJobId);
    if (!fresh && last && canResume(last)) {
      const retry = retryLatest(repo, last.jobId);
      if (!retry)
        throw new InvalidInput("无法核对原巡检范围，请重新选择来源。", undefined, 409);
      return track(repo, retry, nowMs);
    }
    return track(repo, enqueueRadarSync(repo, { stream: "latest" }), nowMs);
  });
}

export function retryPatrol(repo: Repository, id: string) {
  return repo.enqueueTransaction(() => {
    const ticket = retryLatest(repo, id);
    // A scoped radar refresh must not settle a separate scheduled patrol.
    if (ticket && getPatrolState(repo).lastJobId === id) track(repo, ticket, Date.now());
    return ticket;
  });
}

function resolveDueSlotKey(
  config: PatrolConfig,
  nowMs: number,
): string | null {
  if (!config.enabled || config.times.length === 0) return null;
  const sorted = [...new Set(config.times)].sort();
  const { day, hhmm } = shanghaiParts(nowMs);
  let dueSlot: string | null = null;
  for (const slot of sorted) {
    if (slot <= hhmm) dueSlot = slot;
  }
  return dueSlot ? `${day}@${dueSlot}` : null;
}

function isPatrolSlotActionable(
  repo: Repository,
  slotKey: string,
  state: PatrolState,
  nowMs: number,
): { actionable: boolean; isRetry: boolean } {
  if (state.lastSlotKey === slotKey) return { actionable: false, isRetry: false };
  if (activeJobs(repo).some((j) => j.stream === "latest")) {
    return { actionable: false, isRetry: false };
  }
  if (
    state.deferredSlotKey === slotKey &&
    state.nextRetryAt &&
    Date.parse(state.nextRetryAt) > nowMs
  ) {
    return { actionable: false, isRetry: false };
  }
  if (state.activeSlotKey === slotKey) {
    const job = state.lastJobId ? getJob(repo, state.lastJobId) : undefined;
    if (!job || !canResume(job)) {
      return { actionable: false, isRetry: false };
    }
    // Failed and partially published jobs share the slot retry budget.
    if (state.slotRetryCount >= PATROL_MAX_SLOT_CATCHUPS) {
      return { actionable: false, isRetry: false };
    }
    if (!state.nextRetryAt) {
      const updatedMs = Date.parse(job.updatedAt);
      if (
        Number.isFinite(updatedMs) &&
        updatedMs + PATROL_FAILURE_RETRY_MS > nowMs
      ) {
        return { actionable: false, isRetry: false };
      }
    }
    return { actionable: true, isRetry: true };
  }
  return { actionable: true, isRetry: false };
}

export function runPatrolTick(
  repo: Repository,
  nowMs = Date.now(),
  options?: { networkOnline?: boolean },
): JobTicket | null {
  if (!repo.isOpen()) return null;
  try {
    return repo.enqueueTransaction(() =>
      enqueueDuePatrol(repo, nowMs, options?.networkOnline ?? true),
    );
  } catch (error) {
    try {
      writePersistent(repo, TICK_ERROR_KEY, {
        at: new Date(nowMs).toISOString(),
        reason: error instanceof Error ? error.message : String(error),
      });
    } catch (writeError) {
      console.error("Could not record the patrol scheduler error", writeError);
    }
    throw error;
  }
}

export async function runScheduledPatrolTick(
  repo: Repository,
  nowMs = Date.now(),
  options?: { preflight?: NetworkPreflightProbe; forcePreflight?: boolean },
): Promise<JobTicket | null> {
  if (!repo.isOpen()) return null;
  const config = getPatrolConfig(repo);
  const slotKey = resolveDueSlotKey(config, nowMs);
  if (!slotKey) return null;
  const state = getPatrolState(repo);
  if (!isPatrolSlotActionable(repo, slotKey, state, nowMs).actionable) {
    return null;
  }
  const probe = await checkNetworkPreflight({
    probe: options?.preflight,
    force: options?.forcePreflight,
  });
  return runPatrolTick(repo, nowMs, { networkOnline: probe.ok });
}

function enqueueDuePatrol(
  repo: Repository,
  nowMs: number,
  networkOnline = true,
): JobTicket | null {
  const config = getPatrolConfig(repo);
  const slotKey = resolveDueSlotKey(config, nowMs);
  if (!slotKey) return null;

  const state = getPatrolState(repo);
  const decision = isPatrolSlotActionable(repo, slotKey, state, nowMs);
  if (!decision.actionable) return null;

  if (!networkOnline) {
    writePatrolState(repo, {
      ...state,
      deferredReason: "network_offline",
      deferredAt: new Date(nowMs).toISOString(),
      deferredSlotKey: slotKey,
      nextRetryAt: new Date(nowMs + PATROL_PREFLIGHT_RETRY_MS).toISOString(),
    });
    return null;
  }

  const ticket =
    decision.isRetry && state.lastJobId
      ? retryLatest(repo, state.lastJobId, "auto")
      : enqueueRadarSync(repo, { stream: "latest" }, "auto");
  if (!ticket) return null;
  writePatrolState(repo, {
    ...state,
    lastPatrolAt: new Date(nowMs).toISOString(),
    lastJobId: ticket.jobId,
    activeSlotKey: slotKey,
    slotRetryCount: decision.isRetry ? state.slotRetryCount + 1 : 0,
    nextRetryAt: null,
    deferredReason: null,
    deferredAt: null,
    deferredSlotKey: null,
  });
  return ticket;
}

type DailyTask = "deadlines" | "releases" | "serendipity";
const dailySchema = z.object({
  day: z.string(),
  token: z.string(),
  attempts: z.number(),
  status: z.enum(["idle", "running", "succeeded", "partial", "error"]),
  leaseUntil: z.string().nullable(),
  nextRetryAt: z.string().nullable(),
  lastAttemptAt: z.string(),
  lastSuccessAt: z.string().nullable(),
  lastError: z.string().nullable(),
  trigger: z.enum(["auto", "manual"]),
});
export function dailyState(repo: Repository, task: DailyTask) {
  return readPersistent(repo, "daily:" + task, dailySchema.nullable(), null);
}

const delay = 30 * 60_000;
const iso = (time: number) => new Date(time).toISOString();

export async function runDailyTask(
  repo: Repository,
  task: DailyTask,
  now: number,
  work: (retry: boolean) => Promise<number>,
) {
  const day = shanghaiParts(now).day;
  const key = "daily:" + task;
  const start = Date.now();
  const clock = () => now + Math.max(0, Date.now() - start);
  const state = repo.enqueueTransaction(() => {
    const prev = dailyState(repo, task);
    if (prev?.leaseUntil && Date.parse(prev.leaseUntil) > now) return;
    const attempts = prev?.day === day ? prev.attempts : 0;
    if (prev?.status === "running" && attempts >= 3) {
      writePersistent(repo, key, {
        ...prev,
        status: "error",
        leaseUntil: null,
        lastError: "任务租约已过期",
      });
      return;
    }
    if (
      prev?.day === day &&
      (prev.status === "succeeded" ||
        attempts >= 3 ||
        (prev.nextRetryAt && Date.parse(prev.nextRetryAt) > now))
    )
      return;
    const claim = dailySchema.parse({
      day,
      token: randomUUID(),
      attempts: attempts + 1,
      status: "running",
      leaseUntil: iso(now + delay),
      nextRetryAt: null,
      lastAttemptAt: iso(now),
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      lastError: null,
      trigger: "auto",
    });
    writePersistent(repo, key, claim);
    return claim;
  });
  if (!state) return;
  function update(patch: Partial<z.infer<typeof dailySchema>>) {
    if (!repo.isOpen()) return;
    repo.enqueueTransaction(() => {
      const current = dailyState(repo, task);
      if (current?.token === state?.token)
        writePersistent(repo, key, { ...current, ...patch });
    });
  }
  const heartbeat = setInterval(() => {
    try {
      update({ leaseUntil: iso(clock() + delay) });
    } catch {
      console.warn("无法续期同步任务", task);
    }
  }, 60_000).unref();
  let failed = 0;
  try {
    failed = await work(state.attempts > 1);
  } catch {
    failed = -1;
    console.error("后台同步失败", { task, attempt: state.attempts });
  } finally {
    clearInterval(heartbeat);
  }
  const end = clock();
  update({
    status: failed < 0 ? "error" : failed ? "partial" : "succeeded",
    leaseUntil: null,
    lastSuccessAt: failed ? state.lastSuccessAt : iso(end),
    lastError:
      failed < 0 ? "任务执行失败" : failed ? failed + " 个目标未完成" : null,
    nextRetryAt:
      failed && state.attempts < 3 && shanghaiParts(end + delay).day === day
        ? iso(end + delay)
        : null,
  });
}

function isDailyTaskDue(repo: Repository, task: DailyTask, now: number): boolean {
  const day = shanghaiParts(now).day;
  const prev = dailyState(repo, task);
  if (prev?.leaseUntil && Date.parse(prev.leaseUntil) > now) return false;
  const attempts = prev?.day === day ? prev.attempts : 0;
  if (prev?.status === "running" && attempts >= 3) return false;
  if (
    prev?.day === day &&
    (prev.status === "succeeded" ||
      attempts >= 3 ||
      (prev.nextRetryAt && Date.parse(prev.nextRetryAt) > now))
  ) {
    return false;
  }
  return true;
}

export function dailyNetworkDeferred(repo: Repository) {
  return readPersistent(
    repo,
    DAILY_DEFERRED_KEY,
    networkDeferredSchema.nullable(),
    null,
  );
}

export async function runDeadlineTick(
  repo: Repository,
  now = Date.now(),
  options?: { preflight?: NetworkPreflightProbe; forcePreflight?: boolean; release?:Pick<PatrolConfig,'enabled'|'times'> },
) {
  const { day, hhmm } = shanghaiParts(now);
  const config = getPatrolConfig(repo);
  const release=options?.release??config;
  const deadlines=config.enabled&&config.times.some(t=>t<=hhmm);
  const releases=release.enabled&&release.times.some(t=>t<=hhmm);
  const due =
    (deadlines&&isDailyTaskDue(repo, "deadlines", now)) ||
    (releases&&isDailyTaskDue(repo, "releases", now));
  if (!due) return;

  const deferred = dailyNetworkDeferred(repo);
  if (deferred && Date.parse(deferred.nextRetryAt) > now) return;

  const probe = await checkNetworkPreflight({
    probe: options?.preflight,
    force: options?.forcePreflight,
  });
  if (!probe.ok) {
    writePersistent(repo, DAILY_DEFERRED_KEY, {
      deferredReason: "network_offline",
      deferredAt: iso(now),
      nextRetryAt: iso(now + PATROL_PREFLIGHT_RETRY_MS),
    });
    return;
  }
  if (deferred) {
    repo.db.delete(v3Cache).where(eq(v3Cache.key, DAILY_DEFERRED_KEY)).run();
  }

  await Promise.all([
    deadlines&&runDailyTask(repo, "deadlines", now, async (retry) => {
      const { syncDeadlines } = await import("../deadlines");
      return (await syncDeadlines(repo, { day, retry })).failed.length;
    }),
    releases&&runDailyTask(repo, "releases", now, async (retry) => {
      const { checkReleases } = await import("../deadlines/release-watcher");
      const result = await checkReleases(repo, { retry, trigger: "auto" }, now);
      return (
        result?.items.filter(
          (item) => item.status === "error" || item.status === "syncing",
        ).length ?? 0
      );
    }),
  ]);
}

const runtime = globalThis as typeof globalThis & {
  folioPatrolTimers?: WeakMap<Repository, ReturnType<typeof setInterval>>;
};
const patrolTimers = (runtime.folioPatrolTimers ??= new WeakMap());

export function startPatrolScheduler(repo: Repository) {
  if (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_DISABLE_SCHEDULERS === "1"
  ) {
    return;
  }
  if (patrolTimers.has(repo)) return;

  const tick = () => {
    if (!repo.isOpen()) {
      const handle = patrolTimers.get(repo);
      if (handle) clearInterval(handle);
      patrolTimers.delete(repo);
      return;
    }
    void runScheduledPatrolTick(repo).catch((error) => {
      console.error("Patrol scheduler tick failed", error);
    });
    void runDeadlineTick(repo).catch((error) =>
      console.error("Release check failed", error),
    );
  };

  const timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref();
  patrolTimers.set(repo, timer);
  tick();
}
