import { expect, it } from "vitest";
import {
  normalizedPaperCandidate,
  fetchInput,
  connectorValidation,
} from "@/server/connectors/types";

it("requires normalized candidates and rejects accidental provider fields", () => {
  const item = {
    uniqueKey: "arxiv:1234.5678",
    title: "Reasoning",
    authors: ["A"],
    publishedAt: "2026-09-01",
    externalUrl: "https://arxiv.org/abs/1234.5678",
    rawSource: "arxiv",
  };
  expect(normalizedPaperCandidate.parse(item)).toEqual(item);
  for (const override of [
    { rawSource: undefined },
    { citationCount: -1 },
    { providerId: 42 },
    { uniqueKey: "" },
    { publishedAt: "yesterday" },
  ]) {
    expect(
      normalizedPaperCandidate.safeParse({ ...item, ...override }).success,
    ).toBe(false);
  }
});
it("limits connector queries and validates sample counts", () => {
  expect(fetchInput.safeParse({ config: {}, limit: 0 }).success).toBe(false);
  expect(
    fetchInput.safeParse({
      config: { sourceId: "123" },
      year: 2025,
      since: "2025-11-22",
    }).success,
  ).toBe(true);
  expect(
    connectorValidation.safeParse({ ok: true, message: "ok", sampleCount: -1 })
      .success,
  ).toBe(false);
});
