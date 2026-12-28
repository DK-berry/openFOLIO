import { expect, it } from "vitest";
import { fieldWatchSpec } from "@/shared/research-assistant-v2";
import { previewField } from "@/server/research/assistant/scope";

const spec = fieldWatchSpec.parse({
  directionId: "d",
  zone: "Asia/Shanghai",
  termMonths: 6,
  publicationWindow: "last_6_months",
  includeExisting: true,
});
const saved = {
  kind: "paper" as const,
  id: "p",
  title: "SEER",
  publishedAt: "2024-11",
  directionIds: ["d"],
  doi: "10.18653/v1/2024.emnlp-main.178",
  readStatus: "reading" as const,
};
const radar = {
  kind: "radar" as const,
  id: "r",
  title: saved.title,
  triageStatus: "new" as const,
  doi: "https://doi.org/10.18653/V1/2024.EMNLP-MAIN.178",
  directionIds: ["d"],
  publishedAt: "2024-11",
};
const context = {
  libraryScope: "a",
  activeDirection: { id: "d", revision: "r1" },
  rows: [radar, saved],
  scheduledDay: "2025-04-04",
  coverage: "complete" as const,
};

it("prefers saved work, excludes read aliases from the whole library, and rechecks before delivery", () => {
  const first = previewField(spec, context);
  expect(first.items).toEqual([{ kind: "paper", id: "p" }]);
  expect(first.excluded.duplicate).toBe(1);
  const read = { ...saved, directionIds: [], readStatus: "read" as const };
  const unrelated = { ...radar, id: "other", doi: "10.18653/v1/2024.emnlp-main.58" };
  const current = previewField(spec, { ...context, rows: [radar, read, unrelated] });
  expect(current.items).toEqual([{ kind: "radar", id: "other" }]);
  expect(current.excluded.read).toBe(1);
  expect(current.previewDigest).not.toBe(first.previewDigest);
  expect(
    previewField(spec, { ...context, rows: [{ ...saved, readStatus: "archived" }] }).items,
  ).toEqual([]);
});

it("retains uncertain identities for review and never bridges conflicting editions by title", () => {
  const a = { ...saved, arxivId: "2401.12345v1" };
  const conflict = { ...radar, arxivId: "2401.99999" };
  expect(previewField(spec, { ...context, rows: [a, conflict] }).excluded.identity).toBe(2);
  const linked = {
    ...saved,
    radarItemId: radar.id,
    doi: null,
    readStatus: "read" as const,
    directionIds: [],
  };
  expect(previewField(spec, { ...context, rows: [linked, radar] }).items).toEqual([]);
  const arxiv = [
    { ...saved, doi: null, arxivId: "2401.12345v2" },
    { ...radar, doi: "10.48550/arXiv.2401.12345" },
  ];
  expect(previewField(spec, { ...context, rows: arxiv }).items).toHaveLength(1);
});

it("binds preview to identity and exact source scope, not query order", () => {
  const single = { ...context, rows: [saved] };
  const digest = previewField(spec, single).previewDigest;
  expect(
    previewField(spec, { ...single, rows: [{ ...saved, doi: "10.1000/replacement" }] })
      .previewDigest,
  ).not.toBe(digest);
  const two = [saved, { ...saved, id: "a", doi: "10.1000/b" }];
  const preview = previewField(spec, { ...context, rows: two });
  expect(previewField(spec, { ...context, rows: two.toReversed() })).toEqual(preview);
  expect(
    previewField(spec, { ...context, activeDirection: { id: "d", revision: "r2" } }).scopeDigest,
  ).not.toBe(preview.scopeDigest);
  expect(() => previewField(spec, { ...context, activeDirection: undefined })).toThrow(
    "SCOPE_CHANGED",
  );
  expect(previewField(spec, { ...single, libraryScope: "b" }).previewDigest).not.toBe(digest);
});

it("checks delivery history independently of reading and baseline, and never matches a substring acronym", () => {
  const history = [{ ...radar, disposition: "delivered" as const }];
  expect(previewField(spec, { ...context, history }).excluded.delivered).toBe(1);
  const baseline = [{ ...radar, disposition: "baseline" as const }];
  expect(
    previewField({ ...spec, includeExisting: false }, { ...context, history: baseline }).excluded
      .baseline,
  ).toBe(1);
  expect(previewField(spec, { ...context, history: baseline }).items).toHaveLength(1);
  const topic = fieldWatchSpec.parse({
    topic: "RAG",
    termMonths: null,
    publicationWindow: "any",
    zone: "UTC",
  });
  expect(previewField(topic, { ...context, rows: [{ ...saved, title: "Storage" }] }).items).toEqual(
    [],
  );
  expect(
    previewField(topic, { ...context, rows: [{ ...saved, title: "RAG methods" }] }).items,
  ).toHaveLength(1);
  expect(previewField(spec, { ...context, scheduledDay: "2025-06-06" }).excluded.outside).toBe(1);
  expect(previewField(spec, { ...context, scheduledDay: "2025-05-02" }).excluded.unknown).toBe(1);
});
