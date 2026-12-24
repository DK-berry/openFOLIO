import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POST as triage } from "@/app/api/radar/[id]/triage/route";
import { GET as getNotes } from "@/app/api/papers/[id]/notes/route";
import { GET as getRadar } from "@/app/api/radar/route";
import { GET as getPaperCount } from "@/app/api/papers/count/route";
import { GET as getPapers } from "@/app/api/papers/route";
import {
  GET as getPaper,
  PATCH as patchPaper,
} from "@/app/api/papers/[id]/route";
import { openRepository, repository } from "@/server/db";
import { paperInput, radarInput } from "@/shared";

const dir = mkdtempSync(join(tmpdir(), "folio-importance-unit-"));
beforeAll(() => {
  vi.stubEnv("FOLIO_DB_PATH", join(dir, "api.sqlite"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
});
afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const url = "http://localhost";
const publication = { authors: [], externalUrl: "https://example.org/paper" };
const jsonRequest = (method: string, data: unknown) =>
  new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

it("upgrades three old bookmarks and preserves their data across repeated opens", () => {
  const path = join(dir, "legacy.sqlite");
  let legacy = openRepository(path);
  const oldPapers = [1, 2, 3].map((n) => {
    const title = `Legacy bookmark ${n}`;
    const radar = legacy.addRadar(
      radarInput.parse({
        ...publication,
        title,
        uniqueKey: `title:legacy-${n}`,
      }),
    );
    legacy.triage(radar.id, "saved");
    return legacy.listPapers().find((paper) => paper.radarItemId === radar.id)!;
  });
  legacy.db.$client.exec("ALTER TABLE papers DROP COLUMN importance");
  legacy.close();

  for (let n = 0; n < 2; n++) {
    legacy = openRepository(path);
    try {
      expect(legacy.listPapers()).toHaveLength(3);
      for (const paper of oldPapers)
        expect(legacy.getPaper(paper.id)).toEqual(paper);
      expect(
        legacy.db.$client.pragma("integrity_check", { simple: true }),
      ).toBe("ok");
      expect(legacy.db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      legacy.close();
    }
  }
});

it("validates, stores, edits, filters and sorts bookmark importance through the APIs", async () => {
  const newRadar = (name: string) =>
    repository().addRadar(
      radarInput.parse({
        ...publication,
        title: `Importance test ${name}`,
        uniqueKey: `title:importance-${name}`,
        aiScore: 95,
      }),
    );
  const invalid = newRadar("invalid");
  for (const importance of [0, 4, 1.5, "3"]) {
    const response = await triage(
      jsonRequest("POST", { action: "save", importance }),
      context(invalid.id),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
  }
  expect(repository().getRadar(invalid.id)?.triageStatus).toBe("new");

  const saves = [];
  for (const importance of [1, 2, 3, undefined] as const) {
    const item = newRadar(String(importance));
    const result = await triage(
      jsonRequest("POST", { action: "save", importance }),
      context(item.id),
    );
    expect(result.status).toBe(200);
    const { paper, undoPaperId } = await result.json();
    expect(paper).toMatchObject({
      importance: importance ?? 2,
      radarItemId: item.id,
    });
    expect(undoPaperId).toBe(paper.id);
    saves.push(paper);
  }

  const sorted = await getPapers(
    new Request(`${url}/api/papers?sort=importance`),
  );
  expect(
    (await sorted.json()).map(
      (paper: { importance: number }) => paper.importance,
    ),
  ).toEqual([3, 2, 2, 1]);
  const filtered = await getPapers(
    new Request(`${url}/api/papers?importance=3`),
  );
  expect(await filtered.json()).toEqual([saves[2]]);

  const paperContext = context(saves[2].id);
  for (const importance of [0, 4, 2.5, null]) {
    const response = await patchPaper(
      jsonRequest("PATCH", { importance }),
      paperContext,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
  }
  const updated = await patchPaper(
    jsonRequest("PATCH", { importance: 1 }),
    paperContext,
  );
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({
    id: saves[2].id,
    importance: 1,
  });
  expect(
    await (await getPaper(new Request(url), paperContext)).json(),
  ).toMatchObject({ importance: 1 });
  const savedFeed = await getRadar(
    new Request(`${url}/api/radar?stream=latest&status=saved&limit=40`),
  );
  expect(await savedFeed.json()).toContainEqual(
    expect.objectContaining({
      id: saves[2].radarItemId,
      savedPaper: { id: saves[2].id, importance: 1 },
    }),
  );

  const imported = repository().addPaper(
    paperInput.parse({
      ...publication,
      title: "Imported",
      uniqueKey: "title:imported",
    }),
  );
  expect(imported.importance).toBe(2);
  const undo = await triage(
    jsonRequest("POST", {
      action: "restore",
      undoPaperId: saves[0].id,
    }),
    context(saves[0].radarItemId),
  );
  expect(undo.status).toBe(200);
  expect(repository().getPaper(saves[0].id)).toBeUndefined();
  expect(await (await getPaperCount()).json()).toEqual({ total: 4 });
  const notes = await getNotes(new Request(url), paperContext);
  expect(notes.status).toBe(200);
  expect(await notes.json()).toEqual({ note: null });
});
