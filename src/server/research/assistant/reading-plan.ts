import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Repository } from "@/server/db";
import { ownsNoteScope } from "@/server/db/note-scope";
import {
  draftCommand,
  evidenceRef,
  type ReadingDraft,
  type QuestionGroups,
} from "@/shared/research-assistant-v2";
import { type gapReason, reviewGroups as confirmation } from "@/shared/plan-http-v2";
import { researchDecision, type ResearchGate } from "@/shared/research-decisions-v2";
import { createTask } from "../tasks";
import { material, revision } from "../work/evidence";
import { freezeRecent, restoreRecent } from "./selection";
import { fingerprintOf } from "./identity";
import { verifyEvidence, type LocalMaterial } from "./evidence";
import { inspectPhysicalQuote, type PhysicalQuoteAnchor } from "./physical-evidence";
import { readingWorks, projectTasks } from "./reading-works";
import { recommend } from "./plan";
import { createDraft, editDraft, undoEdit } from "./draft";
import { planPreview, decide } from "./decision";

type Active = () => { repo: Repository; libraryScope: string };
type Anchor = PhysicalQuoteAnchor;
const lifetime = 300_000;
// Only repeat read projections may reuse a physical observation in the
// same repository instance. Never use this cache for review or submission.
// material() still verifies the file, version and cached page first.
const observed = new WeakMap<Repository, Set<string>>();
const action = z.strictObject({
  gateId: z.uuid(),
  previewDigest: z.string().regex(/^[0-9a-f]{64}$/u),
  requestId: draftCommand.shape.requestId,
});
const editAction = draftCommand.extend(action.shape);
type Review = Array<
  Omit<z.infer<typeof confirmation>[number], "members"> & {
    members: Array<z.infer<typeof confirmation>[number]["members"][number] & { cardId: string }>;
  }
>;

// Private SQLite checkpoint. Never deserialize it from an HTTP request.
// Evidence and work stamps survive, but live materials and PDF paths do not.
export type PlanCheckpoint = {
  snapshot: ReturnType<typeof freezeRecent>;
  itemId: string;
  today: string;
  sources: { id: string; ref: z.infer<typeof evidenceRef>; stamp: string }[];
  workStamps: [string, string][];
  seen: [string, Anchor][];
  expired: string[];
  gapReasons?: [string, z.infer<typeof gapReason>][];
  gate?: ResearchGate;
  cardDeadline: number;
  cardIds: [string, string][];
  accepted: Review;
  plan?: ReadingDraft;
  requests: string[];
  rowIds: [string, string][];
  gateRevision: number;
  taskDigest?: string;
  undoReceipt?: ReturnType<typeof editDraft>["receipt"];
};
export function freezePlan(repo: Repository, libraryScope: string, at: number) {
  return repo.client.transaction(() => {
    const ids = repo.client
      .prepare("SELECT id FROM papers WHERE created_at<=? ORDER BY created_at DESC,id LIMIT 30")
      .pluck()
      .all(new Date(at).toISOString()) as string[];
    return freezeRecent(
      libraryScope,
      ids.map((id) => {
        const p = repo.getPaper(id)!;
        return { ...p, stamp: revision(p) };
      }),
      at,
    );
  })();
}

// A short-lived server-side session. Only the active-repository adapter and
// local extractor call this factory. No API accepts serialized choices, gates,
// attachment locations or client-provided drafts as authority.
export function openReadingPlan(
  active: Active,
  candidates: unknown,
  today: string,
  now = Date.now,
  saved?: PlanCheckpoint,
  frozen?: PlanCheckpoint["snapshot"],
) {
  const { repo, libraryScope } = active();
  function owner() {
    const live = active();
    if (
      live.repo !== repo ||
      live.libraryScope !== libraryScope ||
      !ownsNoteScope(repo, libraryScope)
    )
      throw Error("LIBRARY_CHANGED");
  }
  owner();
  const snapshot = saved
    ? restoreRecent(libraryScope, saved.snapshot)
    : frozen
      ? restoreRecent(libraryScope, frozen)
      : freezePlan(repo, libraryScope, now());
  const itemId = saved?.itemId ?? randomUUID();
  const refs = z
    .array(evidenceRef)
    .max(30)
    .parse(saved?.sources.map((s) => s.ref) ?? candidates);
  if (
    new Set(refs.map((r) => r.paperId)).size !== refs.length ||
    refs.some((r) => !snapshot.papers.some((p) => p.id === r.paperId))
  )
    throw Error("SELECTION_CHANGED");
  const sources =
    saved?.sources ??
    refs.map((ref) => ({
      id: randomUUID(),
      ref,
      stamp: snapshot.papers.find((p) => p.id === ref.paperId)!.stamp,
    }));
  const selected = new Set(sources.map((s) => s.ref.paperId));
  const index = () => readingWorks(repo, selected);
  const works = index();
  const workStamps = new Map<string, string>(
    saved?.workStamps ?? Array.from(works, ([id, w]) => [id, w.stamp] as [string, string]),
  );
  function currentWork(id: string, live: ReturnType<typeof index>) {
    const work = works.get(id);
    return (
      !!work &&
      !work.conflict &&
      workStamps.get(id) === work.stamp &&
      work.stamp === live.get(id)?.stamp
    );
  }
  const seen = new Map<string, Anchor>(saved?.seen);
  const expired = new Set<string>(saved?.expired);
  const reasons = new Map(saved?.gapReasons);
  let gate: ResearchGate | undefined = saved?.gate;
  // An inspection grants a short-lived right to propose a plan. A plan has
  // its own clock. Neither dropping its gate nor inspecting again extends
  // the old card IDs. Keep stable, internal source IDs for approved drafts.
  let cardDeadline = saved?.cardDeadline ?? 0;
  const cardIds = new Map<string, string>(saved?.cardIds);
  function requireCards() {
    if (!cardDeadline || now() >= cardDeadline) throw Error("PREVIEW_REQUIRED");
  }
  function bindCards(input: unknown) {
    requireCards();
    return confirmation.parse(input).map((group) => ({
      ...group,
      members: group.members.map((member) => {
        const source = sources.find((s) => cardIds.get(s.id) === member.id);
        if (!source) throw Error("PREVIEW_REQUIRED");
        return { ...member, cardId: member.id, id: source.id };
      }),
    }));
  }

  let accepted: Review = saved?.accepted ?? [];
  let plan: ReadingDraft | undefined = saved?.plan;
  const requests = new Set<string>(saved?.requests);
  // A paper has exactly one frozen original in this session. Keep its
  // identifier across edits and never allocate a removed row to a new paper.
  const rowIds = new Map<string, string>(saved?.rowIds);
  let taskDigest = saved?.taskDigest;
  let gateRevision = saved?.gateRevision ?? 0;
  function checkAction(input: z.infer<typeof action>, current: ResearchGate) {
    if (
      input.gateId !== current.gateId ||
      input.previewDigest !== current.previewDigest ||
      requests.has(input.requestId) ||
      now() >= Date.parse(current.expiresAt)
    )
      throw Error("CONFLICT");
  }
  let undoReceipt: ReturnType<typeof editDraft>["receipt"] | undefined = saved?.undoReceipt;
  let closed = false,
    busy = false;
  async function serial<T>(run: () => Promise<T>) {
    if (busy || closed) throw Error("CONFLICT");
    busy = true;
    try {
      owner();
      return await run();
    } finally {
      busy = false;
    }
  }
  function current(s: (typeof sources)[number]) {
    return revision(repo.getPaper(s.ref.paperId)) === s.stamp;
  }
  async function check(s: (typeof sources)[number], projection: boolean) {
    const { id, ref, stamp } = s;
    if (works.get(ref.paperId)?.conflict) return "identity_conflict";
    if (!current(s)) return "source_changed";
    if (expired.has(id)) return reasons.get(id) ?? "source_changed";
    if (ref.sourceKind !== "pdf_quote") return "no_original";
    const paper = repo.getPaper(ref.paperId)!;
    if (paper.metadata.pdfPageIndexVersion !== 2) return "index_unknown";
    const data = await material(paper);
    if (!data.available || data.stamp !== stamp) return "attachment_changed";
    const doc: LocalMaterial = {
      libraryScope,
      paperId: ref.paperId,
      stamp,
      abstract: null,
      pdfSha256: String(paper.metadata.pdfSha256),
      pages: data.pages.filter((p) => p.page === ref.page),
    };
    const checked = verifyEvidence(snapshot, doc, ref);
    if (checked?.sourceKind !== "pdf_quote") return "cache_mismatch";
    let anchor = seen.get(id);
    const proofs = observed.get(repo) ?? new Set<string>();
    const proof = (a: Anchor) => fingerprintOf([libraryScope, stamp, checked, a]);
    if (anchor) {
      if (!(projection && proofs.has(proof(anchor)))) {
        const recheck = await inspectPhysicalQuote(paper, checked, true);
        if (!recheck.ok) return recheck.reason;
        if (recheck.anchor.binding !== anchor.binding) return "page_mismatch";
      }
    } else {
      const located = await inspectPhysicalQuote(paper, checked, true);
      if (!located.ok) return located.reason;
      anchor = located.anchor;
      seen.set(id, anchor);
    }
    if (proofs.size >= 120) proofs.clear();
    proofs.add(proof(anchor));
    observed.set(repo, proofs);
    return {
      doc,
      checked,
      card: {
        id,
        paperId: ref.paperId,
        title: paper.title,
        page: ref.page,
        pdfSha256: ref.pdfSha256,
        pdfVersion: paper.metadata.pdfVersion,
        quote: checked.quote,
        context: anchor.context,
        offset: anchor.offset,
      },
    };
  }
  async function read(requested = sources, projection = false) {
    const valid = [],
      gaps = [];
    for (const s of requested) {
      const result = await check(s, projection);
      if (typeof result === "string") {
        gaps.push({ paperId: s.ref.paperId, reason: result });
        expired.add(s.id);
        reasons.set(s.id, result);
      } else valid.push({ s, ...result });
    }
    owner();
    const live = index();
    for (const { s } of valid)
      if (!current(s) || !currentWork(s.ref.paperId, live)) {
        gaps.push({ paperId: s.ref.paperId, reason: "source_changed" });
        expired.add(s.id);
        reasons.set(s.id, "source_changed");
      }
    return { valid: valid.filter((v) => !expired.has(v.s.id)), gaps };
  }
  type Live = Awaited<ReturnType<typeof read>>["valid"];
  function verifyBeforeCommit(valid: Live) {
    owner();
    const currentWorks = index();
    if (valid.some(({ s }) => !current(s) || !currentWork(s.ref.paperId, currentWorks)))
      throw Error("SOURCE_CHANGED");
  }
  function approved(live: Live, groups: z.infer<typeof confirmation>) {
    const ids = groups.flatMap((g) => g.members.map((m) => m.id));
    if (new Set(ids).size !== ids.length || ids.some((id) => !seen.has(id) || expired.has(id)))
      throw Error("SOURCE_CHANGED");
    const confirmed: QuestionGroups = groups.map((g, i) => ({
      id: "group" + i,
      question: g.question,
      relation: g.relation,
      paperIds: g.members.map((m) => {
        const src = live.find((entry) => entry.s.id === m.id);
        if (!src) throw Error("SOURCE_CHANGED");
        return src.checked.paperId;
      }),
    }));
    const rest = snapshot.papers.filter((p) => !confirmed.some((g) => g.paperIds.includes(p.id)));
    if (rest.length)
      confirmed.push({
        id: "review",
        relation: "needs_review",
        question: "Needs review",
        paperIds: rest.map((p) => p.id),
      });
    const reviewed = new Set(confirmed.filter((g) => g.id !== "review").flatMap((g) => g.paperIds));
    const used = new Set<string>();
    const candidates = snapshot.papers.flatMap((p) => {
      const w = works.get(p.id);
      if (!w || !reviewed.has(p.id) || used.has(w.stamp)) return [];
      used.add(w.stamp);
      return live.filter((entry) => entry.checked.paperId === p.id);
    });
    return recommend(
      snapshot,
      confirmed,
      live.map((v) => v.doc),
      candidates.map((v) => v.checked),
      { requirePdf: true },
    );
  }
  function previewBinding(
    choices: ReturnType<typeof recommend>,
    draft: ReadingDraft,
    review: Review,
  ) {
    const tasks = projectTasks(
      repo,
      libraryScope,
      draft.rows.map((row) => row.source.paperId),
      works,
    );
    const { impact, binding } = planPreview(snapshot, choices, draft, tasks);
    const anchors = review.flatMap((g) =>
      g.members.map((m) => [
        seen.get(m.id)!.binding,
        works.get(sources.find((s) => s.id === m.id)!.ref.paperId)!.stamp,
      ]),
    );
    return {
      impact,
      tasksDigest: fingerprintOf([tasks]),
      binding: {
        ...binding,
        previewDigest: fingerprintOf([binding.previewDigest, review, anchors, tasks]),
      },
    };
  }
  function issue(
    choices: ReturnType<typeof recommend>,
    draft: ReadingDraft,
    review: Review,
    receipt?: typeof undoReceipt,
    change?: z.infer<typeof action>,
  ) {
    const { binding, impact, tasksDigest } = previewBinding(choices, draft, review);
    if (!draft.rows.length) throw Error("NO_ELIGIBLE_SOURCES");
    if (change) {
      if (!gate) throw Error("CONFLICT");
      checkAction(change, gate);
    }
    const editing = !!change && draft.planRev === plan?.planRev;
    if (!editing) requireCards();
    if (change) requests.add(change.requestId);
    gate = {
      ...binding,
      gateId: randomUUID(),
      revision: ++gateRevision,
      itemId,
      state: "open",
      expiresAt: editing && gate ? gate.expiresAt : new Date(now() + lifetime).toISOString(),
    };
    taskDigest = tasksDigest;
    plan = draft;
    accepted = review;
    undoReceipt = receipt;
    return structuredClone({
      draft,
      gate,
      impact,
      review: review.map((group) => ({
        ...group,
        members: group.members.map(({ cardId, role, direction }) => ({
          id: cardId,
          role,
          direction,
        })),
      })),
      count: draft.rows.length,
      shortfall: 5 - draft.rows.length,
    });
  }
  async function refresh(groups: z.infer<typeof confirmation>) {
    const ids = new Set(groups.flatMap((g) => g.members.map((m) => m.id)));
    if (!ids.size || [...ids].some((id) => !seen.has(id))) throw Error("PREVIEW_REQUIRED");
    const checked = await read(sources.filter((s) => ids.has(s.id)));
    const choices = approved(checked.valid, groups);
    return { choices, valid: checked.valid };
  }
  function checkpoint(): PlanCheckpoint {
    return structuredClone({
      snapshot,
      itemId,
      today,
      sources,
      workStamps: [...workStamps],
      seen: [...seen],
      expired: [...expired],
      gapReasons: [...reasons],
      gate,
      cardDeadline,
      cardIds: [...cardIds],
      accepted,
      plan,
      requests: [...requests],
      rowIds: [...rowIds],
      gateRevision,
      taskDigest,
      undoReceipt,
    });
  }
  function verifyCurrent() {
    owner();
    const currentWorks = index();
    for (const member of accepted.flatMap((group) => group.members)) {
      const s = sources.find((source) => source.id === member.id);
      if (!s || expired.has(s.id) || !current(s) || !currentWork(s.ref.paperId, currentWorks))
        throw Error("SOURCE_CHANGED");
    }
  }
  function verifyImpact() {
    verifyCurrent();
    if (!plan || !gate) throw Error("PREVIEW_REQUIRED");
    const current = projectTasks(
      repo,
      libraryScope,
      plan.rows.map((row) => row.source.paperId),
      works,
    );
    if (fingerprintOf([current]) !== taskDigest) throw Error("IMPACT_CHANGED");
  }
  async function gateStillOpen() {
    if (!gate || now() >= Date.parse(gate.expiresAt)) return false;
    try {
      verifyImpact();
    } catch (e) {
      if (
        e instanceof Error &&
        ["IMPACT_CHANGED", "SOURCE_CHANGED", "PREVIEW_REQUIRED"].includes(e.message)
      )
        return false;
      throw e;
    }
    const acceptedIds = new Set(accepted.flatMap((g) => g.members.map((m) => m.id)));
    if (!acceptedIds.size) return false;
    const { gaps } = await read(sources.filter((s) => acceptedIds.has(s.id)));
    return gaps.length === 0;
  }
  async function prepare(input: unknown) {
    const stored = gate,
      draft = plan;
    if (!stored || !draft) throw Error("PREVIEW_REQUIRED");
    const command = researchDecision.parse(input);
    checkAction(command, stored);
    if (command.choice !== "apply_selected") throw Error("CONFLICT");
    const { choices, valid } = await refresh(accepted);
    const fence = () => {
      if (gate !== stored || plan !== draft || closed) throw Error("CONFLICT");
      verifyBeforeCommit(valid);
      checkAction(command, stored);
    };
    // A synchronous writer is the only consumer of this capability.
    const write = () => {
      if (!repo.client.inTransaction) throw Error("CONFLICT");
      fence();
      const { binding, impact } = previewBinding(choices, draft, accepted);
      const decision = decide(
        { ...stored, libraryScope },
        { ...binding, libraryScope, itemId, now: now() },
        command,
      );
      const rows = draft.rows
        .filter((row) => (decision.selectedIds as string[]).includes(row.rowId))
        .map((row) => {
          const effect = impact.find((i) => i.rowId === row.rowId);
          if (!effect) throw Error("CONFLICT");
          const paperId = row.source.paperId;
          const taskId =
            effect.action === "reuse"
              ? effect.taskId
              : createTask(repo, {
                  kind: "reading",
                  paperId,
                  title: row.goal,
                  note: row.note,
                  dueDate: row.dueDate,
                })?.id;
          if (!taskId) throw Error("CONFLICT");
          return { rowId: row.rowId, paperId, taskId, action: effect.action };
        });
      fence();
      return rows;
    };
    return { write, fence };
  }
  return {
    checkpoint,
    verifyCurrent,
    verifyImpact,
    prepare,
    inspect: (renew = true) =>
      serial(async () => {
        const { valid, gaps } = await read(sources, !renew);
        const at = now();
        const rotate = renew && at >= cardDeadline;
        if (rotate) {
          cardIds.clear();
          for (const { s } of valid) cardIds.set(s.id, randomUUID());
          cardDeadline = at + lifetime;
        }
        if (gate ? at >= Date.parse(gate.expiresAt) : rotate) {
          gate = undefined;
          accepted = [];
          undoReceipt = undefined;
        }
        const cards = valid.map(({ card, s }) => ({ ...card, id: cardIds.get(s.id)! }));
        const remaining = accepted.filter((g) =>
          g.members.every((m) => valid.some((v) => v.s.id === m.id)),
        );
        // Never refill an invalidated row from the unshown candidate pool.
        // A replacement needs a new preview and a separate decision.
        const supported = new Set(remaining.flatMap((g) => g.members.map((m) => m.id)));
        const liveIds = new Set(
          valid.filter(({ s }) => supported.has(s.id)).map(({ card }) => card.paperId),
        );
        const includedPaperIds = (plan?.rows ?? [])
          .map((row) => row.source.paperId)
          .filter((id) => liveIds.has(id));
        const count = includedPaperIds.length;
        if (remaining.length !== accepted.length) {
          gate = undefined;
          undoReceipt = undefined;
        }
        return structuredClone({
          cards,
          cardExpiresAt: new Date(cardDeadline).toISOString(),
          gaps,
          includedPaperIds,
          count,
          shortfall: 5 - count,
        });
      }),
    preview: (input: unknown, supersede?: unknown) =>
      serial(async () => {
        const change = supersede === undefined ? undefined : action.parse(supersede);
        const liveGate = gate && (await gateStillOpen()) ? gate : undefined;
        if ((liveGate && !change) || (!liveGate && change)) throw Error("CONFLICT");
        if (change && liveGate) checkAction(change, liveGate);
        const groups = bindCards(input);
        const { choices } = await refresh(groups);
        const draft = createDraft(choices, today, (plan?.planRev ?? 0) + 1);
        for (const row of draft.rows) {
          const id = row.source.paperId;
          row.rowId = rowIds.get(id) ?? "row" + (rowIds.size + 1);
          rowIds.set(id, row.rowId);
        }
        return issue(choices, draft, groups, undefined, change);
      }),
    edit: (input: unknown) =>
      serial(async () => {
        if (!plan || !gate) throw Error("PREVIEW_REQUIRED");
        if (now() >= Date.parse(gate.expiresAt)) throw Error("CONFLICT");
        const { gateId, previewDigest, ...command } = editAction.parse(input);
        const change = { gateId, previewDigest, requestId: command.requestId };
        checkAction(change, gate);
        // Changing the question or source requires returning to review.
        if (
          command.ops.some(
            (op) => op.op !== "move" && (op.op !== "update" || op.goal !== undefined),
          )
        )
          throw Error("REVIEW_REQUIRED");
        const { choices } = await refresh(accepted);
        const next = editDraft(snapshot, choices, plan, command);
        return issue(choices, next.draft, accepted, next.receipt, change);
      }),
    undo: (input?: unknown) =>
      serial(async () => {
        if (!plan || !gate || !undoReceipt) throw Error("CONFLICT");
        const change = action.parse(input);
        checkAction(change, gate);
        const { choices } = await refresh(accepted);
        return issue(
          choices,
          undoEdit(snapshot, choices, plan, undoReceipt),
          accepted,
          undefined,
          change,
        );
      }),
    submit: (input: unknown) =>
      serial(async () => {
        const prepared = await prepare(input);
        const rows = repo.client.transaction(prepared.write).immediate();
        closed = true;
        const created = rows.filter((r) => r.action === "create").length;
        return { created, reused: rows.length - created };
      }),
  };
}
