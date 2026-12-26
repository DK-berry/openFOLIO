import { createHash } from "node:crypto";
import { expect } from "@playwright/test";
import { insertPapers } from "./papers";
import { maxYear } from "../../src/shared/backfill-range";
import { qaStreamEventSchema } from "../../src/shared/qa-stream";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { test } from "./engine";

const year = maxYear();

test("one client keeps filters, cited PDF evidence and patrol settings local to each engine", async ({
  page,
  context,
  openLibrary,
}) => {
  const a = await openLibrary();
  const b = await openLibrary();
  expect(a.version).toBe(b.version);
  console.log("Engine version", a.version);
  const lastPatrolAt = new Date().toISOString();
  a.seed((db) => {
    insertPapers(db, ["Granite survey", "Granite notes", "Quartz survey"]);
    db.prepare(
      "INSERT INTO v3_cache(key, value_json, expires_at) VALUES('patrol:state', ?, ?)",
    ).run(
      JSON.stringify({ lastPatrolAt, lastInserted: 7 }),
      new Date(Date.now() + 86_400_000).toISOString(),
    );
  });
  b.seed((db) => insertPapers(db, ["Basalt survey"]));
  const patrol = "/api/patrol/status";
  const paper = "/api/papers/paper-0";
  const qa = paper + "/qa";
  const read = async (path: string) => {
    const res = await context.request.get(path);
    expect(res.status()).toBe(200);
    return res.json();
  };
  const originalB = await read(b.origin + patrol);
  const times = ["03:17"];
  const changed = await context.request.put(a.origin + patrol, { data: { times } });
  expect(changed.status()).toBe(200);
  expect(await changed.json()).toMatchObject({ times, lastPatrolAt });
  expect(originalB.times).not.toEqual(times);

  const queries: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === a.origin && url.pathname === "/api/papers")
      queries.push(url.searchParams.get("q") ?? decodeURIComponent(request.headers()["x-folio-query"] ?? ""));
  });
  const rows = page.locator("[data-library-row]");
  const search = page.getByLabel("搜索论文", { exact: true });
  const filter = page.getByLabel("按年份筛选").filter({ visible: true });
  await page.goto(a.origin + "/library");
  await expect(rows).toHaveCount(3);
  await search.fill("Granite");
  await expect(rows).toHaveCount(2);
  await filter.selectOption(String(year));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Granite notes");
  await filter.selectOption("2000");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Granite survey");
  expect(queries).toEqual(["", "Granite"]);

  const evidence = "Copper tracers reveal a stable boundary.";
  const question = "Which boundary do copper tracers reveal?";
  const buffer = buildFixturePdf(["Granite survey. Field notes and methods.", evidence]);
  await page.goto(a.origin + "/reader/paper-0");
  await page.getByLabel("上传论文 PDF").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer,
  });
  await expect(page.locator('[data-pdf-page="1"] canvas').first()).toBeVisible();
  await page.getByRole("tab", { name: "AI 精读助手" }).click();
  await page.getByRole("tab", { name: "问论文" }).click();
  await page.getByLabel("向论文提问").fill(question);
  const pending = page.waitForResponse(
    (r) => r.url() === a.origin + qa && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "发送追问" }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain(
    a.version.startsWith("0.8.") ? "application/json" : "text/event-stream",
  );
  const citation = page.getByRole("button", { name: /p\.2.*Copper tracers/ });
  await expect(citation).toBeVisible();
  await citation.click();
  await expect(page.getByLabel("当前页码")).toHaveValue("2");
  await expect(
    page.locator('[data-pdf-page="2"] [data-rect-pulse="exact"]').first(),
  ).toBeVisible();
  const history = await read(a.origin + qa);
  // Published engines predate context. A local candidate must provide both
  // the original page text and the hash of the bytes uploaded above.
  const legacy = process.env.OPENFOLIO_TEST_ENGINE &&
    history.turns[0]?.result?.source === undefined;
  const expectedCitation = {
    page: 2,
    quote: evidence,
    ...(!legacy && { context: { before: "", after: "" } }),
  };
  expect(history.turns).toMatchObject([
    {
      question,
      result: {
        mode: "offline",
        citations: expect.arrayContaining([expectedCitation]),
      },
    },
  ]);
  const [turn] = history.turns;
  if (!legacy) {
    expect(turn.result.source).toEqual({
      paperId: "paper-0",
      pdfSha256: createHash("sha256").update(buffer).digest("hex"),
      pages: [2, 1],
    });
  }
  if (a.version.startsWith("0.8.")) {
    expect(await response.json()).toEqual(turn.result);
  } else {
    const frames = (await response.text())
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => qaStreamEventSchema.parse(JSON.parse(line.slice(5))));
    expect(frames[0]).toMatchObject({ type: "meta", mode: "offline" });
    expect(frames).toContainEqual({
      type: "citation",
      citation: expectedCitation,
    });
    expect(frames.at(-1)).toEqual({ type: "done", turnId: turn.id, result: turn.result });
  }

  // Keep the same tab and storage partition. The cookie name includes the port.
  await page.goto("about:blank");
  await page.goto(b.origin + "/library");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Basalt survey");
  await expect(search).toHaveValue("");
  await expect(filter).toHaveValue("all");
  expect(await read(b.origin + qa)).toEqual({ turns: [] });
  expect((await context.request.get(b.origin + paper + "/pdf")).status()).toBe(404);
  expect(await read(b.origin + patrol)).toMatchObject({
    times: originalB.times,
    activeJob: null,
    lastPatrolAt: null,
    lastSummary: null,
  });
  await page.goto(b.origin + "/reader/paper-0");
  await page.getByRole("tab", { name: "AI 精读助手" }).click();
  await page.getByRole("tab", { name: "问论文" }).click();
  await expect(page.getByLabel("向论文提问")).toBeVisible();
  await expect(citation).toHaveCount(0);

  queries.length = 0;
  await page.goto("about:blank");
  await page.goto(a.origin + "/library");
  await expect(search).toHaveValue("Granite");
  await expect(filter).toHaveValue("2000");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Granite survey");
  expect(queries.filter(Boolean)).toEqual(["Granite"]);
  expect(queries.filter((q) => !q).length).toBeLessThanOrEqual(1);
  console.log("Library requests on return", {
    total: queries.length,
    filtered: queries.filter(Boolean).length,
  });
  expect(await read(a.origin + qa)).toEqual(history);
  expect(await read(a.origin + patrol)).toMatchObject({ times, lastPatrolAt });
  await page.goto(a.origin + "/reader/paper-0");
  await page.getByRole("tab", { name: "AI 精读助手" }).click();
  await page.getByRole("tab", { name: "问论文" }).click();
  await expect(citation).toBeVisible();
});

test("15,000 synthetic papers distinguish full list cost from selective warm reads", async ({
  context,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) =>
    insertPapers(
      db,
      Array.from({ length: 15_000 }, (_, i) => (i < 2 ? "Marker " + i : "Record " + i)),
    ),
  );
  const url = library.origin + "/api/papers?q=";
  const full = await context.request.get(url);
  expect(full.status()).toBe(200);
  const bytes = (await full.body()).length;
  expect(await full.json()).toHaveLength(15_000);
  await full.dispose();
  const samples: number[] = [];
  for (let i = 0; i <= 30; i++) {
    const start = performance.now();
    const response = await context.request.get(url + "Marker");
    const data = await response.json();
    if (i) samples.push(performance.now() - start);
    expect(data).toMatchObject([{ id: "paper-0" }, { id: "paper-1" }]);
    await response.dispose();
  }
  samples.sort((a, b) => a - b);
  console.log({
    fullListBytes: bytes,
    selectiveHttpP95ms: samples[Math.ceil(samples.length * 0.95) - 1],
  });
});
