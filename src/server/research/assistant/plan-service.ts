import { randomUUID } from "node:crypto";
import type { Repository } from "@/server/db";
import { ownsNoteScope } from "@/server/db/note-scope";
import { newPlan, planAction, planBinding, type PlanAction } from "@/shared/plan-http-v2";
import {
  ensurePaperPageIndex,
  needsAttachmentBackfill,
  needsPageIndexBackfill,
} from "@/server/pipeline/pdf";
import { fingerprintOf } from "./identity";
import { freezePlan, openReadingPlan } from "./reading-plan";
import {
  loadPlan,
  lookup,
  savePlan,
  recordDelivery,
  delivery,
  undoDelivery,
  type PlanState,
} from "./plan-store";
import { localCandidates } from "./plan-material";
import { availability, readPlan } from "./plan-view";

function localDay(at: number) {
  const d = new Date(at);
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function requestId(a: PlanAction) {
  return a.kind === "edit"
    ? a.command.requestId
    : a.kind === "submit"
      ? a.decision.requestId
      : a.requestId;
}
export function plans(repo: Repository, scope: string, current: () => Repository, now = Date.now) {
  const db = repo.client;
  function active() {
    if (current() !== repo || !repo.isOpen() || !ownsNoteScope(repo, scope))
      throw Error("SCOPE_CHANGED");
    return { repo, libraryScope: scope };
  }
  function repeat(requestId: string, digest: string) {
    active();
    const prior = lookup(db, scope, requestId);
    if (prior && prior.digest !== digest) throw Error("CONFLICT");
    return prior?.id;
  }
  function write(requestId: string, digest: string, run: () => string) {
    return db
      .transaction(() => {
        const prior = repeat(requestId, digest);
        if (prior) return prior;
        const id = run();
        active();
        return id;
      })
      .immediate();
  }
  async function create(input: unknown) {
    const command = newPlan.parse(input);
    const digest = fingerprintOf([scope, "create", command]);
    const prior = repeat(command.requestId, digest);
    if (prior) return prior;
    const at = now();
    const recentIds = db
      .prepare("SELECT id FROM papers WHERE created_at<=? ORDER BY created_at DESC,id LIMIT 30")
      .pluck()
      .all(new Date(at).toISOString()) as string[];
    for (const paperId of recentIds) {
      const p = repo.getPaper(paperId);
      if (p && (needsAttachmentBackfill(p) || needsPageIndexBackfill(p))) {
        await ensurePaperPageIndex(repo, p);
      }
    }
    const snapshot = freezePlan(repo, scope, at);
    const { candidates, missing } = await localCandidates(repo, snapshot);
    const session = openReadingPlan(active, candidates, localDay(at), now, undefined, snapshot);
    await session.inspect();
    const checkpoint = session.checkpoint();
    return write(command.requestId, digest, () => {
      savePlan(
        db,
        scope,
        { seq: 1, phase: "open", content: { v: 2, checkpoint, missing, permit: null } },
        command.requestId,
        "create",
        digest,
      );
      return checkpoint.itemId;
    });
  }
  async function execute(id: string, input: unknown) {
    const action = planAction.parse(input);
    const key = requestId(action);
    const digest = fingerprintOf([scope, id, action]);
    const prior = repeat(key, digest);
    if (prior) return prior;
    const state = loadPlan(db, scope, id);
    if (state.seq !== action.expectedSeq) throw Error("CONFLICT");
    const next: PlanState = {
      ...state,
      seq: state.seq + 1,
      content: { ...state.content, permit: null },
    };
    const c = state.content.checkpoint;
    const session = openReadingPlan(active, [], c.today, now, c);
    let prepared: Awaited<ReturnType<typeof session.prepare>> | undefined;
    let fence = () => {
      active();
    };
    function binding(input: ReturnType<typeof planBinding.parse>) {
      const g = c.gate;
      if (
        !g ||
        g.gateId !== input.gateId ||
        g.revision !== input.revision ||
        g.planRev !== input.planRev ||
        g.draftRev !== input.draftRev ||
        g.previewDigest !== input.previewDigest
      )
        throw Error("CONFLICT");
      if (now() >= Date.parse(g.expiresAt)) throw Error("PREVIEW_REQUIRED");
      return g;
    }
    if (action.kind === "undo_commit") {
      if (state.phase !== "delivered") throw Error("CONFLICT");
    } else {
      if (state.phase !== "open") throw Error("CONFLICT");
      if (action.kind === "discard") {
        next.phase = "cancelled";
      } else {
        switch (action.kind) {
          case "refresh": {
            const info = await session.inspect();
            const status = availability(session, c, info, now()).status;
            const checkpoint = session.checkpoint();
            if (status !== "open") {
              checkpoint.gate = undefined;
              checkpoint.undoReceipt = undefined;
            } else next.content.permit = state.content.permit;
            next.content.checkpoint = checkpoint;
            break;
          }
          case "preview": {
            if (action.supersede) binding(action.supersede);
            const result = await session.preview(
              action.groups,
              action.supersede && {
                requestId: key,
                gateId: action.supersede.gateId,
                previewDigest: action.supersede.previewDigest,
              },
            );
            next.content.impact = result.impact;
            break;
          }
          case "edit":
          case "undo_draft": {
            const g = binding(action.binding);
            session.verifyImpact();
            const args = { gateId: g.gateId, previewDigest: g.previewDigest };
            const result =
              action.kind === "edit"
                ? await session.edit({ ...action.command, ...args })
                : await session.undo({ ...args, requestId: key });
            next.content.impact = result.impact;
            break;
          }
          case "select": {
            const g = binding(action.binding);
            if (action.selectedIds.some((a) => !g.selectableIds.includes(a)))
              throw Error("CONFLICT");
            const info = await session.inspect(false);
            const status = availability(session, c, info, now()).status;
            if (status !== "open")
              throw Error(status === "source_changed" ? "SOURCE_CHANGED" : "CONFLICT");
            if (action.selectedIds.length)
              next.content.permit = {
                permitId: randomUUID(),
                selectedIds: action.selectedIds,
                submitRequestId: randomUUID(),
              };
            break;
          }
          case "submit": {
            binding(action.decision);
            const permit = state.content.permit;
            if (
              !permit ||
              permit.permitId !== action.permitId ||
              permit.submitRequestId !== key ||
              JSON.stringify(permit.selectedIds) !== JSON.stringify(action.decision.selectedIds)
            )
              throw Error("CONFLICT");
            prepared = await session.prepare(action.decision);
            next.phase = "delivered";
            break;
          }
        }
        if (action.kind !== "refresh") next.content.checkpoint = session.checkpoint();
        if (next.phase === "open" && next.content.checkpoint.gate) {
          const checkpoint = next.content.checkpoint;
          fence = () => {
            session.verifyImpact();
            if (
              now() >= Date.parse(checkpoint.gate!.expiresAt) ||
              (action.kind === "preview" && now() >= checkpoint.cardDeadline)
            )
              throw Error("PREVIEW_REQUIRED");
          };
        }
      }
      if (next.phase !== "open") {
        next.content.checkpoint = {
          ...next.content.checkpoint,
          gate: undefined,
          undoReceipt: undefined,
        };
      }
    }
    // No awaits between the compare-and-swap, business effect, receipt and
    // final source/deadline fence. A duplicate winner is handled before CAS.
    return write(key, digest, () => {
      const live = loadPlan(db, scope, id);
      if (live.seq !== state.seq || fingerprintOf([live]) !== fingerprintOf([state]))
        throw Error("CONFLICT");
      fence();
      if (prepared) {
        const rows = prepared.write();
        recordDelivery(db, scope, id, key, rows, now());
      }
      if (action.kind === "undo_commit") undoDelivery(db, scope, id, action.receiptId, key, now());
      if (next.phase === "delivered") delivery(db, scope, id);
      savePlan(db, scope, next, key, action.kind, digest);
      prepared?.fence();
      fence();
      return id;
    });
  }
  return {
    create,
    execute,
    read: (id: string) => readPlan(active, id, now),
    byRequest(requestId: string) {
      active();
      return lookup(db, scope, requestId)?.id;
    },
    list() {
      active();
      return db
        .prepare(
          "SELECT id,seq,phase FROM reading_plans_v2 WHERE scope=? ORDER BY rowid DESC LIMIT 100",
        )
        .all(scope);
    },
  };
}
