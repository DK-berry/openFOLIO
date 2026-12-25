import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  chatEventV7,
  chatTurnV7,
  type PlanStep,
  type ToolActivityItem,
  type ChatEventV7,
} from "@/shared/steward-v7";
import { body, endpoint, getId, InvalidInput, type Context } from "../v7-http";
import type { Repository } from "../db";
import {
  createSteward,
  toolDisplayName,
  stewardToolDefinitions,
  type TurnOptions,
} from "./steward";
import { createArtifact } from "../synthesis/artifacts";
import { suggestMemory } from "./memory";

const live = globalThis as typeof globalThis & {
  folioActiveRuns?: Map<string, AbortController>;
};
const active = (live.folioActiveRuns ??= new Map());
const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const now = () => new Date().toISOString();
const readOnly = new Set([
  "get_workspace_summary",
  "list_directions",
  "list_venues",
  "get_research_profile",
  "list_radar_items",
  "search_library_papers",
  "get_latest_sync_report",
  "list_scholars",
  "get_academic_pulse",
  "search_library_deep",
  "compare_papers",
  "check_venue_coverage",
  "export_paper_citation",
  "translate_paper_abstract",
  "summarize_news_today",
  "navigate_to_page",
]);
export const controlledTools = new Map(
  stewardToolDefinitions.map(({ function: tool }) => [
    tool.name,
    { requiresGrant: !readOnly.has(tool.name) },
  ]),
);
type Run = {
  id: string;
  state: string;
  next_seq: number;
  input_hash: string;
  plan_json: string | null;
  updated_at: string;
};
const lookup = (repo: Repository, id: string) =>
  repo.client.prepare("SELECT * FROM steward_runs WHERE id=?").get(id) as
    | Run
    | undefined;

function publish(repo: Repository, id: string, event: ChatEventV7, state?: string) {
  const e = chatEventV7.parse(event),
    db = repo.client;
  db.transaction(() => {
    const row = db
      .prepare(
        "UPDATE steward_runs SET state=COALESCE(?,state),plan_json=COALESCE(?,plan_json),updated_at=?,next_seq=next_seq+1 WHERE id=? AND state IN ('running','waiting') RETURNING next_seq AS seq",
      )
      .get(
        state ?? null,
        e.type === "plan_update" ? JSON.stringify(e.steps) : null,
        now(),
        id,
      ) as { seq: number } | undefined;
    if (row)
      db.prepare("INSERT INTO steward_events VALUES(?,?,?,?,?)").run(
        id,
        row.seq,
        e.type,
        JSON.stringify(e),
        now(),
      );
  })();
}
export function recoverRuns(repo: Repository) {
  const db = repo.client;
  for (const { id } of db
    .prepare("SELECT id FROM steward_runs WHERE state IN ('running','waiting')")
    .all() as { id: string }[]) {
    if (active.has(id)) continue;
    db.transaction(() => {
      db.prepare(
        "UPDATE tool_effects SET state='unknown' WHERE run_id=? AND state='started'",
      ).run(id);
      db.prepare(
        "UPDATE action_grants SET decision='expired',consumed_at=? WHERE run_id=? AND consumed_at IS NULL",
      ).run(now(), id);
      db.prepare(
        "UPDATE steward_steps SET status='interrupted' WHERE run_id=? AND status='running'",
      ).run(id);
      publish(
        repo,
        id,
        { type: "error", reason: "执行已中断，请核对已完成的操作后重新发起。" },
        "interrupted",
      );
    })();
  }
}

function confirmPreview(repo: Repository, name: string, args: unknown) {
  const input = z
    .object({
      paperId: z.string().optional(),
      venueId: z.string().optional(),
      venue: z.string().optional(),
      abbr: z.string().optional(),
      fromYear: z.number().optional(),
      toYear: z.number().optional(),
      year: z.number().optional(),
      yearFrom: z.number().optional(),
      yearTo: z.number().optional(),
    })
    .safeParse(args).data;
  const target = input?.paperId
    ? repo.getPaper(input.paperId)?.title
    : input?.venueId
      ? repo.client
          .prepare("SELECT abbr FROM venues WHERE id=?")
          .pluck()
          .get(input.venueId)
      : (input?.venue ?? input?.abbr);
  const years =
    input?.year ??
    (input?.fromYear && input?.toYear
      ? [input.fromYear, input.toYear].join("–")
      : input?.yearFrom && input?.yearTo
        ? [input.yearFrom, input.yearTo].join("–")
        : null);
  return [toolDisplayName(name), target && String(target).slice(0, 64), years]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 105);
}

async function authorize(
  repo: Repository,
  id: string,
  callId: string,
  name: string,
  args: unknown,
  signal: AbortSignal,
) {
  const tool = controlledTools.get(name);
  if (!tool) return false;
  if (!tool.requiresGrant) return true;
  const db = repo.client,
    grant = randomUUID(),
    spec = hash([id, callId, name, args]),
    expires = Date.now() + 60000;
  db.transaction(() => {
    const preview = confirmPreview(repo, name, args);
    db.prepare(
      "INSERT INTO action_grants(id,run_id,call_id,spec_hash,scope,preview_zh,expires_at) VALUES(?,?,?,?,?,?,?)",
    ).run(grant, id, callId, spec, name, preview, new Date(expires).toISOString());
    const plan = JSON.parse(lookup(repo, id)?.plan_json ?? "[]") as PlanStep[];
    const step = plan.find((s) => s.id === callId);
    if (step) step.detail = "等待确认 · " + preview;
    publish(repo, id, { type: "plan_update", steps: plan }, "waiting");
  })();
  while (!signal.aborted && Date.now() < expires) {
    const item = db
      .prepare("SELECT decision FROM action_grants WHERE id=?")
      .get(grant) as { decision: string | null };
    if (item.decision === "deny") {
      db.transaction(() => {
        db.prepare(
          "UPDATE action_grants SET consumed_at=? WHERE id=? AND consumed_at IS NULL",
        ).run(now(), grant);
        db.prepare(
          "UPDATE steward_runs SET state='running' WHERE id=? AND state='waiting'",
        ).run(id);
      }).immediate();
      throw Error("USER_DENIED");
    }
    if (item.decision) break;
    await delay(120, undefined, { signal });
  }
  signal.throwIfAborted();
  return db
    .transaction(() => {
      const granted =
        db
          .prepare(
            "UPDATE action_grants SET consumed_at=? WHERE id=? AND spec_hash=? AND expires_at>? AND decision='approve' AND consumed_at IS NULL",
          )
          .run(now(), grant, spec, now()).changes === 1;
      db.prepare(
        "UPDATE steward_runs SET state='running' WHERE id=? AND state='waiting'",
      ).run(id);
      if (granted)
        db.prepare("INSERT INTO tool_effects VALUES(?,?,?,'started',NULL,?)").run(
          spec,
          id,
          callId,
          now(),
        );
      return granted;
    })
    .immediate();
}

const output = z.object({
  ok: z.boolean(),
  summary: z.string(),
  data: z.unknown().optional(),
});
const rowSchema = z.object({
  id: z.string().optional(),
  paperId: z.string().optional(),
  title: z.string().optional(),
  name: z.string().optional(),
  brief: z.string().nullish(),
  abstract: z.string().nullish(),
});
function display(repo: Repository, data: unknown) {
  const obj = z.record(z.string(), z.unknown()).safeParse(data).data;
  const rows = Array.isArray(data)
    ? data
    : ([
        obj?.items,
        obj?.papers,
        obj?.rows,
        obj?.sources,
        obj?.venues,
        obj?.results,
        obj?.scholars,
      ].find(Array.isArray) ?? []);
  return rows.slice(0, 20).flatMap((value) => {
    const r = rowSchema.safeParse(value).data;
    if (!r || !(r.title || r.name)) return [];
    const id = r.paperId ?? r.id;
    return [
      {
        title: (r.title ?? r.name ?? "").slice(0, 300),
        paperId: id && repo.getPaper(id) ? id : undefined,
        subtitle: (r.brief ?? r.abstract)?.slice(0, 200),
      },
    ];
  });
}

async function execute(
  repo: Repository,
  id: string,
  conversationId: string,
  message: string,
  opts: TurnOptions,
  controller: AbortController,
) {
  const db = repo.client;
  const steps: PlanStep[] = [
    { id: "prepare", title: "理解研究问题", status: "done" },
    { id: "answer", title: "整理回答", status: "pending" },
  ];
  const activities: ToolActivityItem[] = [],
    artifacts: string[] = [];
  let callId = "",
    start = 0,
    details: ReturnType<typeof display> = [];
  const emit = (event: ChatEventV7) => publish(repo, id, event);
  const plan = () => emit({ type: "plan_update", steps });
  try {
    const turn = await createSteward(repo, { conversationId }).turn(message, {
      ...opts,
      timeoutMs: 180000,
      signal: controller.signal,
      authorize: (name, args, signal) =>
        authorize(repo, id, callId, name, args, signal),
      onResult(name, result) {
        const parsed = output.parse(result);
        db.prepare(
          "UPDATE tool_effects SET state=?,receipt_json=?,updated_at=? WHERE run_id=? AND call_id=?",
        ).run(
          parsed.ok ? "committed" : "failed",
          JSON.stringify({ ok: parsed.ok }),
          now(),
          id,
          callId,
        );
        details = display(repo, parsed.data);
        if (
          !parsed.ok ||
          ![
            "compare_papers",
            "extract_research_matrix",
            "run_evidence_synthesis",
          ].includes(name)
        )
          return;
        const matrix = name !== "run_evidence_synthesis";
        const cell = (s: string) => s.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
        const table =
          matrix && details.length
            ? [
                "| 文献 | 证据摘要 |",
                "|---|---|",
                ...details.map(
                  (d) =>
                    "| " + cell(d.title) + " | " + cell(d.subtitle ?? "见原文") + " |",
                ),
              ].join("\n") + "\n\n"
            : "";
        const artifact = createArtifact(
          repo,
          {
            kind: matrix ? "comparison_matrix" : "literature_brief",
            title: matrix ? "文献对比" : "文献综述",
            summary: parsed.summary.slice(0, 400),
            markdown: (table + parsed.summary).slice(0, 120000),
            paperIds: details.flatMap((d) => (d.paperId ? [d.paperId] : [])),
          },
          { runId: id, callId },
        );
        artifacts.push(artifact.id);
        emit({ type: "artifact", artifact });
      },
      onEvent(event) {
        if (event.type === "meta") {
          emit(event);
          plan();
        }
        if (event.type === "delta") emit(event);
        if (event.type === "tool_start") {
          callId = randomUUID();
          start = Date.now();
          details = [];
          db.prepare(
            "INSERT INTO steward_steps(run_id,call_id,tool,status) VALUES(?,?,?,'running')",
          ).run(id, callId, event.tool);
          if (steps.length < 10)
            steps.splice(-1, 0, {
              id: callId,
              title: event.labelZh.slice(0, 120),
              status: "in_progress",
            });
          plan();
          emit({ ...event, callId, intentSummaryZh: event.labelZh });
        }
        if (event.type === "tool_done") {
          const elapsedMs = Math.max(0, Date.now() - start),
            status = event.ok ? "done" : "failed";
          const summary = /^\s*[[{]/.test(event.summary)
            ? event.labelZh + (event.ok ? "已完成" : "未完成")
            : event.summary;
          const item = {
            callId,
            tool: event.tool,
            labelZh: event.labelZh,
            ok: event.ok,
            summary,
            elapsedMs,
            displayItems: details,
          };
          activities.push(item);
          const step = steps.find((s) => s.id === callId);
          if (step)
            Object.assign(step, { status, elapsedMs, detail: summary.slice(0, 240) });
          db.prepare(
            "UPDATE steward_steps SET status=?,public_summary_json=?,elapsed_ms=? WHERE run_id=? AND call_id=?",
          ).run(status, JSON.stringify(item), elapsedMs, id, callId);
          emit({ ...item, type: "tool_done" });
          plan();
        }
      },
    });
    const failed =
      controller.signal.aborted || turn.modelInfo?.executionMode === "error";
    steps[steps.length - 1].status = failed ? "failed" : "done";
    plan();
    const preference = /^(?:请)?记住(?:我)?[，。：:\s]*(.{1,300})$/u.exec(message);
    if (preference && !failed) {
      const suggestion = suggestMemory(
        repo,
        {
          category: "direction",
          content: preference[1],
          reason: "来自本轮对话中明确提出的偏好",
        },
        "steward_chat",
      );
      if (suggestion) emit({ type: "memory_suggestion", suggestion });
    }
    const safe = chatTurnV7.parse({
      ...turn,
      toolCalls: [],
      steps,
      artifactIds: artifacts,
      toolActivities: activities,
    });
    db.transaction(() => {
      db.prepare(
        "UPDATE steward_turns SET result_json=? WHERE conversation_id=? AND turn_id=?",
      ).run(JSON.stringify(safe), conversationId, opts.turnId);
      if (failed)
        publish(
          repo,
          id,
          {
            type: "error",
            reason: turn.modelInfo?.errorReason ?? "执行已停止",
            turn: safe,
          },
          controller.signal.aborted ? "cancelled" : "failed",
        );
      else publish(repo, id, { type: "done", turn: safe }, "done");
    })();
  } catch {
    if (repo.isOpen())
      publish(
        repo,
        id,
        {
          type: "error",
          reason: controller.signal.aborted ? "已取消" : "执行中断，请核对操作记录",
        },
        controller.signal.aborted ? "cancelled" : "failed",
      );
  } finally {
    active.delete(id);
    if (repo.isOpen())
      db.prepare(
        "UPDATE action_grants SET consumed_at=?,decision=coalesce(decision,'expired') WHERE run_id=? AND consumed_at IS NULL",
      ).run(now(), id);
  }
}

export function eventStream(repo: Repository, id: string, r: Request) {
  const run = lookup(repo, id);
  if (!run) throw new InvalidInput("任务不存在", undefined, 404);
  const ndjson = r.headers.get("accept")?.includes("application/x-ndjson");
  const after =
    new URL(r.url).searchParams.get("after") ?? r.headers.get("last-event-id") ?? "0";
  if (!/^\d{1,12}$/.test(after) || Number(after) > run.next_seq)
    throw new InvalidInput("事件游标无效");
  let cursor = Number(after),
    stopped = false;
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async pull(c) {
      while (!stopped && !r.signal.aborted && repo.isOpen()) {
        const rows = repo.client
          .prepare(
            "SELECT seq,type,payload_json AS json FROM steward_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 32",
          )
          .all(id, cursor) as { seq: number; type: string; json: string }[];
        if (rows.length) {
          for (const e of rows) {
            cursor = e.seq;
            c.enqueue(
              enc.encode(
                ndjson
                  ? e.json + "\n"
                  : "id: " +
                      cursor +
                      "\nevent: " +
                      e.type +
                      "\ndata: " +
                      e.json +
                      "\n\n",
              ),
            );
          }
          return;
        }
        if (!active.has(id)) break;
        await delay(80);
      }
      if (!stopped) c.close();
    },
    cancel() {
      stopped = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type":
        (ndjson ? "application/x-ndjson" : "text/event-stream") + "; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Folio-Run-Id": id,
      "X-Folio-Events": "v7",
    },
  });
}
export function startRun(
  repo: Repository,
  r: Request,
  message: string,
  conversationId = "local",
  opts: TurnOptions = {},
) {
  const turnId = opts.turnId ?? randomUUID();
  const digest = hash([
    message,
    opts.paperContext,
    opts.channel,
    opts.provider,
    opts.model,
    opts.effort,
  ]);
  const existing = repo.client
    .prepare("SELECT * FROM steward_runs WHERE conversation_id=? AND turn_id=?")
    .get(conversationId, turnId) as Run | undefined;
  if (existing) {
    if (existing.input_hash !== digest)
      throw new InvalidInput("此轮请求与原请求不同", undefined, 409);
    return eventStream(repo, existing.id, r);
  }
  // Refuse to resurrect either a cleared turn or a v6 turn under a new protocol.
  if (
    repo.client
      .prepare("SELECT 1 FROM steward_turns WHERE conversation_id=? AND turn_id=?")
      .get(conversationId, turnId)
  )
    throw new InvalidInput("此轮请求已处理", undefined, 409);
  const after =
    new URL(r.url).searchParams.get("after") ?? r.headers.get("last-event-id") ?? "0";
  if (!/^0{1,12}$/.test(after)) throw new InvalidInput("新任务没有历史事件");
  const id = randomUUID(),
    controller = new AbortController();
  repo.client
    .prepare(
      "INSERT INTO steward_runs(id,conversation_id,turn_id,input_hash,state,route_json,created_at,updated_at) VALUES(?,?,?,?,'running',?,?,?)",
    )
    .run(
      id,
      conversationId,
      turnId,
      digest,
      JSON.stringify({ channel: opts.channel, model: opts.model, effort: opts.effort }),
      now(),
      now(),
    );
  active.set(id, controller);
  void execute(repo, id, conversationId, message, { ...opts, turnId }, controller);
  return eventStream(repo, id, r);
}
export const events = (r: Request, c: Context) =>
  endpoint(async (repo) => eventStream(repo, await getId(c), r));
export const status = (_: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c),
      run = lookup(repo, id);
    if (!run) return;
    const grant =
      repo.client
        .prepare(
          "SELECT id AS grantId,call_id AS callId,scope AS tool,preview_zh AS previewZh,expires_at AS expiresAt FROM action_grants WHERE run_id=? AND expires_at>? AND consumed_at IS NULL AND decision IS NULL",
        )
        .get(id, now()) ?? null;
    return {
      id,
      state: run.state,
      lastSeq: run.next_seq,
      steps: JSON.parse(run.plan_json ?? "[]"),
      grant,
    };
  });
export const confirm = (r: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c),
      v = await body(
        r,
        z.strictObject({ grantId: z.uuid(), decision: z.enum(["approve", "deny"]) }),
      );
    if (
      !repo.client
        .prepare(
          "UPDATE action_grants SET decision=? WHERE run_id=? AND id=? AND expires_at>? AND consumed_at IS NULL AND decision IS NULL AND EXISTS(SELECT 1 FROM steward_runs WHERE id=? AND state='waiting' AND cancel_requested_at IS NULL)",
        )
        .run(v.decision, id, v.grantId, now(), id).changes
    )
      throw new InvalidInput("授权已过期或已处理", undefined, 409);
    return { ok: true };
  });
export const cancel = (_: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c);
    if (!lookup(repo, id)) return;
    repo.client
      .prepare(
        "UPDATE steward_runs SET cancel_requested_at=? WHERE id=? AND state IN ('running','waiting')",
      )
      .run(now(), id);
    active.get(id)?.abort();
    return { ok: true };
  });
