import { expect, it } from "vitest";
import { openRepository } from "@/server/db";
import { seedPresetData } from "@/server/db/seed";
import { scholars } from "@/server/db/schema";

it("opens a clean workspace and inserts only disabled examples on request", () => {
  const repo = openRepository(":memory:");
  try {
    expect(repo.listPapers()).toEqual([]);
    expect(repo.listRadar()).toEqual([]);
    expect(repo.listVenues()).toEqual([]);
    expect(repo.listDirections()).toEqual([]);
    expect(repo.db.select().from(scholars).all()).toEqual([]);
    expect(repo.profile()?.markdown).toBe("");

    expect(seedPresetData(repo)).toEqual({
      ok: true,
      venuesInserted: 1,
      venuesSkipped: 0,
      directionsInserted: 1,
      directionsSkipped: 0,
      profileSeeded: false,
    });
    const [source] = repo.listVenues();
    const [direction] = repo.listDirections();
    expect(source).toMatchObject({ abbr: "arXiv", enabled: false });
    expect(direction).toMatchObject({ slug: "reproducible-research", enabled: false });
    expect(repo.listPapers()).toEqual([]);
    expect(repo.db.select().from(scholars).all()).toEqual([]);

    repo.updateVenue(source.id, { enabled: true });
    repo.updateDirection(direction.id, { keywords: ["replication"] });
    expect(seedPresetData(repo)).toMatchObject({
      venuesInserted: 0,
      venuesSkipped: 1,
      directionsInserted: 0,
      directionsSkipped: 1,
    });
    expect(repo.getVenue(source.id)?.enabled).toBe(true);
    expect(repo.getDirection(direction.id)?.keywords).toEqual(["replication"]);
  } finally {
    repo.close();
  }
});

it("offers the complete venue catalog on request without enabling or overriding sources", () => {
  const repo = openRepository(":memory:");
  try {
    expect(seedPresetData(repo, true).venuesInserted).toBe(83);
    expect(repo.listVenues().every(v => !v.enabled)).toBe(true);
    const target = repo.listVenues().find(v => v.abbr === "ICLR")!;
    repo.updateVenue(target.id, { enabled: true });
    expect(seedPresetData(repo, true).venuesSkipped).toBe(83);
    expect(repo.getVenue(target.id)?.enabled).toBe(true);
  } finally {
    repo.close();
  }
});
