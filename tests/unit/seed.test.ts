import { expect, it } from "vitest";
import { openRepository } from "@/server/db";
import { seedPresetData } from "@/server/db/seed";
import { scholars } from "@/server/db/schema";

it("opens a clean workspace and inserts balanced discovery examples on request", () => {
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
      venuesInserted: 12,
      venuesSkipped: 0,
      directionsInserted: 1,
      directionsSkipped: 0,
      profileSeeded: false,
    });
    const [source] = repo.listVenues();
    const [direction] = repo.listDirections();
    expect(source).toMatchObject({ enabled: true });
    expect(direction).toMatchObject({ slug: "reproducible-research", enabled: false });
    expect(repo.listPapers()).toEqual([]);
    expect(repo.db.select().from(scholars).all()).toEqual([]);

    repo.updateVenue(source.id, { enabled: true });
    repo.updateDirection(direction.id, { keywords: ["replication"] });
    expect(seedPresetData(repo)).toMatchObject({
      venuesInserted: 0,
      venuesSkipped: 12,
      directionsInserted: 0,
      directionsSkipped: 1,
    });
    expect(repo.getVenue(source.id)?.enabled).toBe(true);
    expect(repo.getDirection(direction.id)?.keywords).toEqual(["replication"]);
  } finally {
    repo.close();
  }
});

it("offers the complete venue catalog on request without overriding sources", () => {
  const repo = openRepository(":memory:");
  try {
    expect(seedPresetData(repo, true).venuesInserted).toBe(84);
    expect(repo.listVenues().filter(v => v.enabled)).toHaveLength(12);
    const target = repo.listVenues().find(v => v.abbr === "ICLR")!;
    repo.updateVenue(target.id, { enabled: true });
    expect(seedPresetData(repo, true).venuesSkipped).toBe(84);
    expect(repo.getVenue(target.id)?.enabled).toBe(true);
  } finally {
    repo.close();
  }
});
