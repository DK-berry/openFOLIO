import { afterAll, expect, it } from "vitest";
import { libraryPaperToFeedItem } from "@/components/triage/feed-perspective-model";
import { openRepository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { revise } from "@/server/papers/review";

const repo = openRepository(":memory:");
afterAll(() => repo.close());
const saved = repo.db.insert(papers).values({
  title: "Lake survey", externalUrl: "https://example.org/survey",
  uniqueKey: "title:lake-survey",
  publishedAt: "2017-01-01",
  metadata: { source: "paper_search", venueName: "Journal of Lake Surveys" },
}).returning().get();

it("uses the known year without changing the stored date or hiding a reviewed date", () => {
  const item = libraryPaperToFeedItem(saved);
  expect(item.publicationDate).toBe("2017");
  expect(item.publishedAt).toBe("2017-01-01");
  const reviewed = revise(saved, { action: "edit", field: "publishedAt", value: "2018-01-01" });
  const corrected = libraryPaperToFeedItem({ ...saved, ...reviewed });
  expect(corrected.publicationDate ?? corrected.publishedAt).toBe("2018-01-01");
  const exact = libraryPaperToFeedItem({ ...saved, metadata: {} });
  expect(exact.publicationDate ?? exact.publishedAt).toBe("2017-01-01");
  const daily = libraryPaperToFeedItem({ ...saved, metadata: { source: "serendipity", year: 2017 } });
  expect(daily.publicationDate).toBe("2017");
  const missing = libraryPaperToFeedItem({ ...saved, publishedAt: null });
  expect(missing.publicationDate ?? missing.publishedAt).toBeNull();
});

it("uses the library's nonempty venue labels without inventing missing ones", () => {
  expect(libraryPaperToFeedItem(saved).venueAbbr).toBe("Journal of Lake Surveys");
  for (const key of ["venueName", "venueFullName", "rawVenue", "venue", "journal", "publicationVenue"]) {
    const metadata = { venueAbbr: " ", [key]: " 地理学报 " };
    expect(libraryPaperToFeedItem({ ...saved, metadata }).venueAbbr).toBe("地理学报");
  }
  expect(libraryPaperToFeedItem({ ...saved, metadata: { venueAbbr: "NeurIPS", venueName: "Other" } }).venueAbbr).toBe("NeurIPS");
  expect(libraryPaperToFeedItem({ ...saved, metadata: { venueName: 42 } }).venueAbbr).toBeNull();
});
