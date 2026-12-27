import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openRepository } from "@/server/db";
import {
  radarInput,
  venueInput,
  profile,
  directionInput,
  paperInput,
} from "@/shared";

const item = {
  uniqueKey: "doi:10.1234/example",
  title: "Spatial reasoning",
  authors: ["Jane Doe"],
  externalUrl: "https://example.org/paper",
  abstract: "Cognition in the field study",
};

it("keeps radar separate until an explicit, atomic save", ({
  onTestFinished,
}) => {
  const repo = openRepository(":memory:");
  onTestFinished(() => {
    repo.close();
  });
  const candidate = repo.addRadar(radarInput.parse(item));
  expect(repo.listPapers()).toEqual([]);
  const saved = repo.triage(candidate.id, "saved");
  expect(saved?.triageStatus).toBe("saved");
  expect(repo.listPapers()).toMatchObject([
    { radarItemId: candidate.id, title: item.title },
  ]);
});

it("searches both indexes with literal terms and preserves saved reading progress", ({
  onTestFinished,
}) => {
  const repo = openRepository(":memory:");
  onTestFinished(() => {
    repo.close();
  });
  const candidate = repo.addRadar(radarInput.parse(item));
  expect(repo.listRadar("spatial field")).toHaveLength(1);
  expect(repo.listRadar('" OR *')).toHaveLength(0);
  expect(repo.listPapers("Jane")).toHaveLength(0);
  repo.triage(candidate.id, "saved");
  const [paper] = repo.listPapers("Jane");
  repo.updatePaper(paper.id, { readProgress: 42 });
  repo.triage(candidate.id, "saved");
  expect(repo.listPapers("cognition")).toMatchObject([
    { id: paper.id, readProgress: 42 },
  ]);
  expect(repo.listPapers("unrelated")).toHaveLength(0);
});

it("migrates a new file once, preserving structured data and search on reopen", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "folio-test-"));
  const file = join(dir, "nested/app.db");
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const first = openRepository(file);
  try {
    const initial = profile.parse(first.profile());
    first.setProfile({
      markdown: "Profile",
      details: { ...initial.details, researchLines: ["气候"] },
    });
    first.addPaper(
      paperInput.parse({ ...item, metadata: { source: "manual" } }),
    );
    const direction = first.addDirection(
      directionInput.parse({
        slug: "测试",
        name: "测试",
        keywords: ["AI", "climate"],
      }),
    );
    first.updateDirection(direction.id, { enabled: false });
  } finally {
    first.close();
  }
  const second = openRepository(file);
  try {
    expect(second.profile()).toMatchObject({
      markdown: "Profile",
      details: { researchLines: ["气候"] },
    });
    expect(second.listPapers("spatial")).toMatchObject([
      { metadata: { source: "manual" } },
    ]);
    expect(second.listDirections()).toMatchObject([
      { keywords: ["AI", "climate"], enabled: false },
    ]);
  } finally {
    second.close();
  }
});

it("preserves radar history after source deletion and rejects dangling foreign keys", ({
  onTestFinished,
}) => {
  const repo = openRepository(":memory:");
  onTestFinished(() => {
    repo.close();
  });
  const venue = repo.addVenue(
    venueInput.parse({
      abbr: "CLIM",
      fullName: "Climate",
      connectorType: "dblp",
      kind: "conference",
    }),
  );
  const candidate = repo.addRadar(
    radarInput.parse({ ...item, venueId: venue.id }),
  );
  repo.removeVenue(venue.id);
  expect(repo.listRadar()).toMatchObject([{ id: candidate.id, venueId: null }]);
  expect(() =>
    repo.addRadar(
      radarInput.parse({ ...item, uniqueKey: "arxiv:1234", venueId: venue.id }),
    ),
  ).toThrow();
});

it("matches a manual import by key without overwriting its metadata", ({
  onTestFinished,
}) => {
  const repo = openRepository(":memory:");
  onTestFinished(() => {
    repo.close();
  });
  const paper = repo.addPaper(
    paperInput.parse({ ...item, metadata: { notes: "keep" } }),
  );
  const candidate = repo.addRadar(radarInput.parse(item));
  repo.triage(candidate.id, "saved");
  expect(repo.listPapers()).toMatchObject([
    { id: paper.id, metadata: { notes: "keep" }, radarItemId: candidate.id },
  ]);
});
