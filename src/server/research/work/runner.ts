import { onResume, onStop, stopping, track } from "../../lifecycle";
import type { DigestDeltaV1 } from "@/shared/work-items-v1";
import type { Repository } from "../../db";
import {
  ensurePaperPageIndex,
  needsAttachmentBackfill,
  needsPageIndexBackfill,
} from "../../pipeline/pdf";
import { scheduleReaderEcho } from "../../reader-companion/echo";
import { publish } from "./artifacts";
import { extract, matches, material, revision, unmet, type Extracted } from "./evidence";
import { requestDecision } from "./gates";
import { claim, failClaim, guarded, leaseMs, reserve, settle, type Claim } from "./lease";
import { hash, modelRoute, now, record } from "./store";
import { consumeDelta, drainWatches, readDelta } from "./watches";
import { connectWatchWakes } from "./outbox";

type Result = { summary: string; output?: unknown; tokens?: number; digest?: string };
function extracts(repo: Repository, c: Claim): Extracted[] {
  return repo.client
    .prepare(
      "SELECT output_json FROM work_steps WHERE item_id=? AND kind='extract' ORDER BY position",
    )
    .pluck()
    .all(c.item.id)
    .map((v) => JSON.parse(String(v)));
}
function output(repo: Repository, c: Claim, step: string) {
  return JSON.parse(
    String(
      repo.client
        .prepare("SELECT output_json FROM work_steps WHERE item_id=? AND step_key=?")
        .pluck()
        .get(c.item.id, step),
    ),
  );
}
function current(repo: Repository, c: Claim) {
  return c.spec.paperIds.map((id) => revision(repo.getPaper(id)));
}
async function execute(repo: Repository, c: Claim, signal: AbortSignal): Promise<Result> {
  const { spec } = c;
  const en = spec.output?.locale === "en-US";
  switch (c.kind) {
    case "plan":
      return {
        summary: spec.watchId
          ? (en ? "Review the watch window" : "按订阅窗口整理")
          : en ? `Papers: ${spec.paperIds.length} · Columns: ${spec.columns.length}`
          : "核对 " + spec.paperIds.length + " 篇文献 · " + spec.columns.length + " 列",
        digest: hash(spec),
      };
    case "retrieve": {
      for (const paperId of spec.paperIds) {
        signal.throwIfAborted();
        const paper = repo.getPaper(paperId);
        if (paper && (needsAttachmentBackfill(paper) || needsPageIndexBackfill(paper))) {
          await ensurePaperPageIndex(repo, paper);
        }
      }
      return {
        summary: en
          ? (spec.watchId ? "Watch located" : "Library sources located")
          : (spec.watchId ? "已定位订阅" : "已定位文库来源"),
        output: current(repo, c),
      };
    }
    case "extract": {
      const index = Number(c.step.split(":")[1]);
      const route = modelRoute(spec);
      const enabled =
        route &&
        route.digest === c.item.route_digest &&
        !c.uncertain &&
        output(repo, c, "retrieve")[index] === revision(repo.getPaper(spec.paperIds[index]));
      const result = await extract(
        repo,
        spec,
        index,
        enabled
          ? { config: route.config, signal, reserve: (n) => reserve(repo, c, n) }
          : undefined,
      );
      return {
        ...result,
        digest: result.output.stamp,
        summary:
          c.uncertain || result.tokens === 0
            ? (en ? "Usage unknown. Local evidence retained." : "调用计量未知，已保留本地证据")
            : result.tokens
              ? (en ? "Checked the model’s selected evidence" : "已核对模型所选原文")
              : (en ? "Local check · " : "本地核对 · ") + result.output.row.pdfStatus,
      };
    }
    case "digest": {
      const delta = readDelta(repo, spec.watchId!, spec.output);
      if (!delta) throw Error("Unavailable subscription");
      return { summary: delta.summaryLines[0], output: delta, digest: hash(delta) };
    }
    case "verify": {
      if (spec.watchId) {
        const delta: DigestDeltaV1 = output(repo, c, "digest");
        if (hash(delta) !== hash(readDelta(repo, spec.watchId, spec.output))) throw Error("Window changed");
        return { summary: en ? "Change window verified" : "已核对增量窗口" };
      }
      const parts = extracts(repo, c);
      for (const p of parts) {
        signal.throwIfAborted();
        const source = await material(repo.getPaper(p.row.paperId));
        if (source.stamp !== p.stamp || source.digest !== p.digest) throw Error("Source changed");
        for (const s of p.sources) {
          signal.throwIfAborted();
          if (!(await matches(s, source)) || source.proof(s) !== p.proofs?.[s.ordinal])
            throw Error("Source changed");
        }
        if (source.stamp !== revision(repo.getPaper(p.row.paperId))) throw Error("Source changed");
      }
      return { summary: en ? "Sources and attachments verified" : "已复核来源与附件", digest: hash(parts.map((p) => p.stamp)) };
    }
    case "assemble":
      return { summary: en ? "Output assembled" : "已整理交付物" };
  }
}
function finish(repo: Repository, c: Claim, result: Result) {
  guarded(repo, c, () => {
    const db = repo.client,
      id = c.item.id;
    settle(repo, c, result.tokens);
    let state = "succeeded";
    if (c.kind === "assemble") {
      const parts = extracts(repo, c);
      const delta: DigestDeltaV1 | undefined = c.spec.watchId
        ? output(repo, c, "digest")
        : undefined;
      if (!delta && hash(parts.map((p) => p.stamp)) !== hash(current(repo, c)))
        throw Error("Source changed");
      if (delta) {
        if (hash(delta) !== hash(readDelta(repo, delta.watchId, c.spec.output))) throw Error("Window changed");
        if (delta.items.length) consumeDelta(repo, delta.watchId, delta.windowEnd);
      }
      const artifact = publish(repo, c.item, c.spec, parts, delta);
      const misses = unmet(
        c.spec,
        parts.map((p) => p.row),
      );
      const gated = misses > 0 && !c.spec.doneCriteria.allowDeliveryWithGaps;
      if (gated) {
        state = "waiting_gate";
        result.summary = c.spec.output?.locale === "en-US" ? "Review gaps" : "等待确认缺口";
        requestDecision(repo, c.item, misses, artifact.fingerprint);
      }
      const outcome = gated ? "needs_you" : delta?.partial ? "partial" : "delivered";
      db.prepare("UPDATE work_items SET artifact_id=?,state=?,updated_at=? WHERE id=?").run(
        artifact.id,
        outcome,
        now(),
        id,
      );
      if (!gated) record(repo, id, outcome, result.summary);
      // The artifact now owns the verified excerpts. Keep only step receipts.
      if (!gated) db.prepare("UPDATE work_steps SET output_json=NULL WHERE item_id=?").run(id);
    } else record(repo, id, "step_completed", result.summary);
    db.prepare(
      `UPDATE work_steps SET state=?,lease_until=NULL,input_digest=?,output_json=?,summary=?,updated_at=?
 WHERE item_id=? AND step_key=?`,
    ).run(
      state,
      result.digest ?? null,
      JSON.stringify(result.output) ?? null,
      result.summary,
      now(),
      id,
      c.step,
    );
  });
}
async function run(repo: Repository, c: Claim) {
  const controller = new AbortController();
  const pulse = setInterval(() => {
    try {
      const renewed = guarded(
        repo,
        c,
        () =>
          repo.client
            .prepare("UPDATE work_steps SET lease_until=? WHERE item_id=? AND step_key=?")
            .run(Date.now() + leaseMs, c.item.id, c.step).changes,
      );
      if (!renewed) controller.abort();
    } catch {
      controller.abort();
    }
  }, leaseMs / 3);
  pulse.unref();
  try {
    const result = await execute(repo, c, controller.signal);
    if (!controller.signal.aborted) finish(repo, c, result);
  } catch {
    if (!controller.signal.aborted) failClaim(repo, c);
  } finally {
    clearInterval(pulse);
  }
}

export async function drainWork(repo: Repository) {
  while (!stopping() && repo.isOpen()) {
    const c = claim(repo);
    if (!c) return;
    await run(repo, c);
    // Yield to the reader between synchronous SQLite steps.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
const globalPumps = globalThis as typeof globalThis & {
  workItemPumps?: WeakMap<Repository, () => void>;
};
const pumps = (globalPumps.workItemPumps ??= new WeakMap());
export function startWorkRunner(repo: Repository) {
  if (stopping() || !repo.isOpen() || process.env.FOLIO_DISABLE_SCHEDULERS === "1" || process.env.VITEST)
    return;
  const existing = pumps.get(repo);
  if (existing) {
    existing();
    return;
  }
  let busy = false,
    again = false;
  function kick() {
    if (stopping() || !repo.isOpen()) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    setImmediate(async () => {
      try {
        await track(drainWork(repo));
      } catch {
        /* busy or closed: the lease can be reclaimed */
      } finally {
        busy = false;
        if (again) {
          again = false;
          kick();
        }
      }
    });
  }
  function stop() {
    clearInterval(timer);
    clearTimeout(reclaim);
    unsubscribe();
    pumps.delete(repo);
    unregister();
  }
  function tick() {
    if (stopping() || !repo.isOpen()) return stop();
    try {
      drainWatches(repo);
    } catch {
      /* the cursor remains durable */
    }
    kick();
  }
  const timer = setInterval(tick, 60000);
  // A short-lived lease from a previous process may still be valid at boot.
  const reclaim = setTimeout(kick, leaseMs + 100).unref();
  const unregister = onStop(stop, repo.client);
  timer.unref();
  pumps.set(repo, kick);
  const unsubscribe = onResume(tick);
  connectWatchWakes(repo);
  scheduleReaderEcho(repo);
  tick();
}
