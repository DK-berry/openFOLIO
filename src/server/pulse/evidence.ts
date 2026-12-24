import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { type Direction, type PulseItem } from "@/shared";
import { pulseItems } from "../db/schema";
import type { Repository } from "../db";

export type Transaction = Parameters<
  Parameters<Repository["db"]["transaction"]>[0]
>[0];
export type Observation = Pick<
  PulseItem,
  "source" | "externalId" | "title" | "url" | "publishedAt" | "canonicalKey"
> & {
  evidence: Record<string, unknown> & {
    sourceLabel: string;
    metricLabel: string | null;
    metricValue: number | null;
    abstract?: string | null;
  };
};

const domains: [RegExp, string][] = [
  [/application|deployment|workflow/i, "应用实践"],
  [/agent/i, "智能体"],
  [/language model|\bllms?\b/i, "大语言模型"],
  [/multi.?modal/i, "多模态"],
  [/reasoning/i, "推理"],
  [/machine learning/i, "机器学习"],
];
export function matches(text: string, directions: Direction[]) {
  const haystack = text.toLowerCase();
  const contains = (word: string) =>
    !!word.trim() && haystack.includes(word.toLowerCase());
  return directions
    .filter(
      (d) =>
        d.enabled && !d.exclude.some(contains) && d.keywords.some(contains),
    )
    .sort((a, b) => b.weight - a.weight);
}

export function recordObservation(
  tx: Transaction,
  day: string,
  row: Observation,
  directions: Direction[],
) {
  const observedAt = new Date().toISOString();
  const { title, source, externalId, publishedAt, evidence: e } = row;
  const text = title + " " + (e.abstract ?? "");
  const relevant = matches(text, directions);
  const topicTags = [
    ...relevant.map((d) => d.name),
    ...domains.flatMap(([pattern, tag]) => (pattern.test(text) ? [tag] : [])),
  ].slice(0, 3);
  if (!topicTags.length)
    topicTags.push(source === "github" ? "开源研究" : "学术研究");
  const snippets = [
    title,
    e.sourceLabel,
    e.metricLabel,
    publishedAt,
    e.scholarName,
    e.venue,
    e.abstract?.slice(0, 320),
  ];
  const factSnippets = snippets.flatMap((value, index) => {
    if (typeof value !== "string" || !value.trim()) return [];
    const id = createHash("sha256")
      .update(JSON.stringify([day, source, externalId, index, value]))
      .digest("hex")
      .slice(0, 20);
    return [{ id, text: value }];
  });
  const evidence = {
    ...e,
    topicTags,
    directionIds: relevant.map((d) => d.id),
    factSnippets,
  };
  const key = and(
    eq(pulseItems.day, day),
    eq(pulseItems.source, source),
    eq(pulseItems.externalId, externalId),
  );
  const previous = tx
    .select({
      id: pulseItems.id,
      title: pulseItems.title,
      summary: pulseItems.summaryZh,
      evidence: pulseItems.evidence,
    })
    .from(pulseItems)
    .where(key)
    .get();
  const values = { ...row, day, evidence, observedAt };
  if (!previous) {
    tx.insert(pulseItems).values(values).run();
    return 1;
  }
  const unchanged =
    previous.title === title &&
    JSON.stringify(previous.evidence.factSnippets) ===
      JSON.stringify(factSnippets);
  tx.update(pulseItems)
    .set({ ...values, summaryZh: unchanged ? previous.summary : null })
    .where(eq(pulseItems.id, previous.id))
    .run();
  return 0;
}
