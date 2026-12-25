import { minYear } from "@/shared/backfill-range";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { jobProgress, type Job, type JobProgress, type JobTicket } from "@/shared";
import { shanghaiDay, type Repository } from "../db";
import { jobs, scholars } from "../db/schema";
import { radarHooks } from "../connectors/registry";
import {
  executeRadar,
  initialStats,
  syncInput,
  type Checkpoint,
  type Execution,
  type Plan,
  type Registry,
  type SyncInput,
  type Transaction,
} from "./radar-sync";
import {
  backfillRequest,
  executeBackfill,
  planSlices,
  type BackfillInput,
} from "./backfill";
import { recordPatrolJobSettlement } from "./patrol-state";

type Stream = JobProgress["stream"];
type QueueInput = Omit<SyncInput, "candidates">;
type Input = Omit<QueueInput, "async"> & BackfillInput;
type Payload = {
  v: 3;
  trigger: "auto" | "manual";
  failedVenueCount: number;
  failedVenueNames: string[];
  llmFailedBatches: number;
  abortedNetwork?: boolean;
  failureKind?:
    | "aborted_network"
    | "majority_failed"
    | "zero_scanned_failed"
    | "all_failed"
    | null;
  scope: "radar";
  key: string;
  stream: Stream;
  input: Input;
  asOf: string;
  plan: Plan;
  checkpoint: Checkpoint;
  progress: JobProgress;
  stats: Execution["stats"];
  committed?: { progress: JobProgress; stats: Execution["stats"] };
  leaseUntil: string | null;
  partial: boolean;
  result: JobProgress["result"];
};

export function evaluateRadarJobFailure(
  p: Pick<JobProgress, "stream" | "totalVenues" | "failedVenues" | "scanned">,
  options?: { manualCandidates?: boolean; networkAborted?: boolean },
): { error: string | null; failureKind: Payload["failureKind"] } {
  if (options?.manualCandidates) return { error: null, failureKind: null };
  if (!p.totalVenues) {
    return { error: "没有启用的学术源或研究方向。", failureKind: null };
  }
  if (options?.networkAborted) {
    return {
      error: "检测到网络中断或系统休眠，巡检已提前熔断，恢复联网后将自动补跑。",
      failureKind: "aborted_network",
    };
  }
  if (p.stream === "latest") {
    if (p.scanned === 0 && p.failedVenues.length >= 10) {
      return {
        error: "本次巡检 0 篇扫描且大面积来源失败，恢复联网后将自动补跑。",
        failureKind: "zero_scanned_failed",
      };
    }
    if (
      (p.totalVenues >= 3 && p.failedVenues.length >= Math.ceil(p.totalVenues * 0.5)) ||
      p.failedVenues.length === p.totalVenues
    ) {
      return {
        error: "超过半数学术源采集失败，恢复联网后将自动补跑。",
        failureKind: "majority_failed",
      };
    }
    return { error: null, failureKind: null };
  }
  if (p.failedVenues.length === p.totalVenues) {
    return {
      error: "学术源采集失败，请检查来源配置。",
      failureKind: "all_failed",
    };
  }
  return { error: null, failureKind: null };
}
const leaseMs = 12_000;
const now = () => new Date().toISOString();
const lease = () => new Date(Date.now() + leaseMs).toISOString();
const pending = inArray(jobs.status, ["pending", "running"]);
const owned = and(
  eq(jobs.kind, "fetch"),
  sql`json_extract(${jobs.payload},'$.v')=3 AND json_extract(${jobs.payload},'$.scope')='radar'`,
);
const byStream = (stream: Stream) =>
  sql`json_extract(${jobs.payload},'$.stream')=${stream}`;
const sortIds = <T extends number | string>(ids?: T[]) =>
  ids && [...new Set(ids)].sort();

function prepare(repo: Repository, request: Input, manual = false): Payload {
  const asOf = shanghaiDay();
  const stream = request.stream ?? (request.year ? "backfill" : "latest");
  const input: Input = {
    stream,
    venueIds: sortIds(request.venueIds),
    directionIds: sortIds(request.directionIds),
    since: request.since?.slice(0, 10),
    missingOnly: request.missingOnly,
    year: request.year,
    mode: request.mode,
    yearFrom: request.fromYear ?? request.yearFrom,
    yearTo: request.toYear ?? request.yearTo,
    limit: request.limit,
    useLlm: request.useLlm,
    years: sortIds(request.years),
    includeClassics: request.includeClassics,
    limitPerSlice: request.limitPerSlice ?? request.maxPerSlice,
    maxPerSlice: request.maxPerSlice,
  };
  if (stream === "backfill" && !manual) {
    input.limitPerSlice ??= input.limit ?? 50;
    if (
      !request.year &&
      request.years === undefined &&
      input.yearFrom === undefined &&
      input.yearTo === undefined
    ) {
      input.yearFrom = minYear;
      input.yearTo = Number(asOf.slice(0, 4));
    }
    input.includeClassics ??= !input.venueIds?.length;
  } else {
    input.useLlm ??= true;
    if (!manual) input.limit ??= 20;
  }
  const priority = [
    "hf_papers",
    "arxiv",
    "openreview",
    "openalex",
    "custom_url",
    "dblp",
  ];
  const venues = repo
    .listVenues()
    .filter((v) => v.enabled && (!input.venueIds || input.venueIds.includes(v.id)))
    .sort(
      (a, b) => priority.indexOf(a.connectorType) - priority.indexOf(b.connectorType),
    );
  const directions = repo
    .listDirections()
    .filter(
      (d) => d.enabled && (!input.directionIds || input.directionIds.includes(d.id)),
    );
  const followed =
    stream === "latest" &&
    !manual &&
    !input.venueIds &&
    !!radarHooks().fetchFollowedScholarWorks;
  const slices =
    stream === "backfill" && !manual && !input.year
      ? planSlices(input, directions, asOf, venues)
      : undefined;
  const plan: Plan = {
    venueIds: manual ? [] : venues.map((v) => v.id),
    directionIds: directions.map((d) => d.id),
    followed,
    slices,
    sourceIds: venues.flatMap((v) => {
      const source = v.connectorConfig.sourceId;
      return v.connectorType === "openalex" &&
        typeof source === "string" &&
        /^S\d+$/i.test(source)
        ? [source]
        : [];
    }),
  };
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        input,
        asOf,
        venues.map((v) => v.updatedAt),
        directions,
        repo.profile()?.updatedAt,
        followed &&
          repo.db
            .select({ id: scholars.id })
            .from(scholars)
            .where(isNotNull(scholars.followedAt))
            .all(),
      ]),
    )
    .digest("hex");
  const progress: JobProgress = {
    jobId: randomUUID(),
    stream,
    status: "pending",
    phase: "queued",
    completedVenues: 0,
    totalVenues: slices?.length ?? plan.venueIds.length + Number(followed),
    currentVenue: null,
    scanned: 0,
    filtered: 0,
    scored: 0,
    inserted: 0,
    duplicates: 0,
    updated: 0,
    failedVenues: [],
    partial: false,
    updatedAt: now(),
    lastError: null,
    result: null,
  };
  return {
    v: 3,
    trigger: "manual",
    failedVenueCount: 0,
    failedVenueNames: [],
    llmFailedBatches: 0,
    scope: "radar",
    key,
    stream,
    input,
    asOf,
    plan,
    checkpoint: { index: 0 },
    progress,
    stats: initialStats(),
    leaseUntil: null,
    partial: false,
    result: null,
  };
}

function enqueue(
  repo: Repository,
  request: Input,
  trigger: Payload["trigger"] = "manual",
): JobTicket {
  const payload = prepare(repo, request);
  payload.trigger = trigger;
  const ticket = repo.enqueueTransaction((tx) => {
    const existing = tx
      .select({ id: jobs.id, status: jobs.status })
      .from(jobs)
      .where(
        and(owned, pending, sql`json_extract(${jobs.payload},'$.key')=${payload.key}`),
      )
      .get();
    if (!existing) {
      tx.insert(jobs)
        .values({ id: payload.progress.jobId, kind: "fetch", payload })
        .run();
      payload.plan.slices?.forEach((slice, seq) => {
        tx.run(
          sql`INSERT INTO backfill_slices(job_id,seq,venue_id,direction_id,year,provider,updated_at) VALUES(${payload.progress.jobId},${seq},${slice.venueIds?.[0] ?? null},${slice.directionId ?? null},${slice.yearFrom ?? slice.year ?? null},'auto',${now()})`,
        );
      });
    }
    return {
      jobId: existing?.id ?? payload.progress.jobId,
      status: existing?.status ?? "pending",
      stream: payload.stream,
      deduplicated: !!existing,
    };
  });
  startJobRunner(repo);
  return ticket;
}
export function enqueueRadarSync(
  repo: Repository,
  request: QueueInput = {},
  trigger: Payload["trigger"] = "manual",
) {
  return enqueue(repo, syncInput.omit({ candidates: true }).parse(request), trigger);
}
export function enqueueBackfill(repo: Repository, request: BackfillInput = {}) {
  return {
    ...enqueue(repo, { ...backfillRequest.parse(request), stream: "backfill" }),
    stream: "backfill" as const,
  };
}

export function projectJob(row: Job): JobProgress | undefined {
  if (row.kind !== "fetch" || row.payload.v !== 3 || row.payload.scope !== "radar")
    return;
  const parsed = jobProgress.safeParse(row.payload.progress);
  if (!parsed.success) return;
  return {
    ...parsed.data,
    jobId: row.id,
    status: row.status,
    updatedAt: row.updatedAt,
    lastError: row.lastError,
  };
}
export function getJob(repo: Repository, id: string) {
  const row = repo.db.select().from(jobs).where(eq(jobs.id, id)).get();
  return row && projectJob(row);
}
export function activeJobs(repo: Repository) {
  return repo.db
    .select()
    .from(jobs)
    .where(and(owned, pending))
    .orderBy(desc(jobs.createdAt))
    .all()
    .flatMap((row) => projectJob(row) ?? []);
}
export function backfillJobs(repo: Repository) {
  const latest = (active: boolean) => {
    const row = repo.db
      .select()
      .from(jobs)
      .where(
        and(
          owned,
          byStream("backfill"),
          active ? pending : inArray(jobs.status, ["failed", "succeeded"]),
        ),
      )
      .orderBy(desc(jobs.updatedAt), desc(sql`rowid`))
      .get();
    return row ? (projectJob(row) ?? null) : null;
  };
  return { activeJob: latest(true), lastJob: latest(false) };
}

function fail(tx: Transaction, row: Job, message: string) {
  const progress = projectJob(row);
  return tx
    .update(jobs)
    .set({
      status: "failed",
      lastError: message,
      payload: progress
        ? {
            ...row.payload,
            leaseUntil: null,
            progress: {
              ...progress,
              status: "failed",
              phase: "failed",
              lastError: message,
              currentVenue: null,
            },
          }
        : row.payload,
    })
    .where(eq(jobs.id, row.id))
    .returning()
    .get();
}
export function cancelJob(repo: Repository, id: string) {
  const result = repo.db.transaction(
    (tx) => {
      const row = tx.select().from(jobs).where(eq(jobs.id, id)).get();
      if (!row || !projectJob(row)) return;
      if (row.status === "pending" || row.status === "running")
        return projectJob(fail(tx, row, "已取消"));
      return projectJob(row);
    },
    { behavior: "immediate" },
  );
  if (result?.lastError === "已取消") pumps.get(repo)?.controllers.get(id)?.abort();
  return result;
}

function claim(repo: Repository, stream: Stream) {
  const eligible = and(
    owned,
    byStream(stream),
    pending,
    lte(jobs.runAt, now()),
    sql`NOT EXISTS(SELECT 1 FROM import_job_holds h WHERE h.job_id=${jobs.id} AND h.reviewed_at IS NULL)`,
  );
  if (!repo.db.select({ id: jobs.id }).from(jobs).where(eligible).get()) return;
  return repo.db.transaction(
    (tx) => {
      const rows = tx
        .select()
        .from(jobs)
        .where(eligible)
        .orderBy(jobs.runAt, sql`rowid`)
        .all();
      if (
        rows.some(
          (r) => r.status === "running" && String(r.payload.leaseUntil ?? "") > now(),
        )
      )
        return;
      for (const row of rows) {
        if (row.attempts >= 3 || !projectJob(row)) {
          fail(tx, row, "任务恢复失败，请重新启动。");
          continue;
        }
        const data = row.payload as Payload;
        const progress = data.committed?.progress ?? {
          ...data.progress,
          completedVenues: 0,
          scanned: 0,
          filtered: 0,
          scored: 0,
          inserted: 0,
          duplicates: 0,
          updated: 0,
          failedVenues: [],
          partial: false,
        };
        data.progress = {
          ...structuredClone(progress),
          status: "running",
          phase: "fetch",
          currentVenue: null,
        };
        data.stats = data.committed
          ? structuredClone(data.committed.stats)
          : initialStats();
        data.leaseUntil = lease();
        return tx
          .update(jobs)
          .set({ status: "running", attempts: row.attempts + 1, payload: data })
          .where(eq(jobs.id, row.id))
          .returning()
          .get();
      }
    },
    { behavior: "immediate" },
  );
}

function summary(data: Payload) {
  const { progress: p, stats } = data;
  return {
    scanned: p.scanned,
    fetched: stats.fetched,
    filtered: p.filtered,
    inserted: p.inserted,
    updated: p.updated,
    keptHigh: stats.keptHigh,
    keptMedium: stats.keptMedium,
    keptLow: stats.keptLow,
    failedVenues: p.failedVenues,
    scoringMode: stats.scoring.llmScored > 0 ? ("llm" as const) : ("rules" as const),
  };
}
function audit(data: Payload, manual: boolean) {
  const { input, plan, progress: p } = data;
  return {
    trigger: data.trigger,
    partial: p.partial,
    failedVenueCount: p.failedVenues.length,
    failedVenueNames: p.failedVenues.map((v) => v.abbr),
    llmFailedBatches: data.stats.scoring.failedBatches,
    abortedNetwork: Boolean(data.abortedNetwork),
    failureKind: data.failureKind ?? null,
    source: manual ? "manual" : "connectors",
    venueIds: plan.venueIds,
    year: input.year ?? null,
    since: input.since ?? null,
    limit: input.limit ?? (manual ? null : 20),
    useLlm: input.useLlm ?? true,
    duplicates: p.duplicates,
    failedVenueIds: p.failedVenues.map((v) => v.id),
    ...data.stats,
    ...summary(data),
  };
}

async function execute(
  repo: Repository,
  row: Job,
  controller: AbortController,
  data: Payload,
  inline?: { input: SyncInput; registry?: Registry },
) {
  const { signal } = controller;
  const p = data.progress;
  let written = 0;
  const guard = () =>
    and(
      eq(jobs.id, row.id),
      eq(jobs.status, "running"),
      eq(jobs.attempts, row.attempts),
      inline ? undefined : sql`json_extract(${jobs.payload},'$.leaseUntil')>${now()}`,
    );
  function persist(tx: Transaction, final = false) {
    signal.throwIfAborted();
    written = Date.now();
    p.updatedAt = now();
    data.partial = p.partial;
    data.failedVenueNames = p.failedVenues.map((v) => v.abbr);
    data.failedVenueCount = p.failedVenues.length;
    data.llmFailedBatches = data.stats.scoring.failedBatches;
    data.leaseUntil = final ? null : lease();
    const updated = tx
      .update(jobs)
      .set({
        payload: inline
          ? audit(data, !!inline.input.candidates)
          : { ...data, ...(final ? audit(data, false) : {}) },
        status: p.status,
        lastError: p.lastError,
      })
      .where(guard())
      .returning()
      .get();
    if (!updated) {
      controller.abort();
      throw new Error("任务租约已失效");
    }
    return updated;
  }
  function report(phase = p.phase, immediate = false) {
    if (!immediate && phase === p.phase && Date.now() - written < 500) return;
    p.phase = phase;
    repo.db.transaction((tx) => persist(tx), { behavior: "immediate" });
  }
  const ctx: Execution = {
    repo,
    signal,
    plan: data.plan,
    asOf: data.asOf,
    progress: p,
    stats: data.stats,
    report,
    checkpoint: data.checkpoint,
    commit(work, next) {
      repo.db.transaction(
        (tx) => {
          signal.throwIfAborted();
          work(tx);
          if (data.plan.slices && !inline) {
            const { jobId } = p,
              { index } = ctx.checkpoint;
            const pageKey = JSON.stringify(ctx.checkpoint);
            const seen = p.scanned - (data.committed?.progress.scanned ?? 0);
            const added =
              p.inserted +
              p.updated -
              (data.committed?.progress.inserted ?? 0) -
              (data.committed?.progress.updated ?? 0);
            const provider =
              next.journal || ctx.checkpoint.journal ? "crossref" : "auto";
            tx.run(
              sql`INSERT OR IGNORE INTO backfill_slices(job_id,seq) VALUES(${jobId},${index})`,
            );
            tx.run(
              sql`INSERT INTO backfill_page_receipts VALUES(${jobId},${index},${provider},${pageKey},${seen})`,
            );
            tx.run(
              sql`UPDATE backfill_slices SET provider=${provider},page_no=page_no+1, cursor=${JSON.stringify(next)}, remaining=${next.remaining ?? null},scanned=scanned+${seen},matched=matched+${added},updated_at=${now()},status=${next.index > index ? "processed" : "running"} WHERE job_id=${jobId} AND seq=${index}`,
            );
          }
          ctx.checkpoint = data.checkpoint = next;
          data.committed = structuredClone({ progress: p, stats: data.stats });
          // The guarded update fences every page write, including its cursor.
          persist(tx);
        },
        { behavior: "immediate" },
      );
    },
  };
  const heartbeat = setInterval(() => {
    try {
      report(p.phase, true);
    } catch {
      controller.abort();
    }
  }, 3000);
  try {
    if (data.plan.slices) await executeBackfill(ctx, data.input);
    else if (!ctx.checkpoint.index)
      await executeRadar(ctx, inline?.input ?? data.input, inline?.registry);
    const evaluated = evaluateRadarJobFailure(p, {
      manualCandidates: Boolean(inline?.input.candidates),
      networkAborted: Boolean(ctx.networkAborted),
    });
    const error = evaluated.error;
    data.abortedNetwork = Boolean(ctx.networkAborted);
    data.failureKind = evaluated.failureKind;
    p.status = error ? "failed" : "succeeded";
    p.phase = error ? "failed" : "done";
    p.lastError = error;
    p.currentVenue = null;
    data.result = p.result = summary(data);
    const job = repo.db.transaction((tx) => persist(tx, true), {
      behavior: "immediate",
    });
    if (p.stream === "latest" && !inline) {
      try {
        recordPatrolJobSettlement(repo, {
          jobId: row.id,
          trigger: data.trigger,
          status: p.status,
          inserted: p.inserted,
          abortedNetwork: data.abortedNetwork,
          failureKind: data.failureKind,
        });
      } catch (stateError) {
        console.error("Could not update patrol state after job settlement", stateError);
      }
    }
    return { job, ...summary(data) };
  } catch (error) {
    if (!signal.aborted && repo.isOpen()) {
      repo.db.transaction(
        (tx) => {
          const current = tx.select().from(jobs).where(guard()).get();
          if (current) fail(tx, current, "巡检中断，已提交的分片已保留。");
        },
        { behavior: "immediate" },
      );
      if (p.stream === "latest" && !inline) {
        try {
          recordPatrolJobSettlement(repo, {
            jobId: row.id,
            trigger: data.trigger,
            status: "failed",
            inserted: p.inserted,
            abortedNetwork: Boolean(ctx.networkAborted),
            failureKind: ctx.networkAborted ? "aborted_network" : null,
          });
        } catch {
          // Best-effort patrol state update on crash.
        }
      }
    }
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

export async function runInline(
  repo: Repository,
  input: SyncInput & BackfillInput,
  registry?: Registry,
) {
  const data = prepare(repo, input, !!input.candidates);
  data.progress.status = "running";
  const row = repo.db
    .insert(jobs)
    .values({
      id: data.progress.jobId,
      kind: input.candidates ? "score" : "fetch",
      status: "running",
      attempts: 1,
      payload: audit(data, !!input.candidates),
    })
    .returning()
    .get();
  return execute(repo, row, new AbortController(), data, { input, registry });
}

type Pump = {
  controllers: Map<string, AbortController>;
  busy: Set<Stream>;
  kick: () => void;
};
const runtime = globalThis as typeof globalThis & {
  folioPumps?: WeakMap<Repository, Pump>;
};
const pumps = (runtime.folioPumps ??= new WeakMap<Repository, Pump>());
export function startJobRunner(repo: Repository) {
  const current = pumps.get(repo);
  if (current) {
    setImmediate(current.kick);
    return;
  }
  const busy = new Set<Stream>();
  const controllers = new Map<string, AbortController>();
  function kick() {
    if (!repo.isOpen()) {
      clearInterval(timer);
      return;
    }
    for (const stream of ["latest", "backfill"] as const) {
      if (busy.has(stream)) continue;
      let row;
      try {
        row = claim(repo, stream);
      } catch {
        continue;
      }
      if (!row) continue;
      const controller = new AbortController();
      const { id } = row;
      controllers.set(id, controller);
      busy.add(stream);
      void execute(repo, row, controller, row.payload as Payload)
        .catch(() => {
          // Cancellation and executor errors are durable. A lost lease is reclaimed on a later tick.
        })
        .finally(() => {
          controllers.delete(id);
          busy.delete(stream);
          setImmediate(kick);
        });
    }
  }
  const timer = setInterval(kick, 2000);
  timer.unref();
  pumps.set(repo, { controllers, busy, kick });
  setImmediate(kick);
}
