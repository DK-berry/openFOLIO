import { identifiers } from "@/shared/identifiers";
import { type Paper, type RadarItem } from "@/shared/domain";
import {
  type FieldWatchSpec,
  type ScopePreview,
  scopePreview,
} from "@/shared/research-assistant-v2";
import { publicationEligibility } from "./calendar";
import { fingerprintOf, groupWorks, type WorkRef } from "./identity";

type Row = WorkRef & {
  directionIds: readonly string[];
  title: string;
  abstract?: string | null;
  publishedAt: string | null;
} & (
    | { kind: "paper"; readStatus: Paper["readStatus"] }
    | { kind: "radar"; triageStatus: RadarItem["triageStatus"] }
  );

export type ScopeInput = {
  libraryScope: string;
  scheduledDay: string;
  coverage: ScopePreview["coverage"];
  activeDirection?: { id: string; revision: string };
  // Include the whole library's identity/read-state projection, even outside the direction.
  rows: readonly Row[];
  history?: readonly (WorkRef & { disposition: "baseline" | "delivered" })[];
};

function inScope(spec: FieldWatchSpec, row: Row) {
  if (row.kind === "radar" && row.triageStatus !== "new") return false;
  if (spec.directionId) return row.directionIds.includes(spec.directionId);
  const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  const topic = fold(spec.topic!);
  const text = fold(row.title + " " + (row.abstract ?? ""));
  if (/^[a-z]{1,4}$/.test(topic)) return new RegExp("(?<![a-z])" + topic + "(?![a-z])").test(text);
  return text.includes(topic);
}

function bySubject(a: Row, b: Row) {
  return a.kind !== b.kind ? (a.kind === "paper" ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function previewField(spec: FieldWatchSpec, context: ScopeInput): ScopePreview {
  const { libraryScope, activeDirection, scheduledDay, coverage, rows, history = [] } = context;
  if (spec.directionId && spec.directionId !== activeDirection?.id) throw Error("SCOPE_CHANGED");
  const scopeDigest = fingerprintOf([libraryScope, spec, activeDirection?.revision]);
  const eligible: Row[] = [];
  const excluded = {
    identity: 0,
    read: 0,
    archived: 0,
    duplicate: 0,
    delivered: 0,
    baseline: 0,
    outside: 0,
    unknown: 0,
  };
  let matched = 0;
  for (const { members, conflict } of groupWorks([...rows, ...history])) {
    const current = members.filter((m): m is Row => !("disposition" in m));
    const candidates = current.filter((r) => inScope(spec, r)).sort(bySubject);
    if (!candidates.length) continue;
    matched += candidates.length;
    // The paper wins over a second radar representation of the same work.
    const winner = candidates.find((r) => r.kind === "paper") ?? candidates[0];
    if (conflict) {
      excluded.identity += candidates.length;
      continue;
    }
    excluded.duplicate += candidates.length - 1;
    const status = publicationEligibility(winner.publishedAt, scheduledDay, spec.publicationWindow);
    if (current.some((r) => r.kind === "paper" && r.readStatus === "read")) excluded.read++;
    else if (current.some((r) => r.kind === "paper" && r.readStatus === "archived"))
      excluded.archived++;
    else if (members.some((m) => "disposition" in m && m.disposition === "delivered"))
      excluded.delivered++;
    else if (!spec.includeExisting && members.some((m) => "disposition" in m)) excluded.baseline++;
    else if (status !== "inside") excluded[status]++;
    else eligible.push(winner);
  }
  eligible.sort(bySubject);
  const items = eligible.map(({ kind, id }) => ({ kind, id }));
  const stamps = eligible.map((r) => [
    identifiers(r),
    r.title,
    r.publishedAt,
    r.abstract,
    r.kind === "paper" ? r.readStatus : r.triageStatus,
  ]);
  const previewDigest = fingerprintOf([
    scopeDigest,
    scheduledDay,
    coverage,
    items,
    stamps,
    excluded,
  ]);
  return scopePreview.parse({
    zone: spec.zone,
    localTime: spec.localTime,
    scheduledDay,
    coverage,
    scopeDigest,
    previewDigest,
    matched,
    excluded,
    items,
  });
}
