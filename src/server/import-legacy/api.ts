import { legacyCleanupInput } from "@/shared/legacy-copies";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { managed } from "./storage";
import { activate, inspect, rollback, stage, listCopies, cleanupCopies } from "./index";
import { control, acquire } from "../desktop/control";
import { body, endpoint, InvalidInput } from "../v7-http";
type Job = {
  state: string;
  completed?: number;
  controller: AbortController;
  report?: Awaited<ReturnType<typeof stage>>;
};
const rootGlobal = globalThis as typeof globalThis & {
  legacyImports?: {
    handles: Map<string, { path: string; until: number }>;
    jobs: Map<string, Job>;
  };
};
const runtime = (rootGlobal.legacyImports ??= { handles: new Map(), jobs: new Map() });
function prune() {
  const now = Date.now();
  for (const [id, handle] of runtime.handles)
    if (handle.until <= now) runtime.handles.delete(id);
  for (const [id, job] of runtime.jobs)
    if (
      job.completed !== undefined &&
      (job.completed + (job.state === "ready" ? 30 : 10) * 60_000 <= now ||
        runtime.jobs.size > 32)
    )
      runtime.jobs.delete(id);
}
export function importRequest(op: string, request: Request) {
  return endpoint(async (repo) => {
    const native = control(),
      root = process.env.OPENFOLIO_LIBRARY_ROOT;
    if (!root) throw new InvalidInput("未选择桌面文库");
    prune();
    const rollbackAvailable = (runId: unknown) =>
      typeof runId === "string" &&
      (!managed(root) || process.env.FOLIO_DATA_DIR === join(root, "restored-" + runId));
    if (op === "copies" || op === "cleanup") {
      const input =
        op === "cleanup" ? await body(request, legacyCleanupInput) : undefined;
      const release = acquire("library");
      try {
        return await (input ? cleanupCopies(root, input) : listCopies(root));
      } finally {
        release();
      }
    }
    if (op === "resume") {
      const { runId } = await body(
        request,
        z.strictObject({ runId: z.uuid(), confirm: z.literal(true) }),
      );
      const release = acquire("library");
      try {
        if (
          !repo.client
            .prepare(
              `UPDATE workspace_state SET jobs_paused=0 WHERE id=1
     AND origin='import' AND jobs_paused=1
     AND ?=(SELECT id FROM import_runs ORDER BY rowid DESC LIMIT 1)`,
            )
            .run(runId).changes
        )
          throw new InvalidInput("不是当前暂停的导入文库", undefined, 409);
        // Copied jobs retain their individual holds. Never replay their effects implicitly.
        return { ok: true, restartRequired: true };
      } finally {
        release();
      }
    }
    if (op === "status" && !new URL(request.url).searchParams.has("jobId")) {
      const row = repo.client
        .prepare("SELECT origin,jobs_paused AS paused FROM workspace_state")
        .get() as { origin: string; paused: number } | undefined;
      const runId =
        repo.client
          .prepare("SELECT id FROM import_runs ORDER BY rowid DESC LIMIT 1")
          .pluck()
          .get() ?? null;
      const pendingReview = repo.client
        .prepare("SELECT COUNT(*) FROM import_job_holds WHERE reviewed_at IS NULL")
        .pluck()
        .get();
      return {
        origin: row?.origin ?? "existing",
        jobsPaused: Boolean(row?.paused),
        rollbackAvailable: rollbackAvailable(runId),
        runId,
        pendingReview,
      };
    }
    if (op === "inspect") {
      const { path } = z
        .object({ path: z.string().min(1) })
        .parse(await native("choose_library"));
      const report = inspect(path),
        sourceHandle = randomUUID();
      runtime.handles.clear();
      runtime.handles.set(sourceHandle, { path, until: Date.now() + 300000 });
      return { sourceHandle, ...report };
    }
    if (op === "start") {
      const { sourceHandle } = await body(
        request,
        z.strictObject({ sourceHandle: z.uuid() }),
      );
      const source = runtime.handles.get(sourceHandle);
      if (!source || source.until < Date.now()) throw new InvalidInput("请选择来源");
      const release = acquire("import");
      runtime.handles.delete(sourceHandle);
      const jobId = randomUUID(),
        job: Job = { state: "copying", controller: new AbortController() };
      runtime.jobs.set(jobId, job);
      void stage(source.path, root, job.controller.signal)
        .then((report) => {
          job.report = report;
          job.state = "ready";
        })
        .catch(() => {
          job.state = job.controller.signal.aborted ? "cancelled" : "failed";
        })
        .finally(() => {
          job.completed = Date.now();
          prune();
          release();
          setTimeout(prune, (job.state === "ready" ? 30 : 10) * 60_000).unref();
        });
      return Response.json({ jobId }, { status: 202 });
    }
    if (op === "status" || op === "cancel") {
      const jobId =
        op === "status"
          ? new URL(request.url).searchParams.get("jobId")
          : (await body(request, z.strictObject({ jobId: z.uuid() }))).jobId;
      const job = jobId && runtime.jobs.get(jobId);
      if (!job) return;
      if (op === "cancel") job.controller.abort();
      return { jobId, status: job.state, ...job.report };
    }
    const { runId } = await body(request, z.strictObject({ runId: z.uuid() }));
    if (op === "rollback" && !rollbackAvailable(runId))
      throw new InvalidInput(
        "请退出新版并另存完整文库，再用旧版打开原库。两版的编辑不会自动合并。",
        undefined,
        409,
      );
    const release = acquire("library");
    try {
      if ((repo.client.pragma("wal_checkpoint(FULL)") as { busy: number }[])[0].busy)
        throw new InvalidInput("文库正在写入", undefined, 409);
      return await (op === "activate" ? activate : rollback)(root, runId);
    } finally {
      release();
    }
  });
}
