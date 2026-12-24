import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paperInput, radarInput } from "@/shared";
import { openRepository, shanghaiDay, type Repository } from "@/server/db";
import {
  searchScholars,
  setFollow,
  scholarDetail,
  syncScholars,
} from "@/server/social";
import { scholars, pulseItems } from "@/server/db/schema";

let repo: Repository;
beforeEach(() => {
  repo = openRepository(":memory:");
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("caches author searches independently of DOI matches and preserves follow state", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const request = vi.fn(async (url: string) =>
    Response.json(
      url.includes("/authors?")
        ? {
            results: [1, 2].map((i) => ({
              id: "https://openalex.org/A" + i,
              display_name: "Chen",
              cited_by_count: 5 - i,
            })),
          }
        : {
            title: "A work",
            id: "https://openalex.org/W3",
            authorships: [{ author: { id: "https://openalex.org/A2" } }],
          },
    ),
  );
  vi.stubGlobal("fetch", request);
  const input = { q: "Chen", doi: "10.1234/example" };
  expect((await searchScholars(repo, input))[0]).toMatchObject({
    openAlexId: "A2",
    matchedWork: true,
    representativeWorks: [{ title: "A work" }],
  });
  const first = await setFollow(repo, "A2", true);
  expect(first?.followedAt).toBeTruthy();
  expect(await setFollow(repo, "A2", true)).toEqual(first);
  expect(
    (await searchScholars(repo, { ...input, q: " chen " }))[0].followedAt,
  ).toBe(first?.followedAt);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await setFollow(repo, "A2", false)).toEqual(
    await setFollow(repo, "A2", false),
  );
  expect((await searchScholars(repo, { q: "Chen" }))[0]).toMatchObject({
    openAlexId: "A1",
    followedAt: null,
  });
});

it("cross-references cached works against current library and radar records", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  await setFollow(repo, "A1", true, { displayName: "Chen" });
  const request = vi.fn(async () =>
    Response.json({
      results: [
        {
          id: "https://openalex.org/W1",
          doi: "https://doi.org/10.1234/TEST",
          display_name: "Sample Study",
          publication_date: "2026-10-11",
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", request);
  expect((await scholarDetail(repo, "A1"))?.works[0].inLibrary).toBe(false);
  const paper = repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:one",
      title: "Other",
      authors: [],
      doi: "10.1234/test",
      externalUrl: "https://example.org",
    }),
  );
  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "title:two",
      title: "Sample: Study!",
      authors: [],
      externalUrl: "https://example.org",
      matchedDirectionIds: [],
    }),
  );
  expect((await scholarDetail(repo, "A1"))?.works[0]).toMatchObject({
    paperId: paper.id,
    radarItemId: item.id,
    inLibrary: true,
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("verifies authorships, merges coauthors and does not advance sync dates on a failed batch", async () => {
  for (const id of ["A1", "A2"])
    await setFollow(repo, id, true, { displayName: id });
  const request = vi.fn(async () =>
    Response.json({
      results: [["A1", "A2"], ["A3"]].map((ids, i) => ({
        id: "https://openalex.org/W" + i,
        title: "Study " + i,
        publication_date: shanghaiDay(),
        authorships: ids.map((id) => ({ author: { id } })),
      })),
    }),
  );
  vi.stubGlobal("fetch", request);
  expect(await syncScholars(repo)).toEqual({
    syncedScholars: 2,
    newWorks: 1,
    failedBatches: 0,
  });
  expect((await syncScholars(repo)).newWorks).toBe(0);
  const items = repo.db.select().from(pulseItems).all();
  expect(items).toHaveLength(1);
  expect(items[0].evidence.scholarIds).toEqual(["A1", "A2"]);
  const rows = repo.db.select().from(scholars).all();
  expect(rows.every((row) => row.lastSyncedAt)).toBe(true);
  request.mockRejectedValueOnce(new Error("offline"));
  expect(await syncScholars(repo)).toEqual({
    syncedScholars: 0,
    newWorks: 0,
    failedBatches: 1,
  });
  expect(repo.db.select().from(scholars).all()).toEqual(rows);
});

it("writes followed evidence in a real latest radar job and hides it after unfollow", async () => {
  const { registerV3SocialAndPulseHooks } = await import("@/server/social");
  const { enqueueRadarSync, getJob } =
    await import("@/server/pipeline/job-runner");
  const { readPulse } = await import("@/server/pulse");
  registerV3SocialAndPulseHooks();
  await setFollow(repo, "A6", true, { displayName: "Eva" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        results: [
          {
            id: "https://openalex.org/W123",
            title: "A reproducibility study",
            abstract_inverted_index: { A: [0], reproducibility: [1], experiment: [2] },
            publication_date: shanghaiDay(),
            authorships: [{ author: { id: "A6", display_name: "Eva" } }],
          },
        ],
      }),
    ),
  );
  const { jobId } = enqueueRadarSync(repo, { stream: "latest", useLlm: false });
  await vi.waitFor(() => expect(getJob(repo, jobId)?.status).toBe("succeeded"));
  expect(readPulse(repo).items).toMatchObject([
    { source: "scholar", evidence: { scholarName: "Eva" } },
  ]);
  expect(repo.listFeed("latest")).toMatchObject([
    { matchedScholarIds: ["A6"] },
  ]);
  await setFollow(repo, "A6", false);
  expect(readPulse(repo).items).toHaveLength(0);
});

it("does not cache empty results when OpenAlex author search fails or times out", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const request = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
    .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
    .mockResolvedValueOnce(new Response("Challenge", { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({
        results: [
          {
            id: "https://openalex.org/A5099999999",
            display_name: "Transient Test Scholar",
            cited_by_count: 120,
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", request);

  expect(await searchScholars(repo, { q: "Transient Test Scholar" })).toEqual(
    [],
  );
  expect(await searchScholars(repo, { q: "Transient Test Scholar" })).toEqual(
    [],
  );
  expect(await searchScholars(repo, { q: "Transient Test Scholar" })).toEqual(
    [],
  );
  const recovered = await searchScholars(repo, {
    q: "Transient Test Scholar",
  });
  expect(recovered).toMatchObject([
    {
      openAlexId: "A5099999999",
      displayName: "Transient Test Scholar",
    },
  ]);
  expect(request).toHaveBeenCalledTimes(4);
});

it("enriches verified ORCID links and computes local co-authorship graph edges", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  repo.db
    .insert(scholars)
    .values([
      {
        openAlexId: "A7001",
        displayName: "Graph Scholar One",
        orcid: "https://orcid.org/0000-0000-9999-0021",
        group: "primary",
      },
      {
        openAlexId: "A7002",
        displayName: "Graph Scholar Two",
        homepageUrl: "https://manual.example.org/two",
        googleScholarUrl: "https://scholar.google.com/citations?user=two",
        orcid: "https://orcid.org/0000-0000-9999-0022",
        group: "primary",
      },
    ])
    .run();
  repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/social-graph",
      title: "Co-Authored Graph Paper",
      authors: ["Graph Scholar One", "Graph Scholar Two"],
      doi: "10.1000/social-graph",
      publishedAt: "2025-09-01",
      externalUrl: "https://example.org/social-graph",
      authorProfiles: [
        {
          name: "Graph Scholar One",
          openAlexId: "A7001",
          orcid: "https://orcid.org/0000-0000-9999-0021",
          affiliation: null,
          position: "first",
          isCorresponding: true,
        },
        {
          name: "Graph Scholar Two",
          openAlexId: "A7002",
          orcid: null,
          affiliation: null,
          position: "last",
          isCorresponding: false,
        },
      ],
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.openalex.org/authors/A7001")) {
        return Response.json({
          id: "https://openalex.org/A7001",
          orcid: "https://orcid.org/0000-0000-9999-0021",
          last_known_institutions: [{ display_name: "Graph University" }],
          summary_stats: { h_index: 42 },
          works_count: 120,
          cited_by_count: 9000,
        });
      }
      if (url.startsWith("https://api.openalex.org/authors/A7002")) {
        return Response.json({ id: "https://openalex.org/A7002" });
      }
      if (url.startsWith("https://pub.orcid.org/v3.0/")) {
        return Response.json({
          "researcher-url": [
            { url: { value: "https://scholar.google.com/citations?user=one" } },
            { url: { value: "https://one.example.org" } },
          ],
        });
      }
      return new Response("unexpected", { status: 500 });
    }),
  );
  const { enrichScholarLinks, getScholarGraph, registerV4SocialHooks } =
    await import("@/server/social");
  registerV4SocialHooks();
  const enriched = await enrichScholarLinks(repo, "A7001");
  expect(enriched).toMatchObject({
    homepageUrl: "https://one.example.org",
    googleScholarUrl: "https://scholar.google.com/citations?user=one",
    affiliation: "Graph University",
    hIndex: 42,
  });
  expect(enriched?.linksCheckedAt).toBeTruthy();
  await enrichScholarLinks(repo, "A7002");
  const graph = await getScholarGraph(repo);
  expect(graph.nodes).toHaveLength(2);
  expect(graph.missingLinksCount).toBe(0);
  expect(graph.edges).toHaveLength(1);
  expect(graph.edges[0]).toMatchObject({
    weight: 1,
    sharedWorks: [
      {
        title: "Co-Authored Graph Paper",
        year: 2025,
        doi: "10.1000/social-graph",
        venue: null,
      },
    ],
  });
});

it("does not pollute scholars table on search or unsaved detail inspection, persisting only on follow", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const request = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/authors?")) {
      return Response.json({
        results: [
          {
            id: "https://openalex.org/A5010000001",
            display_name: "Yizhou Fan",
            cited_by_count: 1800,
            works_count: 65,
            summary_stats: { h_index: 22 },
            last_known_institutions: [{ display_name: "Peking University" }],
          },
          {
            id: "https://openalex.org/A5010000002",
            display_name: "Yizhou FAN",
            cited_by_count: 120,
          },
          {
            id: "https://openalex.org/A5010000003",
            display_name: "怡舟 樊",
            cited_by_count: 15,
          },
        ],
      });
    }
    if (url.includes("/authors/A5010000099")) {
      return Response.json({
        id: "https://openalex.org/A5010000099",
        display_name: "Unsaved Live Scholar",
        cited_by_count: 420,
        works_count: 18,
        summary_stats: { h_index: 9 },
        last_known_institutions: [{ display_name: "Live Lab" }],
      });
    }
    if (url.includes("/works?")) {
      return Response.json({
        results: [
          {
            id: "https://openalex.org/W999",
            display_name: "Self-Regulated Learning Analytics",
            publication_date: "2026-02-14",
            authorships: [{ author: { id: "https://openalex.org/A5010000099" } }],
          },
        ],
      });
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", request);

  // Searching returns all 3 OpenAlex candidates but writes 0 rows into scholars.
  const candidates = await searchScholars(repo, { q: "Yizhou Fan" });
  expect(candidates).toHaveLength(3);
  expect(candidates[0]).toMatchObject({
    openAlexId: "A5010000001",
    displayName: "Yizhou Fan",
    affiliation: "Peking University",
    followedAt: null,
  });
  expect(repo.db.select().from(scholars).all()).toHaveLength(0);

  // Inspecting an unsaved OpenAlex ID via scholarDetail returns live profile + works without saving.
  const liveDetail = await scholarDetail(repo, "A5010000099");
  expect(liveDetail?.scholar).toMatchObject({
    openAlexId: "A5010000099",
    displayName: "Unsaved Live Scholar",
    affiliation: "Live Lab",
    followedAt: null,
  });
  expect(liveDetail?.works).toHaveLength(1);
  expect(liveDetail?.works[0]?.title).toBe("Self-Regulated Learning Analytics");
  expect(repo.db.select().from(scholars).all()).toHaveLength(0);

  // Following one candidate persists ONLY that scholar into the scholars table.
  const followed = await setFollow(repo, "A5010000001", true);
  expect(followed?.followedAt).toBeTruthy();
  const stored = repo.db.select().from(scholars).all();
  expect(stored).toHaveLength(1);
  expect(stored[0]?.openAlexId).toBe("A5010000001");
});
