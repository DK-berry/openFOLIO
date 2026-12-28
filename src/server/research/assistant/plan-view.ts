import type { Repository } from "@/server/db";
import { planView, type PlanView } from "@/shared/plan-http-v2";
import { delivery, loadPlan } from "./plan-store";
import { openReadingPlan, type PlanCheckpoint } from "./reading-plan";
import { requiresSharedReader } from "./plan-material";

type Session = ReturnType<typeof openReadingPlan>;
type Inspection = Awaited<ReturnType<Session["inspect"]>>;
export function restricted(repo: Repository, c: PlanCheckpoint) {
  return c.sources.some((s) => {
    const p = repo.getPaper(s.ref.paperId);
    return p && requiresSharedReader(p);
  });
}
export function availability(
  repo: Repository,
  session: Session,
  c: PlanCheckpoint,
  info: Inspection,
  now: number,
) {
  const valid = new Set(info.cards.map((a) => a.paperId));
  const approved = new Set<string>();
  const supported = new Set<string>();
  for (const group of c.accepted) {
    const papers = group.members.map((m) => c.sources.find((s) => s.id === m.id)!.ref.paperId);
    const complete = papers.every((id) => valid.has(id));
    for (const id of papers) {
      approved.add(id);
      if (complete) supported.add(id);
    }
  }
  let status: PlanView["previewState"] = c.plan ? "expired" : "absent";
  if (approved.size !== supported.size || restricted(repo, c)) status = "source_changed";
  else if (c.gate && now < Date.parse(c.gate.expiresAt)) {
    try {
      session.verifyImpact();
      status = "open";
    } catch (e) {
      if (!(e instanceof Error) || !["IMPACT_CHANGED", "SOURCE_CHANGED"].includes(e.message))
        throw e;
      status = e.message === "IMPACT_CHANGED" ? "impact_changed" : "source_changed";
    }
  }
  return { valid, approved, supported, status };
}

// A read checks physical evidence but cannot rotate a card, authorize a
// replacement or refresh a deadline. Never publish a superseded generation.
export async function readPlan(
  active: () => { repo: Repository; libraryScope: string },
  id: string,
  now: () => number,
) {
  const { repo, libraryScope: scope } = active();
  const state = loadPlan(repo.client, scope, id);
  const { checkpoint: c, missing } = state.content;
  const session = openReadingPlan(active, [], c.today, now, c);
  const info = await session.inspect(false);
  if (loadPlan(repo.client, scope, id).seq !== state.seq) throw Error("CONFLICT");
  const time = now();
  const { approved, supported, status } = availability(repo, session, c, info, time);
  const previewState = state.phase === "open" ? status : state.phase;
  const open = previewState === "open";
  const permit = open ? state.content.permit : null;
  const hidden = restricted(repo, c) || state.phase === "cancelled";
  const cards = hidden ? [] : info.cards;
  const gaps = [...missing, ...info.gaps];
  const present = new Set(cards.map((a) => a.paperId));
  const eligibility = c.snapshot.papers.map(({ id: paperId }) => {
    const row = c.plan?.rows.find((r) => r.source.paperId === paperId);
    const groupSupported = supported.has(paperId) && !hidden;
    const originalValid = present.has(paperId);
    const selectable = !!row && groupSupported && open;
    const selected = selectable && !!permit?.selectedIds.includes(row!.rowId);
    const reason =
      state.phase !== "open"
        ? "terminal"
        : (gaps.find((g) => g.paperId === paperId)?.reason ??
          (!originalValid
            ? "reader_unavailable"
            : !approved.has(paperId)
              ? "not_approved"
              : !groupSupported
                ? "group_changed"
                : !row
                  ? "not_recommended"
                  : !open
                    ? "preview_required"
                    : null));
    return {
      paperId,
      rowId: row?.rowId,
      originalValid,
      groupSupported,
      selectable,
      selected,
      reason,
    };
  });
  const includedPaperIds = (c.plan?.rows ?? [])
    .map((r) => r.source.paperId)
    .filter((p) => supported.has(p) && !hidden);
  const { asOf, selectionDigest, papers } = c.snapshot;
  const showDraft =
    c.plan &&
    !hidden &&
    status !== "source_changed" &&
    c.plan.rows.every((r) => present.has(r.source.paperId) && supported.has(r.source.paperId));
  const commitResult = state.phase === "delivered" ? delivery(repo.client, scope, id) : null;
  return planView.parse({
    snapshot: {
      v: 2,
      id,
      template: "reading_plan",
      state: state.phase === "open" ? "needs_you" : state.phase,
      latestSeq: state.seq,
      planRev: c.plan?.planRev ?? 1,
      selection: { asOf, selectionDigest, count: papers.length },
      openGates: open ? [c.gate] : [],
      ...(showDraft && {
        draft: c.plan,
        ...((open || commitResult) && { impact: state.content.impact }),
      }),
    },
    nowMs: time,
    cardExpiresAt: info.cardExpiresAt,
    cardsValid: state.phase === "open" && !hidden && time < c.cardDeadline,
    previewState,
    cards,
    gaps,
    eligibility,
    includedPaperIds,
    count: includedPaperIds.length,
    shortfall: 5 - includedPaperIds.length,
    papers: papers.map(({ id, title, readStatus, createdAt }) => ({
      id,
      title,
      readStatus,
      createdAt,
    })),
    canUndoDraft: open && !!c.undoReceipt,
    permit,
    commitResult,
  });
}
