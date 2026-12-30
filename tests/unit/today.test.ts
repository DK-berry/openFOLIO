import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/radar/today/route";
import * as db from "@/server/db";
import { dailySerendipity, radarEntries, radarItems } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";

const url = "http://localhost/api/radar/today";
let repo: db.Repository;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-08-01T16:05:00Z"));
  repo = db.openRepository(":memory:", { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  repo.close();
});

async function preview() {
  const response = await GET(
    new Request(url, { headers: { "X-Library-Session": librarySession } }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

it("requires this library and never generates a missing daily pick", async () => {
  expect((await GET(new Request(url))).status).toBe(403);
  expect(db.repository).not.toHaveBeenCalled();
  const fetch = vi.spyOn(globalThis, "fetch");
  expect(await preview()).toEqual({
    day: "2026-08-02",
    next: null,
    dailyTitle: null,
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(repo.db.select().from(dailySerendipity).all()).toHaveLength(0);
});

it("uses the review queue's first arrival and the same Shanghai day as Pulse", async () => {
  const add = (id: string, fetchedAt: string, score: number) => {
    repo.db
      .insert(radarItems)
      .values({
        id,
        title: id,
        uniqueKey: "title:" + id,
        externalUrl: "https://example.org",
        publishedAt: "2025-02-14",
        fetchedAt,
        aiScore: score,
      })
      .run();
    repo.db
      .insert(radarEntries)
      .values({
        id,
        radarItemId: id,
        stream: "latest",
        day: db.shanghaiDay(Date.parse(fetchedAt)),
        score,
        recommendReason: "",
      })
      .run();
  };
  add("older", "2026-08-01T15:59:00Z", 99);
  expect((await preview()).next).toEqual({
    title: "older",
    arrivedToday: false,
  });
  add("newer", "2026-08-01T16:00:00Z", 79);
  repo.db
    .insert(dailySerendipity)
    .values({
      day: "2026-08-02",
      title: "Cached pick",
      discipline: "Ecology",
      externalUrl: "https://example.org",
      whyReadZh: "",
      crossDomainInsightZh: "",
      sharpTakeZh: "",
    })
    .run();
  expect(await preview()).toEqual({
    day: "2026-08-02",
    next: { title: "newer", arrivedToday: true },
    dailyTitle: "Cached pick",
  });
  vi.setSystemTime(new Date("2026-08-02T16:00:00Z"));
  expect(await preview()).toEqual({
    day: "2026-08-03",
    next: { title: "newer", arrivedToday: false },
    dailyTitle: null,
  });
});
