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
import { researchDecision, type ResearchGate } from "@/shared/research-decisions-v2";
import { createTask } from "../tasks";
import { material, revision } from "../work/evidence";
import { freezeRecent } from "./selection";
import { fingerprintOf } from "./identity";
import { verifyEvidence, type LocalMaterial } from "./evidence";
import { locatePhysicalQuote, confirmPhysicalQuote } from "./physical-evidence";
import { recommend } from "./plan";
import { createDraft, editDraft, undoEdit } from "./draft";
import { planPreview, decide } from "./decision";

type Active = () => { repo: Repository; libraryScope: string };
type Anchor = NonNullable<Awaited<ReturnType<typeof locatePhysicalQuote>>>;
const member = z
  .strictObject({
    id: z.uuid(),
    role: z.enum(["author_goal", "author_result"]),
    direction: z.enum(["question", "positive", "negative", "mixed"]),
  })
  .refine((m) => (m.role === "author_goal") === (m.direction === "question"));
const confirmation = z
  .array(
    z
      .strictObject({
        relation: z.enum(["independent", "confirmed"]),
        question: z.string().trim().min(1).max(300),
        members: z.array(member).min(1).max(30),
      })
      .refine((g) =>
        g.relation === "independent" ? g.members.length === 1 : g.members.length >= 2,
      ),
  )
  .min(1)
  .max(30);

function projection(repo: Repository, libraryScope: string, ids: string[]) {
  const rows = repo.client
    .prepare(
      "SELECT * FROM research_tasks WHERE status='open' AND kind='reading' AND paper_id IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .all(JSON.stringify(ids)) as { id: string; paper_id: string }[];
  return {
    libraryScope,
    tasks: rows.map((row) => ({
      id: row.id,
      paperId: row.paper_id,
      status: "open" as const,
      kind: "reading" as const,
      revision: 0,
      stamp: fingerprintOf([row]),
    })),
  };
}

// A short-lived server-side session. Only the active-repository adapter and
// local extractor call this factory. No API accepts serialized choices, gates,
// attachment locations or client-provided drafts as authority.
export function openReadingPlan(
  active: Active,
  candidates: unknown,
  today: string,
  now = Date.now,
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
  const snapshot = repo.client.transaction(() => {
    const at = now();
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
  const itemId = randomUUID();
  const refs = z.array(evidenceRef).max(30).parse(candidates);
  if (
    new Set(refs.map((r) => r.paperId)).size !== refs.length ||
    refs.some((r) => !snapshot.papers.some((p) => p.id === r.paperId))
  )
    throw Error("SELECTION_CHANGED");
  const sources = refs.map((ref) => ({
    id: randomUUID(),
    ref,
    stamp: snapshot.papers.find((p) => p.id === ref.paperId)!.stamp,
  }));
  const seen = new Map<string, Anchor>();
  const expired = new Set<string>();
  let gate: ResearchGate | undefined;
  let accepted: z.infer<typeof confirmation> = [];
  let plan: ReadingDraft | undefined;
  let undoReceipt: ReturnType<typeof editDraft>["receipt"] | undefined;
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
  async function check(s: (typeof sources)[number]) {
    const { id, ref, stamp } = s;
    if (expired.has(id) || !current(s)) return "source_changed";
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
    if (anchor) {
      if ((await confirmPhysicalQuote(paper, checked, anchor.binding)) !== "verified")
        return "page_mismatch";
    } else {
      anchor = (await locatePhysicalQuote(paper, checked, true)) ?? undefined;
      if (!anchor) return "page_mismatch";
      seen.set(id, anchor);
    }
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
  async function read(requested = sources) {
    const valid = [],
      gaps = [];
    for (const s of requested) {
      const result = await check(s);
      if (typeof result === "string") {
        gaps.push({ paperId: s.ref.paperId, reason: result });
        expired.add(s.id);
      } else valid.push({ s, ...result });
    }
    owner();
    for (const { s } of valid)
      if (!current(s)) {
        gaps.push({ paperId: s.ref.paperId, reason: "source_changed" });
        expired.add(s.id);
      }
    return { valid: valid.filter((v) => !expired.has(v.s.id)), gaps };
  }
  type Live = Awaited<ReturnType<typeof read>>["valid"];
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
    return recommend(
      snapshot,
      confirmed,
      live.map((v) => v.doc),
      live.map((v) => v.checked),
      { requirePdf: true },
    );
  }
  function previewBinding(
    choices: ReturnType<typeof recommend>,
    draft: ReadingDraft,
    review: z.infer<typeof confirmation>,
  ) {
    const tasks = projection(
      repo,
      libraryScope,
      draft.rows.map((row) => row.source.paperId),
    );
    const { impact, binding } = planPreview(snapshot, choices, draft, tasks);
    const anchors = review.flatMap((g) => g.members.map((m) => seen.get(m.id)!.binding));
    return {
      impact,
      binding: {
        ...binding,
        previewDigest: fingerprintOf([binding.previewDigest, review, anchors, tasks]),
      },
    };
  }
  function issue(
    choices: ReturnType<typeof recommend>,
    draft: ReadingDraft,
    review: z.infer<typeof confirmation>,
    receipt?: typeof undoReceipt,
  ) {
    const { binding, impact } = previewBinding(choices, draft, review);
    if (!draft.rows.length) throw Error("NO_ELIGIBLE_SOURCES");
    gate = {
      ...binding,
      gateId: randomUUID(),
      revision: 1,
      itemId,
      state: "open",
      expiresAt: new Date(now() + 300000).toISOString(),
    };
    plan = draft;
    accepted = review;
    undoReceipt = receipt;
    return structuredClone({
      draft,
      gate,
      impact,
      review,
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
  return {
    inspect: () =>
      serial(async () => {
        const { valid, gaps } = await read();
        const cards = valid.map((v) => v.card);
        const remaining = accepted.filter((g) =>
          g.members.every((m) => valid.some((v) => v.s.id === m.id)),
        );
        // Never refill an invalidated row from the unshown candidate pool.
        // A replacement needs a new preview and a separate decision.
        const supported = new Set(remaining.flatMap((g) => g.members.map((m) => m.id)));
        const liveIds = new Set(cards.filter((c) => supported.has(c.id)).map((c) => c.paperId));
        const includedPaperIds = (plan?.rows ?? [])
          .map((row) => row.source.paperId)
          .filter((id) => liveIds.has(id));
        const count = includedPaperIds.length;
        if (remaining.length !== accepted.length) gate = undefined;
        return structuredClone({ cards, gaps, includedPaperIds, count, shortfall: 5 - count });
      }),
    preview: (input: unknown) =>
      serial(async () => {
        const groups = confirmation.parse(input);
        const { choices } = await refresh(groups);
        return issue(choices, createDraft(choices, today), groups);
      }),
    edit: (input: unknown) =>
      serial(async () => {
        if (!plan || !gate) throw Error("PREVIEW_REQUIRED");
        const command = draftCommand.parse(input);
        // Changing the question or source requires returning to review.
        if (
          command.ops.some(
            (op) => op.op !== "move" && (op.op !== "update" || op.goal !== undefined),
          )
        )
          throw Error("REVIEW_REQUIRED");
        const { choices } = await refresh(accepted);
        const next = editDraft(snapshot, choices, plan, command);
        return issue(choices, next.draft, accepted, next.receipt);
      }),
    undo: () =>
      serial(async () => {
        if (!plan || !gate || !undoReceipt) throw Error("CONFLICT");
        const { choices } = await refresh(accepted);
        return issue(choices, undoEdit(snapshot, choices, plan, undoReceipt), accepted);
      }),
    submit: (input: unknown) =>
      serial(async () => {
        const stored = gate,
          draft = plan;
        if (!stored || !draft) throw Error("PREVIEW_REQUIRED");
        const command = researchDecision.parse(input);
        if (command.gateId !== stored.gateId || command.choice !== "apply_selected")
          throw Error("CONFLICT");
        const { choices, valid } = await refresh(accepted);
        // No PDF work inside the lock. Fence the exact live library, rows,
        // file identities, versions and task changes again before writing.
        const result = repo.client
          .transaction(() => {
            owner();
            if (valid.some((v) => !current(v.s))) throw Error("SOURCE_CHANGED");
            const { binding, impact } = previewBinding(choices, draft, accepted);
            const decision = decide(
              { ...stored, libraryScope },
              { ...binding, libraryScope, itemId, now: now() },
              command,
            );
            const selected = new Set<string>(decision.selectedIds);
            let created = 0;
            for (const row of draft.rows) {
              if (
                !selected.has(row.rowId) ||
                impact.some((i) => i.rowId === row.rowId && i.action === "reuse")
              )
                continue;
              createTask(repo, {
                kind: "reading",
                paperId: row.source.paperId,
                title: row.goal,
                note: row.note,
                dueDate: row.dueDate,
              });
              created++;
            }
            owner();
            if (valid.some((v) => !current(v.s))) throw Error("SOURCE_CHANGED");
            return { created, reused: decision.selectedIds.length - created };
          })
          .immediate();
        closed = true;
        return result;
      }),
  };
}
