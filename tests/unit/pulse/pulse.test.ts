import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRepository, shanghaiDay, type Repository } from "@/server/db";
import { setFollow } from "@/server/social";
import { pulseResponse } from "@/shared/v3";
import { getPulse, refreshPulse } from "@/server/pulse";
import { pulseItems } from "@/server/db/schema";

let repo: Repository;
const day = shanghaiDay();
const now = new Date().toISOString();
beforeEach(() => {
  repo = openRepository(":memory:");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});
afterEach(() => {
  repo.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function sources(url: string) {
  if (url.includes("huggingface.co"))
    return Response.json([
      {
        paper: {
          id: "2612.12345",
          title: "HF paper",
          summary: "Study",
          authors: [{ name: "Yu" }],
          upvotes: 23,
          publishedAt: now,
        },
      },
    ]);
  if (url.includes("api.github.com"))
    return Response.json({
      items: [
        {
          id: 5,
          full_name: "lab/model",
          html_url: "https://github.com/lab/model",
          language: "Python",
          stargazers_count: 1400,
          pushed_at: now,
        },
      ],
    });
  if (url.includes("openalex.org"))
    return Response.json({
      results: [
        {
          display_name: "Scholar work",
          id: "https://openalex.org/W2",
          publication_date: day,
          authorships: [{ author: { id: "A1" } }],
        },
      ],
    });
  if (url.includes("arxiv.org"))
    return new Response(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2612.54321v1</id><title>Agents &amp; evaluation</title><published>${now}</published><author><name>Ye</name></author></entry><entry><title>Old</title><id>https://arxiv.org/abs/2301.12345</id><published>2023-01-01T00:00:00Z</published><updated>${now}</updated></entry></feed>`,
    );
  throw Error("unknown source");
}

it("coalesces refreshes, aggregates verified evidence and reports only observed GitHub changes", async () => {
  await setFollow(repo, "A1", true, { displayName: "Li" });
  const request = vi.fn(async (url: string) => sources(url));
  vi.stubGlobal("fetch", request);
  expect((await getPulse(repo, day, true)).items).toEqual([]);
  expect(request).not.toHaveBeenCalled();
  const [a, b] = await Promise.all([getPulse(repo, day), getPulse(repo, day)]);
  expect(a).toEqual(b);
  const result = pulseResponse.parse(a);
  expect(result.partial).toBe(false);
  expect(result.items.map((i) => i.source).sort()).toEqual([
    "arxiv",
    "github",
    "hf",
    "scholar",
  ]);
  expect(
    result.items.every((i) => Array.isArray(i.evidence.factSnippets)),
  ).toBe(true);
  expect(result.items.find((i) => i.source === "arxiv")?.title).toBe(
    "Agents & evaluation",
  );
  const git = result.items.find((i) => i.source === "github")!;
  expect(git.evidence).toMatchObject({
    sourceLabel: "近期活跃研究仓库",
    metricValue: 1400,
    starsDelta: null,
  });
  expect(result.brief?.sections.flatMap((s) => s.picks)).toHaveLength(4);
  expect(await getPulse(repo, day, true)).toEqual(a);
  expect(request).toHaveBeenCalledTimes(4);
  const yesterday = new Date(Date.parse(day) - 86400000)
    .toISOString()
    .slice(0, 10);
  repo.db
    .insert(pulseItems)
    .values({
      ...git,
      id: "previous",
      day: yesterday,
      evidence: { ...git.evidence, metricValue: 1320 },
    })
    .run();
  const refreshed = await refreshPulse(repo, { day });
  expect(
    refreshed.items.find((i) => i.source === "github")?.evidence.starsDelta,
  ).toBe(80);
});

it.each(["item", "fact", "wrong-owner", "valid"])(
  "checks %s model evidence before persisting the briefing or summaries",
  async (mode) => {
    vi.stubEnv("FOLIO_DISABLE_LLM", "0");
    vi.stubEnv("AI_API_KEY", "fake");
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options: RequestInit) => {
        if (!url.endsWith("/chat/completions")) return sources(url);
        calls++;
        const request = JSON.parse(String(options.body));
        expect(request.response_format).toEqual({ type: "json_object" });
        const { table } = JSON.parse(request.messages[1].content);
        const model = structuredClone(baseline.brief!);
        model.sections.reverse();
        const picks = model.sections.flatMap((s) => s.picks);
        const pick = picks[0];
        const summaries = { [pick.itemId]: "这项工作关注模型评测。" };
        if (mode === "item") pick.itemId = "invented";
        if (mode === "fact") pick.factIds = ["made-up"];
        if (mode === "wrong-owner") pick.factIds = picks[1].factIds;
        expect(table).toHaveLength(3);
        return Response.json({
          choices: [
            { message: { content: JSON.stringify({ ...model, summaries }) } },
          ],
        });
      }),
    );
    const baseline = await refreshPulse(repo, { day, useLlm: false });
    expect(calls).toBe(0);
    const [result, other] = await Promise.all([
      refreshPulse(repo, { day }),
      refreshPulse(repo, { day }),
    ]);
    expect(calls).toBe(1);
    expect(other).toEqual(result);
    if (mode === "valid") {
      expect(result.brief?.sections).toEqual(
        [...baseline.brief!.sections].reverse(),
      );
      expect(
        result.items.some((i) => i.summaryZh === "这项工作关注模型评测。"),
      ).toBe(true);
    } else {
      expect(result.brief).toEqual(baseline.brief);
      expect(result.items.every((i) => i.summaryZh === null)).toBe(true);
    }
    expect(await getPulse(repo, day, true)).toEqual(result);
  },
);

it("isolates failed sources and never invents an item for a failed feed", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("github.com")) return new Response("", { status: 403 });
      if (url.includes("arxiv.org")) return new Response("<html>Error</html>");
      return sources(url);
    }),
  );
  const result = await getPulse(repo, day);
  expect(result.partial).toBe(true);
  expect(result.failedSources?.sort()).toEqual(["arxiv", "github"]);
  expect(result.items.map((i) => i.source)).toEqual(["hf"]);
});

it("accepts empty refresh bodies and rejects impossible calendar dates", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => sources(url)),
  );
  const database = await import("@/server/db");
  vi.spyOn(database, "repository").mockReturnValue(repo);
  const { GET } = await import("@/app/api/pulse/route");
  const { POST } = await import("@/app/api/pulse/refresh/route");
  const url = "http://localhost/api/pulse";
  expect((await GET(new Request(url + "?day=2026-02-31"))).status).toBe(400);
  const response = await POST(
    new Request(url + "/refresh", {
      method: "POST",
      body: new Uint8Array(),
      headers: { "content-length": "0" },
    }),
  );
  expect(response.status).toBe(200);
  expect(
    pulseResponse.parse(await response.json()).items.length,
  ).toBeGreaterThan(0);
});

it("queries recent AI research repos without topic:education and filters tutorial mega-lists", async () => {
  const githubUrls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("api.github.com")) {
        githubUrls.push(new URL(url));
        return Response.json({
          items: [
            {
              id: 101,
              full_name: "freeCodeCamp/freeCodeCamp",
              html_url: "https://github.com/freeCodeCamp/freeCodeCamp",
              language: "TypeScript",
              stargazers_count: 460000,
              pushed_at: now,
              description: "freeCodeCamp open-source codebase and curriculum",
            },
            {
              id: 102,
              full_name: "EbookFoundation/free-programming-books",
              html_url: "https://github.com/EbookFoundation/free-programming-books",
              language: null,
              stargazers_count: 403000,
              pushed_at: now,
              description: "Freely available programming books",
            },
            {
              id: 103,
              full_name: "owner/awesome-llm-agents",
              html_url: "https://github.com/owner/awesome-llm-agents",
              language: null,
              stargazers_count: 25000,
              pushed_at: now,
              description: "A curated list of LLM agent resources",
            },
            {
              id: 104,
              full_name: "kamranahmedse/developer-roadmap",
              html_url: "https://github.com/kamranahmedse/developer-roadmap",
              language: "TypeScript",
              stargazers_count: 310000,
              pushed_at: now,
              description: "Interactive roadmaps",
            },
            {
              id: 105,
              full_name: "codecrafters-io/build-your-own-x",
              html_url: "https://github.com/codecrafters-io/build-your-own-x",
              language: "Markdown",
              stargazers_count: 350000,
              pushed_at: now,
              description: "Master programming by recreating technologies",
            },
            {
              id: 201,
              full_name: "ai-lab/agent-eval-bench",
              html_url: "https://github.com/ai-lab/agent-eval-bench",
              language: "Python",
              stargazers_count: 2450,
              pushed_at: now,
              description: "Benchmark framework for evaluating multi-step LLM agents",
            },
          ],
        });
      }
      return sources(url);
    }),
  );

  const result = await refreshPulse(repo, { day, useLlm: false });
  expect(githubUrls).toHaveLength(1);
  const q = githubUrls[0]!.searchParams.get("q")!;
  expect(q).not.toContain("topic:education");
  expect(q).toContain("topic:llm");
  expect(q).toContain("topic:ai-agents");
  expect(q).toContain("created:>=");
  expect(q).toContain("stars:>=150");
  const githubItems = result.items.filter((i) => i.source === "github");
  expect(githubItems.map((i) => i.title)).toEqual(["ai-lab/agent-eval-bench"]);
});

it("persists verified Chinese summaryZh across top pulse items beyond briefing picks", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "fake");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options: RequestInit) => {
      if (url.includes("huggingface.co")) {
        return Response.json(
          [1, 2, 3, 4].map((n) => ({
            paper: {
              id: `2612.1000${n}`,
              title: `HF Research Paper ${n}`,
              summary: `Paper ${n} proposes a new reasoning benchmark.`,
              authors: [{ name: `Author ${n}` }],
              upvotes: 10 * n,
              publishedAt: now,
            },
          })),
        );
      }
      if (!url.endsWith("/chat/completions")) return sources(url);
      const request = JSON.parse(String(options.body));
      const { table } = JSON.parse(request.messages[1].content) as {
        table: Array<{
          itemId: string;
          topic: "论文" | "开源" | "关注";
          action: "读摘要" | "看代码" | "看原文";
          facts: Array<{ id: string; text: string }>;
        }>;
      };
      const picks = table.slice(0, 3);
      const sectionsMap = new Map<
        "论文" | "开源" | "关注",
        Array<{
          itemId: string;
          factIds: string[];
          directionId: null;
          action: "读摘要" | "看代码" | "看原文";
        }>
      >();
      for (const row of picks) {
        const list = sectionsMap.get(row.topic) ?? [];
        list.push({
          itemId: row.itemId,
          factIds: [row.facts[0]!.id],
          directionId: null,
          action: row.action,
        });
        sectionsMap.set(row.topic, list);
      }
      const summaries: Record<string, string> = {};
      for (const row of table) {
        summaries[row.itemId] = "该研究聚焦前沿推理与评测方法。";
      }
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                day,
                sections: [...sectionsMap.entries()].map(([topic, p]) => ({
                  topic,
                  picks: p,
                })),
                summaries,
              }),
            },
          },
        ],
      });
    }),
  );

  const result = await refreshPulse(repo, { day, useLlm: true });
  expect(result.items.length).toBeGreaterThanOrEqual(5);
  const summarized = result.items.filter(
    (item) => item.summaryZh === "该研究聚焦前沿推理与评测方法。",
  );
  expect(summarized.length).toBe(result.items.length);
  const persisted = await getPulse(repo, day, true);
  expect(
    persisted.items.every(
      (item) => item.summaryZh === "该研究聚焦前沿推理与评测方法。",
    ),
  ).toBe(true);
});
