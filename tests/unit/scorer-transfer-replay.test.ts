import { afterEach, expect, it, vi } from "vitest";
import { directionInput } from "@/shared";
import replay from "./fixtures/scorer-replay.json";
import { coarseFilter, scoreCandidates } from "@/server/ai/scorer";

const directions = ["information retrieval", "software testing", "model calibration", "graph analysis", "time series", "data quality", "query planning", "text mining"].map(name => {
  const slug = name.replaceAll(" ", "-");
  return { ...directionInput.parse({name, slug, keywords: [name], enabled: true}), id: slug };
});
const directionsById = directions as Array<(typeof directions)[number] & { id: string }>;
type ReplayCase = (typeof replay)[number];

function candidate(row: ReplayCase, index: number) {
  return {
    title: row.title,
    authors: [],
    uniqueKey: `title:replay-${index}`,
    externalUrl: `https://example.org/replay-${index}`,
    rawSource: "crossref",
    venueAbbr: row.venueAbbr,
    ...(row.abstract ? { abstract: row.abstract } : {}),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps all 11 no-abstract mis-hits as pending review instead of automatic promotion", async () => {
  const rows = replay.filter((row) => row.label === "mis-hit");
  expect(rows).toHaveLength(11);
  const { items } = await scoreCandidates(
    rows.map(candidate),
    directionsById,
    undefined,
    false,
  );
  expect(items).toHaveLength(11);
  for (const [index, row] of rows.entries()) {
    const input = candidate(row, index);
    const match = coarseFilter(input, directionsById)?.matches[0];
    expect(match).toBeDefined();
    expect(match!.floor).toBe(0);
    expect(match!.ceiling).toBe(49);
    expect(match!.strength).toBe(49);
    expect(match!.strength).toBeLessThan(65);
    expect(row.expectedBefore).toBe(72);
    expect(row.expectedAfter).toBe(49);
    const scored = items.find(
      (item) => item.candidate.uniqueKey === input.uniqueKey,
    );
    expect(scored?.score.aiScore).toBe(row.expectedAfter);
    expect(scored?.score.matchedDirectionIds).toEqual(row.expectedSlugs);
  }
});

it("preserves the 8-direction positive controls without lowering clear experimental evidence", async () => {
  const rows = replay.filter(
    (row) => row.label === "control" && Boolean(row.abstract),
  );
  expect(rows).toHaveLength(18);
  const { items } = await scoreCandidates(
    rows.map(candidate),
    directionsById,
    undefined,
    false,
  );
  expect(items).toHaveLength(18);
  const covered = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const input = candidate(row, index);
    const scored = items.find(
      (item) => item.candidate.uniqueKey === input.uniqueKey,
    );
    expect(scored?.score.aiScore).toBe(row.expectedAfter);
    expect(row.expectedAfter).toBeGreaterThanOrEqual(70);
    expect(scored?.score.matchedDirectionIds).toEqual(row.expectedSlugs);
    for (const slug of row.expectedSlugs) covered.add(slug);
  }
  expect([...covered].sort()).toEqual(
    directions.map(d => d.slug).sort(),
  );
});

it("caps all seven title-only controls even when their titles describe a comparison", async () => {
  const rows = replay.filter(row => row.label === "control" && !row.abstract);
  expect(rows).toHaveLength(7);
  const {items} = await scoreCandidates(rows.map(candidate), directionsById, undefined, false);
  expect(items).toHaveLength(7);
  for (const item of items) expect(item.score.aiScore).toBe(49);
});

it("cannot let an LLM score bypass the no-abstract evidence cap for generic transfer words", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  const misHit = replay.find((row) => row.label === "mis-hit")!;
  vi.stubGlobal("fetch", async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              results: [
                {
                  index: 0,
                  headlineZh: "世界模型与视频生成统一框架",
                  methodZh: "以三维表示统一视频世界模型",
                  findingZh: "作者只报告了索引构建的主要步骤",
                  transferZh: "可在新检索任务上比较召回率和延迟",
                  matchedDirectionIds: ["information-retrieval"],
                  dimensions: {
                    taskFit: 40,
                    methodEvidence: 35,
                    verifiableTransfer: 20,
                    evidence: "Unifying Video and 3D World Models",
                  },
                },
              ],
            }),
          },
        },
      ],
    }),
  );
  const { items, stats } = await scoreCandidates(
    [candidate(misHit, 0)],
    directionsById,
    undefined,
    true,
  );
  expect(stats.llmScored).toBe(1);
  expect(items[0]!.score.aiScore).toBeLessThan(65);
  expect(items[0]!.score.aiScore).toBeLessThanOrEqual(49);
  expect(items[0]!.score.matchedDirectionIds).toEqual(["information-retrieval"]);
});
