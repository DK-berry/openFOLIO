import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import * as db from "@/server/db";
import { seedTestWorkspace } from "./fixtures/workspace";
import { radarList } from "@/shared";
import { openAlexConnector } from "@/server/connectors/openalex";
import { GET as radar } from "@/app/api/radar/route";
import { GET as deadlines } from "@/app/api/deadlines/route";
import { GET as ics } from "@/app/api/deadlines/ics/route";
import { POST as check, GET as status } from "@/app/api/releases/check/route";
import { calibrate } from "@/server/deadlines/ccf-7th";
import {
  listDeadlines,
  syncDeadlines,
  DeadlineListSchema,
  ReleaseListSchema,
} from "@/server/deadlines";
import {
  checkReleases,
  streamPapers,
  inWindow,
} from "@/server/deadlines/release-watcher";
import {
  parseCcf,
  parseAi,
  mergeEdition,
  dateIso,
  acceptRate,
  download,
} from "@/server/deadlines/sources";
import { calendar } from "@/server/deadlines/ics";
import { runDeadlineTick } from "@/server/pipeline/scheduler";

const now = Date.parse("2026-12-21T00:00:00Z");
const id = "iclr-2027";
let repo: db.Repository;
beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_PROXY_URL", "");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ccf = `- title: ICLR
  rank: {ccf: B, core: A*}
  confs:
    - year: 2027
      timezone: UTC+8
      date: April 26-30, 2027
      timeline:
        - deadline: '2026-09-24 00:30:00'
          comment: Research
          abstract_deadline: TBD
`;
const ai = `- title: ICLR
  year: 2027
  start: 2027-04-26
  deadlines:
    - type: notification
      date: '2026-12-16 23:59:59'
      timezone: AoE
    - type: rebuttal_end
      date: '2026-11-18 12:45:00'
      timezone: UTC-7
`;
it("merges per-kind YAML dates, accepts only valid dates and converts offsets", () => {
  const result = mergeEdition(parseCcf(ccf)[0], parseAi(ai)[0]);
  expect(result.milestones.map((m) => [m.type, m.dateIso])).toEqual([
    ["submission", "2026-09-23T16:30:00.000Z"],
    ["rebuttal", "2026-11-18T19:45:00.000Z"],
    ["notification", "2026-12-17T11:59:59.000Z"],
    ["conference", "2027-04-26T00:00:00.000Z"],
  ]);
  expect(result.milestones[0].comment).toBe("Research");
  expect(dateIso("2027-02-29", "AoE")).toBeUndefined();
  expect(dateIso("2027-01-02 04:05", "UTC+05:30")).toBe(
    "2027-01-01T22:35:00.000Z",
  );
  expect(
    acceptRate(
      "- accept_rates: [{year: 2026, submitted: 16150, accepted: 5123}]",
    ),
  ).toBe("2026: 31.7% (5,123/16,150)");
});

it("calibrates CCF independently of stale provider ranks and includes domain meetings", () => {
  for (const k of ["IJCAI", "EMNLP", "COLT", "AAMAS"])
    expect(calibrate(k, "A").ccfRank).toBe("B");
  for (const k of [
    "ICLR",
    "ICML",
    "NeurIPS",
    "KDD",
    "WWW",
    "AAAI",
    "ACM MM",
    "CVPR",
    "ICCV",
    "CSCW",
    "CHI",
    "SIGIR",
    "ACL",
  ])
    expect(calibrate(k, "B").ccfRank).toBe("A");
  for (const k of ["CLIM", "ARCH", "LANGX", "R@S", "LIFEX"])
    expect(calibrate(k, "A")).toMatchObject({ ccfRank: "A", domainCore: false });
});
it("lists offline deadlines, dynamic tracked scope, window boundaries and API stats", async () => {
  expect(listDeadlines(repo, { scope: "tracked" }).items).toHaveLength(0);
  seedTestWorkspace(repo);
  const response = await deadlines(
    new Request(
      "http://localhost/api/deadlines?scope=tracked&year=2027&q=ICLR",
    ),
  );
  const data = DeadlineListSchema.parse(await response.json());
  expect(data.stats).toMatchObject({ total: 1, tracked: 1, upcoming: 1 });
  const item = data.items[0];
  expect(item.nextMilestone?.type).toBe("conference");
  expect(item.milestones).toHaveLength(6);
  expect(inWindow(item, now)).toBe(true);
  expect(inWindow(item, Date.parse("2026-12-16T11:59:58Z"))).toBe(false);
  expect(inWindow(item, Date.parse("2026-12-16T11:59:59Z"))).toBe(true);
  expect(
    listDeadlines(repo, { id: "kdd-2027" }).items[0].milestones.filter(
      (m) => m.type === "submission",
    ),
  ).toHaveLength(2);
  expect(
    (await deadlines(new Request("http://localhost/api/deadlines?year=oops")))
      .status,
  ).toBe(400);
});
it("coalesces daily and manual syncs, caches YAML, persists changes and refuses private redirects", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.endsWith("/iclr.yml")
      ? new Response(
          url.includes("huggingface")
            ? ai
            : url.includes("accept_rates")
              ? ""
              : ccf,
          { headers: { etag: "v1" } },
        )
      : new Response(null, { status: 404 }),
  );
  vi.stubGlobal("fetch", fetcher);
  await Promise.all([
    runDeadlineTick(repo, now),
    runDeadlineTick(repo, now),
    syncDeadlines(repo),
  ]);
  const calls = fetcher.mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  expect((await syncDeadlines(repo)).updated).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(calls);
  const item = listDeadlines(repo, { id }).items[0];
  expect(item.ccfRank).toBe("A");
  expect(item.milestones.some((m) => m.comment === "Research")).toBe(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.redirect("https://127.0.0.1/")),
  );
  await expect(download("https://huggingface.co/file")).rejects.toThrow();
});

const paper = (status: string, index = 1) => ({
  id: "forum" + index,
  status,
  title: "Information retrieval for participants " + index,
  abstract:
    "We conducted randomized experiments with participant responses on learning datasets to predict participant performance and accuracy.",
  author: "Alice; Bob",
});
function mirror(rows: unknown[]) {
  const url =
    "https://huggingface.co/datasets/papercopilot/paperlists/resolve/main/iclr/iclr2027.json";
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith("editions.csv"))
      return new Response(
        "venue,year,records,download\niclr,2027,42762," + url,
      );
    if (input.startsWith("https://api2.openreview.net/groups?"))
      return Response.json({ name: "ChallengeRequiredError" }, { status: 403 });
    if (input !== url) throw Error("Unexpected URL");
    return Response.json(rows, {
      status: new Headers(init?.headers).has("range") ? 206 : 200,
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
it("cancels a Range-ignoring server, handles split UTF-8/escaped braces and rejects truncation", async () => {
  const first = { ...paper("Oral"), title: '中 } { " [ ]', nested: { x: 1 } };
  const bytes = new TextEncoder().encode(JSON.stringify([first]));
  const stream = new ReadableStream({
    start(controller) {
      for (const b of bytes) controller.enqueue(Uint8Array.of(b));
      controller.close();
    },
  });
  expect(await Array.fromAsync(streamPapers(new Response(stream)))).toEqual([
    first,
  ]);
  const cancel = vi.fn();
  const huge = new ReadableStream({
    pull(c) {
      c.enqueue(new Uint8Array(65536).fill(32));
    },
    cancel,
  });
  expect(await Array.fromAsync(streamPapers(new Response(huge), true))).toEqual(
    [],
  );
  expect(cancel).toHaveBeenCalledOnce();
  await expect(
    Array.fromAsync(streamPapers(new Response('[{"id":"a"}'))),
  ).rejects.toThrow();
});
it("distinguishes an unpublished list and records the public mirror fallback on 403", async () => {
  seedTestWorkspace(repo);
  const fetcher = mirror([
    paper("Active"),
    paper("Withdraw"),
    paper("Desk Reject"),
  ]);
  const result = await checkReleases(repo, { id });
  expect(result?.items[0]).toMatchObject({
    status: "awaiting_public_list",
    acceptedTotal: 0,
    importedCount: 0,
  });
  expect(result?.items[0].note).toContain("42,762");
  expect(result?.items[0].note).toContain(
    "openreview_challenge_fallback_papercopilot",
  );
  const requests = fetcher.mock.calls.filter(([url]) => url.endsWith(".json"));
  expect(requests).toHaveLength(1);
  expect(new Headers(requests[0][1]?.headers).get("range")).toBe(
    "bytes=0-262143",
  );
  expect(repo.listRadar()).toHaveLength(0);
});
it("streams accepted matches into the strict latest feed exactly once and preserves legacy responses", async () => {
  seedTestWorkspace(repo);
  mirror([
    paper("Oral", 1),
    paper("Spotlight", 2),
    paper("Poster", 3),
    paper("Reject", 4),
    paper("Withdraw", 5),
    paper("Active", 6),
    {
      ...paper("Accepted", 7),
      title: "Image segmentation for robotic grasping",
      abstract: "Robotics and image segmentation.",
    },
  ]);
  const run = async () =>
    ReleaseListSchema.parse(
      await (
        await check(
          new Request("http://localhost/api/releases/check", {
            method: "POST",
            body: JSON.stringify({ id }),
          }),
        )
      ).json(),
    );
  const [one, two] = await Promise.all([run(), run()]);
  expect(one).toEqual(two);
  expect(one.items[0]).toMatchObject({
    status: "synced",
    acceptedTotal: 4,
    matchedCount: 3,
    importedCount: 3,
  });
  expect((await run()).items[0].importedCount).toBe(0);
  expect(
    ReleaseListSchema.parse(await (await status()).json()).items.find(
      (i) => i.id === id,
    )?.status,
  ).toBe("synced");
  const url = "http://localhost/api/radar?stream=latest&status=new&curated=1";
  expect(
    radarList.parse(await (await radar(new Request(url))).json()),
  ).toHaveLength(3);
  const tagged = await (await radar(new Request(url + "&arrivalTag=1"))).json();
  for (const row of tagged) {
    expect(row.arrivalTag).toBe("新放榜 · ICLR 2027");
    expect(row.entryScore).toBeGreaterThanOrEqual(72);
    expect(row.matchedDirectionIds.length).toBeGreaterThan(0);
  }
  expect(repo.listFeed("backfill")).toHaveLength(0);
});
it("caps a release and deduplicates by normalized titles across changed identifiers", async () => {
  seedTestWorkspace(repo);
  const rows = Array.from({ length: 25 }, (_, i) => paper("Poster", i));
  mirror(rows);
  expect((await checkReleases(repo, { id }))?.items[0].importedCount).toBe(5);
  mirror(
    repo
      .listRadar()
      .map((r) => ({
        ...paper("Oral"),
        title: r.title + "!",
        doi: "10.1000/changed",
      })),
  );
  expect((await checkReleases(repo, { id }))?.items[0].importedCount).toBe(0);
  expect(repo.listRadar()).toHaveLength(5);
});
it("uses a journal watermark, scopes OpenAlex results and tags fresh arrivals", async () => {
  seedTestWorkspace(repo);
  const venue = repo
    .listVenues()
    .find((v) => v.kind === "journal" && v.connectorType === "openalex")!;
  const spy = vi
    .spyOn(openAlexConnector, "fetchCandidates")
    .mockResolvedValue([
      {
        ...paper("Accepted"),
        uniqueKey: "title:abc",
        authors: ["Alice"],
        publishedAt: "2026-12-20",
        venueSourceId: String(venue.connectorConfig.sourceId),
        rawSource: "openalex",
        externalUrl: "https://example.org/paper",
      },
    ]);
  const key = "journal-" + venue.id;
  expect((await checkReleases(repo, { id: key }))?.items[0].importedCount).toBe(
    1,
  );
  expect(repo.listFeed("latest")[0].recommendReason).toContain(
    "新期 · " + venue.abbr,
  );
  spy.mockResolvedValue([
    {
      ...paper("Accepted"),
      uniqueKey: "title:def",
      authors: [],
      publishedAt: "2026-12-21",
      venueSourceId: String(venue.connectorConfig.sourceId),
      rawSource: "openalex",
      externalUrl: "https://example.org/paper",
    },
  ]);
  await checkReleases(repo, { id: key }, now + 86400000);
  expect(spy.mock.calls[1][0].since).toBe("2026-12-21");
});
it("exports CRLF, folded UTF-8 lines, stable UIDs, UTC deadlines and all-day conferences", async () => {
  const item = listDeadlines(repo, { id }).items[0];
  const data = calendar(
    [{ ...item, title: "学术,会议;".repeat(20) }],
    Date.parse("2026-08-01"),
  );
  expect(data).toContain("DTSTART:20261217T115959Z");
  expect(data).toContain("DTSTART;VALUE=DATE:20270426");
  expect(data.match(/BEGIN:VEVENT/g)).toHaveLength(4);
  expect(data).toContain("UID:iclr-2027-notification-1@folio.local");
  expect(data.endsWith("END:VCALENDAR\r\n")).toBe(true);
  for (const line of data.split("\r\n"))
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  const response = ics(
    new Request("http://localhost/api/deadlines/ics?id=iclr-2027"),
  );
  expect(response.headers.get("content-type")).toContain("text/calendar");
  expect((await response.text()).match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(
    await ics(
      new Request("http://localhost/api/deadlines/ics?scope=tracked"),
    ).text(),
  ).not.toContain("BEGIN:VEVENT");
});
it("upgrades a populated database twice without dropping existing rows", () => {
  const folder = mkdtempSync(join(tmpdir(), "folio-release-"));
  try {
    const path = join(folder, "old.db");
    const initial = db.openRepository(path);
    seedTestWorkspace(initial);
    const venues = initial.listVenues();
    initial.close();
    const legacy = new Database(path);
    legacy.exec(
      "DROP TRIGGER entry_added; DROP TRIGGER entry_changed; DROP TRIGGER feed_item_changed; DROP VIEW feed_source; DROP TABLE conference_deadlines; DROP TABLE venue_release_watches; ALTER TABLE radar_items DROP COLUMN arrival_tag",
    );
    legacy.close();
    for (let i = 0; i < 2; i++) {
      const migrated = db.openRepository(path);
      expect(migrated.listVenues()).toEqual(venues);
      expect(
        migrated.db.all(
          sql`SELECT name FROM pragma_table_info('radar_items') WHERE name='arrival_tag'`,
        ),
      ).toHaveLength(1);
      expect(migrated.db.all(sql`SELECT * FROM venue_release_watches`)).toEqual(
        [],
      );
      migrated.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("persists explicit watches, respects disable and stops a batch at the daily cap", async () => {
  mirror([paper("Active")]);
  await checkReleases(repo, { id, enabled: true });
  expect(listDeadlines(repo, { id }).items[0].releaseWatch.enabled).toBe(true);
  await checkReleases(repo, { id, enabled: false });
  expect((await checkReleases(repo))?.items).toHaveLength(0);
  seedTestWorkspace(repo);
  for (let group = 0; group < 4; group++) {
    mirror(Array.from({ length: 5 }, (_, i) => paper("Oral", i + group * 10)));
    await checkReleases(repo, { id });
  }
  expect(repo.listFeed("latest")).toHaveLength(15);
});
it("never commits a partial stream or treats an invalid single check as a bulk check", async () => {
  seedTestWorkspace(repo);
  const fetcher = mirror([paper("Oral")]);
  const response = await check(
    new Request("http://localhost/api/releases/check", {
      method: "POST",
      body: JSON.stringify({ venue: "oops" }),
    }),
  );
  expect(response.status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (input, init) =>
    input.endsWith(".json") && !new Headers(init?.headers).has("range")
      ? new Response(JSON.stringify([paper("Oral")]).slice(0, -1))
      : original(input, init),
  );
  expect((await checkReleases(repo, { id }))?.items[0].status).toBe("error");
  expect(repo.listRadar()).toHaveLength(0);
});
