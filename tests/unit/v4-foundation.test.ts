import Database from "better-sqlite3";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import { automationClocks } from "@/server/scheduling";
import { POST as enrichRoute } from "@/app/api/radar/[id]/enrich/route";
import { coarseFilter, scoreCandidates } from "@/server/ai/scorer";
import { radarItems, highlights, newsItems, paperMatrixRows, scholarEdges, scholars } from "@/server/db/schema";
import {
  backfillStatus,
  directionInput,
  jobProgress,
  jobTicket,
  matrixRow,
  newsItem,
  patrolStatus,
  radarInput,
  radarItem,
  scholar,
  scholarEdge,
  scholarGraphResponse,
  synthesisRequest,
  synthesisResponse,
  venueInput,
} from "@/shared";
import { extractAuthorProfiles, openAlexConnector } from "@/server/connectors/openalex";
import {
  computeNextPatrolAt,
  runPatrolTick,
} from "@/server/pipeline/scheduler";
import { registerRadarHooks } from "@/server/pipeline/ports";
import { POST as startBackfill } from "@/app/api/backfill/start/route";
import { GET as getBackfillStatus } from "@/app/api/backfill/status/route";
import { POST as venueBackfill } from "@/app/api/venues/[id]/backfill/route";
import { GET as getPatrol, PUT as putPatrol } from "@/app/api/patrol/status/route";
import { POST as triggerPatrolRoute } from "@/app/api/patrol/trigger/route";
import { POST as triageRoute } from "@/app/api/radar/[id]/triage/route";
import { GET as jobDetail } from "@/app/api/jobs/[id]/route";

let repo: database.Repository;
let folder: string;
const today = database.shanghaiDay();

const direction = directionInput.parse({
  slug: "information-retrieval",
  name: "信息检索与图分析",
  keywords: ["information retrieval", "graph analysis"],
  exclude: ["cryptocurrency", "text-to-image"],
});

const jsonReq = (body: unknown, method = "POST") =>
  new Request("http://localhost", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function waitJob(id: string) {
  return vi.waitFor(
    async () => {
      const res = await jobDetail(new Request("http://localhost"), ctx(id));
      const data = jobProgress.parse(await res.json());
      expect(data.status).toBe("succeeded");
      return data;
    },
    { interval: 10 },
  );
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "folio-v4-"));
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockImplementation(() => repo);
  repo.addDirection(direction);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});

afterEach(() => {
  registerRadarHooks({
    fetchFollowedScholarWorks: undefined,
    upsertScholarEvidence: undefined,
    onPaperSavedHarvestAuthors: undefined,
  });
  repo.close();
  rmSync(folder, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("migrates both a fresh DB and a populated 0001 DB cleanly while preserving all V3 data and adding V4 tables/columns", () => {
  expect(repo.db.all(sql`select * from __drizzle_migrations`)).toHaveLength(19);

  // Prepare a 0001-only DB copy with populated radar_items, papers, highlights, scholars
  const source = join(process.cwd(), "src/server/db/migrations");
  mkdirSync(join(folder, "meta"));
  const journal = JSON.parse(
    readFileSync(join(source, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.slice(0, 2);
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify(journal));
  copyFileSync(
    join(source, "0000_foundation.sql"),
    join(folder, "0000_foundation.sql"),
  );
  copyFileSync(
    join(source, "0001_v3_social_pulse_studio.sql"),
    join(folder, "0001_v3_social_pulse_studio.sql"),
  );

  const v3File = join(folder, "v3.db");
  const client = new Database(v3File);
  migrate(drizzle(client), { migrationsFolder: folder });
  client.exec(`
    INSERT INTO radar_items (id, unique_key, title, external_url, fetched_at, triage_status)
    VALUES ('r1', 'doi:10.1000/v3', 'Legacy V3 Information Retrieval', 'https://example.org/v3', '2026-01-01T00:00:00Z', 'saved');
    INSERT INTO papers (id, unique_key, title, external_url, radar_item_id, created_at, updated_at)
    VALUES ('p1', 'doi:10.1000/v3', 'Legacy V3 Information Retrieval', 'https://example.org/v3', 'r1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO highlights (id, paper_id, page, rects_json, text, color, annotation, kind, image_path, created_at, updated_at)
    VALUES ('h1', 'p1', 1, '[{"x":0,"y":0,"width":1,"height":1}]', 'important finding', '#ffff00', NULL, 'text', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO scholars (id, open_alex_id, display_name, created_at, updated_at)
    VALUES ('s1', 'A900010', 'Example Author One', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO scholars (id, open_alex_id, display_name, created_at, updated_at)
    VALUES ('s2', 'A900013', 'Example Author Three', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  client.close();

  const upgradedCopy = join(folder, "upgraded.db");
  copyFileSync(v3File, upgradedCopy);
  const upgraded = database.openRepository(upgradedCopy);
  try {
    expect(
      upgraded.db.all(sql`select * from __drizzle_migrations`),
    ).toHaveLength(19);
    expect(upgraded.db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);

    const migratedRadar = radarItem.parse(upgraded.getRadar("r1"));
    expect(migratedRadar).toMatchObject({
      id: "r1",
      triageStatus: "saved",
      authorProfiles: [],
      venueFullName: null,
      venueTier: null,
    });

    expect(upgraded.listPapers("Legacy")).toHaveLength(1);
    expect(upgraded.db.select().from(highlights).all()).toHaveLength(1);

    const migratedScholars = upgraded.db.select().from(scholars).all();
    expect(migratedScholars).toHaveLength(2);
    expect(scholar.parse(migratedScholars[0])).toMatchObject({
      homepageUrl: null,
      googleScholarUrl: null,
      dblpUrl: null,
      linksCheckedAt: null,
    });

    // Verify new V4 tables work end-to-end with Zod contracts
    const edge = upgraded.db
      .insert(scholarEdges)
      .values({
        sourceScholarId: "s1",
        targetScholarId: "s2",
        weight: 3,
        sharedWorks: [
          { title: "Joint IR Study", year: 2025, doi: "10.1000/joint", venue: "LANGX" },
        ],
      })
      .returning()
      .get();
    expect(scholarEdge.parse(edge)).toMatchObject({
      sourceScholarId: "s1",
      targetScholarId: "s2",
      weight: 3,
    });
    expect(
      scholarGraphResponse.parse({
        nodes: migratedScholars,
        edges: [edge],
        missingLinksCount: 2,
      }).edges,
    ).toHaveLength(1);

    const news = upgraded.db
      .insert(newsItems)
      .values({
        day: today,
        category: "跨学科研究",
        headlineZh: "气候大模型新评测基准发布",
        summaryZh: "覆盖中小学与高校实地调查场景。",
        sourceName: "Other Digest",
        sourceUrl: "https://example.org/news/1",
        rank: 1,
      })
      .returning()
      .get();
    expect(newsItem.parse(news)).toMatchObject({ rank: 1, category: "跨学科研究" });

    const row = upgraded.db
      .insert(paperMatrixRows)
      .values({
        paperId: "p1",
        problemZh: "索引状态与排序状态解耦",
        theoryAnchor: "IRT + Bloom",
        methodZh: "双状态神经追踪",
        datasetEval: "Corpus-A",
        limitationZh: "样本局限于数学学科",
        researchGapZh: "缺乏跨语种检索评测",
        mode: "llm",
      })
      .returning()
      .get();
    expect(matrixRow.parse(row)).toMatchObject({ paperId: "p1", mode: "llm" });
    expect(
      synthesisRequest.parse({ question: "对比不同信息检索方法的长期迁移" })
        .question,
    ).toContain("信息检索");
    expect(
      synthesisResponse.parse({
        answerMd: "综合分析...",
        citations: [
          {
            paperId: "p1",
            title: "Legacy V3 Information Retrieval",
            authors: ["Baker"],
            year: 2025,
          },
        ],
        reviewerCritiques: ["需补充跨学科验证"],
        mode: "llm",
      }).citations,
    ).toHaveLength(1);
  } finally {
    upgraded.close();
  }
});

it("extracts first/middle/last author positions, corresponding flag, openAlexId, institutions and venueFullName from OpenAlex", async () => {
  const profiles = extractAuthorProfiles([
    {
      author_position: "first",
      is_corresponding: false,
      author: {
        id: "https://openalex.org/A5000001",
        display_name: "Wei Chen",
        orcid: "https://orcid.org/0000-0001-1111-1111",
      },
      institutions: [{ display_name: "Example Institute" }],
    },
    {
      author_position: "middle",
      is_corresponding: false,
      author: {
        id: "https://openalex.org/A5000002",
        display_name: "Sample Author Two",
      },
      raw_affiliation_strings: ["Beijing Normal University, China"],
    },
    {
      author_position: "last",
      is_corresponding: true,
      author: {
        id: "https://openalex.org/A5000003",
        display_name: "Example Author One",
      },
      institutions: [{ display_name: "Example Institute" }],
    },
  ]);

  expect(profiles).toEqual([
    {
      name: "Wei Chen",
      openAlexId: "A5000001",
      orcid: "https://orcid.org/0000-0001-1111-1111",
      affiliation: "Example Institute",
      position: "first",
      isCorresponding: false,
    },
    {
      name: "Sample Author Two",
      openAlexId: "A5000002",
      orcid: null,
      affiliation: "Beijing Normal University, China",
      position: "middle",
      isCorresponding: false,
    },
    {
      name: "Example Author One",
      openAlexId: "A5000003",
      orcid: null,
      affiliation: "Example Institute",
      position: "last",
      isCorresponding: true,
    },
  ]);

  vi.stubGlobal("fetch", async () =>
    Response.json({
      results: [
        {
          id: "https://openalex.org/W9001",
          display_name: "Information Retrieval with Institutional Signals",
          doi: "https://doi.org/10.1016/j.compedu.2026.001",
          publication_date: today,
          publication_year: Number(today.slice(0, 4)),
          cited_by_count: 15,
          abstract:
            "A randomized controlled experiment studies information retrieval across university operators.",
          primary_location: {
            landing_page_url: "https://www.sciencedirect.com/science/article/1",
            source: {
              id: "https://openalex.org/S900010008",
              display_name: "Open Research Series 8",
            },
          },
          authorships: [
            {
              author_position: "first",
              is_corresponding: true,
              author: {
                id: "https://openalex.org/A5000011",
                display_name: "Sample Author One",
              },
              institutions: [{ display_name: "Example University" }],
            },
          ],
        },
      ],
    }),
  );

  const candidates = await openAlexConnector.fetchCandidates({
    config: { sourceId: "S900010008" },
    limit: 5,
  });
  expect(candidates).toHaveLength(1);
  expect(candidates[0]).toMatchObject({
    venueFullName: "Open Research Series 8",
    venueSourceId: "S900010008",
    authorProfiles: [
      {
        name: "Sample Author One",
        openAlexId: "A5000011",
        affiliation: "Example University",
        position: "first",
        isCorresponding: true,
      },
    ],
  });
});

it("enqueues single-venue backfill via POST /api/venues/[id]/backfill and reports 2015–2026 histogram in /api/backfill/status", async () => {
  expect(
    (await venueBackfill(jsonReq({}), ctx("missing-venue"))).status,
  ).toBe(404);

  const kdd = repo.addVenue(
    venueInput.parse({
      abbr: "KDD",
      fullName: "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
      kind: "conference",
      rankSystem: "ccf",
      rankValue: "CCF-A",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S4363608767" },
    }),
  );

  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const u = new URL(input);
    urls.push(u);
    return Response.json({
      results: [
        {
          id: "https://openalex.org/W-2015-dkt",
          display_name: "Deep Information Retrieval Foundations",
          doi: "https://doi.org/10.1145/2015.001",
          publication_date: "2015-08-10",
          publication_year: 2015,
          cited_by_count: 1200,
          abstract:
            "A longitudinal experiment applying recurrent neural networks to multilingual document retrieval.",
          primary_location: {
            landing_page_url: "https://dl.acm.org/doi/10.1145/2015.001",
            source: {
              id: "https://openalex.org/S4363608767",
              display_name: "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
            },
          },
        },
        {
          id: "https://openalex.org/W-2022-kt",
          display_name: "Contrastive Information Retrieval on Laboratory Logs",
          doi: "https://doi.org/10.1145/2022.002",
          publication_date: "2022-08-14",
          publication_year: 2022,
          cited_by_count: 85,
          abstract:
            "Controlled experiments compare multilingual document retrieval accuracy across multiple datasets.",
          primary_location: {
            landing_page_url: "https://dl.acm.org/doi/10.1145/2022.002",
            source: {
              id: "https://openalex.org/S4363608767",
              display_name: "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
            },
          },
        },
      ],
    });
  });

  const res = await venueBackfill(
    jsonReq({ yearFrom: 2015, yearTo: 2026 }),
    ctx(kdd.id),
  );
  expect(res.status).toBe(202);
  const ticket = jobTicket.parse(await res.json());
  expect(ticket.stream).toBe("backfill");
  const done = await waitJob(ticket.jobId);
  expect(done.inserted).toBe(2);
  expect(urls.length).toBeGreaterThanOrEqual(1);
  expect(urls[0]!.searchParams.get("filter")).toContain(
    "primary_location.source.id:S4363608767",
  );
  expect(urls[0]!.searchParams.get("filter")).toContain(
    "publication_year:2015-",
  );

  const statusRes = await getBackfillStatus();
  expect(statusRes.status).toBe(200);
  const statusData = backfillStatus.parse(await statusRes.json());
  expect(statusData.total).toBe(2);
  expect(statusData.yearHistogram?.["2015"]).toBe(1);
  expect(statusData.yearHistogram?.["2022"]).toBe(1);
  expect(statusData.byVenueCount).toBe(1);
  expect(statusData.byDirection?.[repo.listDirections()[0]!.id]).toBe(2);

  // Also test POST /api/backfill/start default V4 2015-2026 invocation
  const deepRes = await startBackfill(jsonReq({ yearFrom: 2015, yearTo: 2026, includeClassics: false }));
  expect(deepRes.status).toBe(202);
  const deepTicket = jobTicket.parse(await deepRes.json());
  await waitJob(deepTicket.jobId);
});

it("reports the current library clock independently of the stored patrol configuration", async () => {
  vi.spyOn(database, "existingRepository").mockReturnValue(repo);
  const read = () => getPatrol();
  const stopped = await read();
  expect(stopped.headers.get("X-OpenFOLIO-Scheduling")).toBe("disabled");
  const saved = await stopped.json();
  expect(saved.enabled).toBe(true);
  automationClocks.add(repo);
  try {
    const active = await read();
    expect(active.headers.has("X-OpenFOLIO-Scheduling")).toBe(false);
    expect(await active.json()).toMatchObject({ enabled: saved.enabled, times: saved.times });
  } finally {
    automationClocks.delete(repo);
  }
  expect((await read()).headers.get("X-OpenFOLIO-Scheduling")).toBe("disabled");
});

it("manages automatic patrol schedule via GET/PUT /api/patrol/status, POST /api/patrol/trigger and runPatrolTick", async () => {
  // Default config
  const initialRes = await getPatrol();
  expect(initialRes.status).toBe(200);
  const initial = patrolStatus.parse(await initialRes.json());
  expect(initial).toMatchObject({
    enabled: true,
    times: ["08:00", "20:00"],
    timezone: "Asia/Shanghai",
    lastPatrolAt: null,
  });
  expect(initial.nextPatrolAt).toBeTruthy();

  // Compute nextPatrolAt deterministically in Asia/Shanghai
  const morningUtc = Date.parse("2026-12-15T07:30:00+08:00");
  expect(
    computeNextPatrolAt(
      { enabled: true, times: ["08:00", "20:00"], timezone: "Asia/Shanghai" },
      morningUtc,
    ),
  ).toBe(new Date("2026-12-15T08:00:00+08:00").toISOString());

  const lateNightUtc = Date.parse("2026-12-15T21:00:00+08:00");
  expect(
    computeNextPatrolAt(
      { enabled: true, times: ["08:00", "20:00"], timezone: "Asia/Shanghai" },
      lateNightUtc,
    ),
  ).toBe(new Date("2026-12-16T08:00:00+08:00").toISOString());

  // PUT invalid format -> 400
  expect(
    (await putPatrol(jsonReq({ times: ["25:99"] }, "PUT"))).status,
  ).toBe(400);
  expect(
    (
      await putPatrol(
        jsonReq(
          { times: ["01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00"] },
          "PUT",
        ),
      )
    ).status,
  ).toBe(400);

  // PUT valid update
  const updatedRes = await putPatrol(
    jsonReq({ enabled: true, times: ["21:30", "09:00"] }, "PUT"),
  );
  expect(updatedRes.status).toBe(200);
  const updated = patrolStatus.parse(await updatedRes.json());
  expect(updated.times).toEqual(["09:00", "21:30"]);

  // Disable patrol -> nextPatrolAt is null
  const disabledRes = await putPatrol(jsonReq({ enabled: false }, "PUT"));
  expect(patrolStatus.parse(await disabledRes.json()).nextPatrolAt).toBeNull();

  // Re-enable and verify runPatrolTick fires once per due slot
  await putPatrol(jsonReq({ enabled: true, times: ["09:00", "21:30"] }, "PUT"));
  repo.addVenue(
    venueInput.parse({
      abbr: "KDD",
      fullName: "KDD",
      kind: "conference",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S42" },
    }),
  );
  vi.stubGlobal("fetch", async () => Response.json({ results: [] }));

  const slotTime = Date.parse("2026-12-15T09:05:00+08:00");
  const firstTick = runPatrolTick(repo, slotTime);
  expect(firstTick?.stream).toBe("latest");
  const duplicateTick = runPatrolTick(repo, slotTime + 60_000);
  expect(duplicateTick).toBeNull();
  await waitJob(firstTick!.jobId);

  // Manual trigger returns 202
  const trigRes = await triggerPatrolRoute();
  expect(trigRes.status).toBe(202);
  const trigTicket = jobTicket.parse(await trigRes.json());
  await waitJob(trigTicket.jobId);
});

it("auto-harvests missing first and corresponding authors into scholars when saving via POST /api/radar/[id]/triage", async () => {
  // Pre-seed one existing scholar to verify no duplicate insertion
  repo.db
    .insert(scholars)
    .values({
      openAlexId: "A5000001",
      displayName: "Existing Author",
      group: "primary",
    })
    .run();

  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/harvest-test",
      title: "Dual-State Signal Tracking in Network Dynamics",
      authors: ["Existing Author", "Middle Coauthor", "New First Author", "Corresponding Prof"],
      externalUrl: "https://example.org/harvest-test",
      abstract: "A randomized experiment studying multilingual document retrieval.",
      authorProfiles: [
        {
          name: "Existing Author",
          openAlexId: "A5000001",
          orcid: null,
          affiliation: "Uni A",
          position: "first",
          isCorresponding: false,
        },
        {
          name: "Middle Coauthor",
          openAlexId: "A5000002",
          orcid: null,
          affiliation: "Uni B",
          position: "middle",
          isCorresponding: false,
        },
        {
          name: "New First Author",
          openAlexId: "A5000003",
          orcid: "https://orcid.org/0000-0002-0000-0003",
          affiliation: "Example Institute",
          position: "first",
          isCorresponding: false,
        },
        {
          name: "Corresponding Prof",
          openAlexId: "A5000004",
          orcid: null,
          affiliation: "MIT",
          position: "last",
          isCorresponding: true,
        },
      ],
    }),
  );

  const res = await triageRoute(jsonReq({ action: "save" }), ctx(item.id));
  expect(res.status).toBe(200);
  const payload = await res.json();
  expect(payload.ok).toBe(true);
  expect(payload.addedScholars).toHaveLength(2);
  expect(payload.addedScholars.map((s: { openAlexId: string }) => s.openAlexId)).toEqual([
    "A5000003",
    "A5000004",
  ]);

  const savedScholars = repo.db.select().from(scholars).all();
  expect(savedScholars.map((s) => s.openAlexId).sort()).toEqual([
    "A5000001",
    "A5000003",
    "A5000004",
  ]);
  // Middle non-corresponding author A5000002 must NOT be harvested
  expect(
    repo.db
      .select()
      .from(scholars)
      .where(eq(scholars.openAlexId, "A5000002"))
      .get(),
  ).toBeUndefined();
});

it("enriches a radar card on demand via POST /api/radar/[id]/enrich and caps excluded/zero-match papers <= 35", async () => {
  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/enrich-test",
      title: "Information Retrieval with Attention Mechanisms",
      authors: ["Ada"],
      externalUrl: "https://example.org/enrich-test",
      abstract: "We evaluate multilingual document retrieval on three longitudinal datasets.",
    }),
  );

  // Rules fallback mode (FOLIO_DISABLE_LLM=1)
  const rulesRes = await enrichRoute(jsonReq({}), ctx(item.id));
  expect(rulesRes.status).toBe(200);
  const rulesBody = await rulesRes.json();
  expect(rulesBody.mode).toBe("rules");
  expect(rulesBody.item.aiTldr).toBe("");
  expect(rulesBody.item.aiTransferNote).toBe("");

  // LLM mode with oneLineZh alias
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "mock-key");
  vi.stubGlobal("fetch", async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              results: [
                {
                  index: 0,
                  oneLineZh: "用注意力机制建模索引更新状态随时间演化的追踪模型",
                  methodZh: "在三个纵向作答数据集上对比注意力信息检索与经典基线",
                  findingZh: "注意力权重能定位关键查询词并提升检索预测准确率",
                  transferZh: "可作为文档索引模块的基线对照设计",
                  matchedDirectionIds: [repo.listDirections()[0]!.id],
                  dimensions: {
                    taskFit: 36,
                    methodEvidence: 30,
                    verifiableTransfer: 16,
                  },
                },
              ],
            }),
          },
        },
      ],
    }),
  );

  const llmRes = await enrichRoute(jsonReq({}), ctx(item.id));
  expect(llmRes.status).toBe(200);
  const llmBody = await llmRes.json();
  expect(llmBody.mode).toBe("llm");
  expect(llmBody.item.aiTldr).toContain("用注意力机制建模索引更新状态随时间演化的追踪模型");
  expect(repo.db.select().from(radarItems).where(eq(radarItems.id, item.id)).get()?.aiTldr).toBe(
    llmBody.item.aiTldr,
  );

  // Verify exclusion term & zero-direction cap <= 35 even for scholar works
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const excludedScored = await scoreCandidates(
    [
      {
        uniqueKey: "title:excluded-scholar",
        title: "Cryptocurrency mining in participant dorms",
        authors: ["Ada"],
        externalUrl: "https://example.org/crypto",
        abstract: "We analyze cryptocurrency wallets used by participants.",
        rawSource: "openalex",
        scholarIds: ["s1"],
      },
    ],
    repo.listDirections(),
    undefined,
    false,
  );
  expect(excludedScored.items[0]!.score.aiScore).toBeLessThanOrEqual(35);

  // Verify that user exclusions override direct matches
  expect(
    coarseFilter(
      {
        uniqueKey: "title:t2i-kt",
        title: "Text-to-Image Diffusion for Information Retrieval Visualizations",
        authors: ["Bob"],
        externalUrl: "https://example.org/t2i",
        abstract: "We propose a text-to-image synthesis pipeline.",
        rawSource: "openalex",
      },
      repo.listDirections(),
    ),
  ).toBeNull();
});
