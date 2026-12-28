import { z } from "zod";
import {
  draftCommand,
  readingDraft,
  type ReadingDraft,
  type RecentSelection,
} from "@/shared/research-assistant-v2";
import { fingerprintOf, groupWorks } from "./identity";
import { eligible, type recommend, validateGroups } from "./plan";

type Choices = ReturnType<typeof recommend>;

// Pass a local calendar date, not the machine's current UTC day.
export function createDraft(choices: Choices, today: string, planRev = 1): ReadingDraft {
  const day = new Date(z.iso.date().parse(today));
  const rows = choices.picks.map(({ source, questionId }, i) => {
    const group = choices.groups.find(
      (g) => g.id === questionId && g.paperIds.includes(source.paperId),
    );
    if (!group || !eligible(group)) throw Error("SOURCE_CHANGED");
    do {
      day.setUTCDate(day.getUTCDate() + 1);
    } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
    return {
      rowId: "row" + (i + 1),
      source,
      dueDate: day.toISOString().slice(0, 10),
      note: "",
      goal: group.question,
    };
  });
  return readingDraft.parse({
    v: 2,
    planRev,
    draftRev: 1,
    selectionDigest: choices.selectionDigest,
    groups: choices.groups,
    rows,
  });
}

// Re-run recommend with current material before editing, undoing or approving.
// Never take choices or prior versions from the edit payload.
export function validateDraft(snapshot: RecentSelection, choices: Choices, input: ReadingDraft) {
  const draft = readingDraft.parse(input);
  if (
    snapshot.selectionDigest !== draft.selectionDigest ||
    choices.selectionDigest !== draft.selectionDigest
  )
    throw Error("CONFLICT");
  validateGroups(snapshot, draft.groups);
  const ids = new Set(draft.rows.map((row) => row.source.paperId));
  if (groupWorks(snapshot.papers.filter((p) => ids.has(p.id))).length !== ids.size)
    throw Error("DUPLICATE_WORK");
  for (const row of draft.rows) {
    const group = draft.groups.find((g) => g.paperIds.includes(row.source.paperId));
    const original = choices.groups.find((g) => g.id === group?.id);
    if (!group || !original || !eligible(original) || !eligible(group))
      throw Error("SOURCE_CHANGED");
    const verified = choices.sources.get(row.source.paperId);
    if (!verified || fingerprintOf([verified]) !== fingerprintOf([row.source]))
      throw Error("SOURCE_CHANGED");
  }
  return draft;
}

export function editDraft(
  snapshot: RecentSelection,
  choices: Choices,
  current: ReadingDraft,
  input: unknown,
) {
  const command = draftCommand.parse(input);
  const previous = readingDraft.parse(current);
  if (previous.planRev !== command.planRev || previous.draftRev !== command.expectedDraftRev)
    throw Error("CONFLICT");
  const next = readingDraft.parse(previous);
  const { rows, groups } = next;
  for (const op of command.ops) {
    if (op.op === "rename" || op.op === "regroup") {
      const group = groups.find((g) => g.id === op.groupId);
      if (!group) throw Error("INVALID_GROUP");
      if (op.op === "rename") group.question = op.question;
      else {
        const from = groups.find((g) => g.paperIds.includes(op.paperId));
        if (!from) throw Error("INVALID_PAPER");
        if (from === group) continue;
        from.paperIds.splice(from.paperIds.indexOf(op.paperId), 1);
        group.paperIds.push(op.paperId);
        if (!from.paperIds.length) groups.splice(groups.indexOf(from), 1);
      }
      continue;
    }
    const index = rows.findIndex((r) => r.rowId === op.rowId);
    const row = rows[index];
    if (!row) throw Error("INVALID_ROW");
    if (op.op === "update") {
      if (op.note !== undefined) row.note = op.note;
      if (op.dueDate !== undefined) row.dueDate = op.dueDate;
      if (op.goal !== undefined) row.goal = op.goal;
    } else if (op.op === "move") {
      if (op.to >= rows.length) throw Error("INVALID_ROW");
      rows.splice(index, 1);
      rows.splice(op.to, 0, row);
    } else {
      const replacement = choices.sources.get(op.paperId);
      const group = groups.find((g) => g.paperIds.includes(op.paperId));
      if (!replacement || !group) throw Error("SOURCE_CHANGED");
      row.source = replacement;
      row.goal = group.question;
      row.note = "";
    }
  }
  next.draftRev++;
  const draft = validateDraft(snapshot, choices, next);
  const receipt = { requestId: command.requestId, previous, after: fingerprintOf([draft]) };
  return { draft, receipt };
}

export function undoEdit(
  snapshot: RecentSelection,
  choices: Choices,
  current: ReadingDraft,
  receipt: ReturnType<typeof editDraft>["receipt"],
) {
  if (fingerprintOf([readingDraft.parse(current)]) !== receipt.after) throw Error("CONFLICT");
  return validateDraft(snapshot, choices, { ...receipt.previous, draftRev: current.draftRev + 1 });
}
