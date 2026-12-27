import { beforeEach, afterEach, vi, expect, it } from "vitest";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as db from "@/server/db";
import {
  papers,
  radarItems,
  radarEntries,
  conferenceDeadlines,
} from "@/server/db/schema";
import { directionInput, venueInput } from "@/shared";
import { maxYear, minYear, parseReadScope, writeScope } from "@/shared/backfill-range";
import { chatEventV7 } from "@/shared/steward-v7";
import { importRequest } from "@/server/import-legacy/api";
import { bootstrapWorkspace } from "@/server/seed/bootstrap";
import { GET as status } from "@/app/api/backfill/status/route";
import { POST as backfill } from "@/app/api/backfill/start/route";
import { POST as forVenue } from "@/app/api/venues/[id]/backfill/route";
import { GET as timeline } from "@/app/api/backfill/timeline/route";
import { GET as insights } from "@/app/api/insights/route";
import { GET as radar } from "@/app/api/radar/route";
import * as position from "@/app/api/papers/[id]/position/route";
import * as memory from "@/server/ai/memory-api";
import { rememberFeedback } from "@/server/ai/memory";
import { researchContext } from "@/server/ai/research-context";
import * as artifacts from "@/server/synthesis/artifacts";
import * as tasks from "@/server/research/tasks";
import * as rules from "@/server/research/automations";
import { mainNote } from "@/server/db/note-write";
import {
  POST as chat,
  GET as readChat,
  DELETE as clearChat,
} from "@/app/api/steward/chat/route";
import * as runs from "@/server/ai/orchestrator";
import { resolveAiConfig } from "@/server/ai/provider";
import { GET, PUT, migrateDesktopSelection } from "@/server/ai/routing";
import { modelChannelId } from "@/shared/model-routing";

let repo: db.Repository, root: string;
const req = (data?: unknown, extra = "", accept = "application/x-ndjson") =>
  new Request("http://localhost/api/test" + extra, {
    method: data ? "POST" : "GET",
    headers: { "content-type": "application/json", accept },
    body: JSON.stringify(data),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const parse = async (p: Promise<Response>, code = 200) => {
  const response = await p;
  expect(response.status).toBe(code);
  return response.json();
};
const paper = (id = "doc") =>
  repo.db
    .insert(papers)
    .values({
      id,
      title: id,
      uniqueKey: "title:" + id,
      externalUrl: "https://example.org/" + id,
      abstract: "An experimental study of material stability.",
    })
    .returning()
    .get();
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "contracts-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw Error("offline");
    }),
  );
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
it("bootstraps two sources per field exactly once and leaves existing workspaces alone", () => {
  expect(bootstrapWorkspace(repo)).toBe(true);
  expect(bootstrapWorkspace(repo)).toBe(false);
  expect(repo.listVenues().filter((v) => v.enabled)).toHaveLength(12);
  expect(
    repo.client
      .prepare(
        "SELECT count(*) FROM venues GROUP BY json_extract(connector_config_json,'$.field')",
      )
      .pluck()
      .all(),
  ).toEqual([2, 2, 2, 2, 2, 2]);
  expect(
    repo.client.prepare("SELECT discovery_mode FROM workspace_state").pluck().get(),
  ).toBe("balanced");
  const other = db.openRepository(":memory:");
  try {
    other.addDirection(directionInput.parse({ slug: "user", name: "Existing" }));
    expect(bootstrapWorkspace(other)).toBe(false);
    expect(other.listVenues()).toHaveLength(0);
  } finally {
    other.close();
  }
});
it("normalizes exact years, aliases and discrete requests at the Shanghai rollover", () => {
  expect(maxYear(new Date("2030-12-31T15:59:59.999Z"))).toBe(2030);
  expect(maxYear(new Date("2030-12-31T16:00:00Z"))).toBe(2031);
  expect(writeScope.parse({ year: minYear })).toEqual({ yearFrom: 2000, yearTo: 2000 });
  expect(writeScope.parse({ years: [2002, 2000, 2002] })).toEqual({
    years: [2000, 2002],
  });
  expect(writeScope.parse({ fromYear: 2000, toYear: 2002 })).toEqual({
    yearFrom: 2000,
    yearTo: 2002,
  });
  expect(parseReadScope(new URLSearchParams("year=2000&year=2001"))).toBeNull();
});
it.each([
  { year: 1999 },
  { year: 2027 },
  { year: 2000.5 },
  { fromYear: 2000 },
  { yearTo: 2004 },
  { fromYear: 2002, toYear: 2001 },
  { year: 2002, yearFrom: 2000, yearTo: 2001 },
  { years: [1999] },
  { years: [] },
])("rejects invalid scope %# on both write endpoints", async (data) => {
  vi.setSystemTime("2026-12-31T23:59:59.999+08:00");
  bootstrapWorkspace(repo);
  expect((await backfill(req(data))).status).toBe(400);
  expect((await forVenue(req(data), ctx(repo.listVenues()[0].id))).status).toBe(400);
});
it("keeps read filters consistent and returns a dense histogram for an empty library", async () => {
  vi.setSystemTime("2027-01-01T00:00:00+08:00");
  for (const get of [timeline, insights, radar, status]) {
    expect((await get(req(undefined, "?fromYear=2000"))).status).toBe(400);
    expect((await get(req(undefined, "?year=1999"))).status).toBe(400);
  }
  const result = await parse(status(req()));
  expect(result).toMatchObject({
    minYear: 2000,
    maxYear: maxYear(),
    yearHistogram: { "2000": 0 },
  });
  expect(result.yearCoverage).toHaveLength(maxYear() - 1999);
});
it("tracks independent PDF positions by version", async () => {
  const c = ctx(paper().id);
  for (const page of [1, 2])
    await parse(position.PUT(req({ page, offset: 0.25, pdfVersion: String(page) }), c));
  expect(await parse(position.GET(req(undefined, "?pdfVersion=1"), c))).toMatchObject({
    position: { page: 1, offset: 0.25 },
  });
  expect(
    (await position.PUT(req({ page: 0, offset: 1, pdfVersion: "1" }), c)).status,
  ).toBe(400);
});
it("previews only enabled memories, enforces undo TTL and exports Markdown", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  const item = await parse(
    memory.createMemory(req({ category: "method", content: "复现实验" })),
    201,
  );
  expect(researchContext(repo).research_profile?.markdown).toContain(item.content);
  await parse(memory.patchMemory(req({ enabled: false }), ctx(item.id)));
  expect((await parse(memory.listMemory())).promptPreview).toBe("");
  expect(await (await memory.exportMemory()).text()).toContain(item.content);
  await parse(memory.forgetMemory(req(), ctx(item.id)));
  await parse(memory.restoreMemory(req({ id: item.id })));
  await parse(memory.forgetMemory(req(), ctx(item.id)));
  now.mockReturnValue(Date.now() + 6500);
  await parse(memory.restoreMemory(req({ id: item.id })), 409);
});
it("learns only after opt-in, delay, undo reconciliation and explicit acceptance", async () => {
  const d = repo.addDirection(
    directionInput.parse({ slug: "metrics", name: "质量测量", enabled: true }),
  );
  const send = (id: string, undo = false) =>
    rememberFeedback(repo, id, [d.id], undo ? null : "direction", "triage_feedback");
  send("a");
  expect(
    repo.client.prepare("SELECT count(*) FROM memory_feedback").pluck().get(),
  ).toBe(0);
  await parse(memory.settings(req({ autoLearn: true })));
  send("a");
  send("b");
  send("c");
  send("c", true);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7000);
  expect((await parse(memory.listMemory())).suggestions).toEqual([]);
  send("c");
  expect((await parse(memory.listMemory())).suggestions).toEqual([]);
  now.mockReturnValue(Date.now() + 7000);
  const { suggestions, items } = await parse(memory.listMemory());
  expect(suggestions).toHaveLength(1);
  expect(items).toHaveLength(0);
  await parse(memory.decide(req({ decision: "accept" }), ctx(suggestions[0].id)));
  expect((await parse(memory.listMemory())).items[0].source).toBe("triage_feedback");
});
it("saves artifacts to notes exactly once, rejects revision conflicts, and quotes formulas", async () => {
  const id = paper().id;
  const a = artifacts.createArtifact(repo, {
    kind: "comparison_matrix",
    title: "Compare",
    summary: "test",
    markdown: "| Title | Result |\n|---|---|\n| =1+1 | ok |",
    paperIds: [id],
  });
  const c = ctx(a.id);
  const csv = await (await artifacts.download(req(undefined, "?format=csv"), c)).text();
  expect(csv).toContain("'=1+1");
  expect(await (await artifacts.download(req(), c)).text()).toContain(a.markdown);
  await parse(artifacts.saveNote(req({ paperId: id, expectedRevision: 2 }), c), 409);
  const result = await parse(artifacts.saveNote(req({ paperId: id }), c));
  expect(await parse(artifacts.saveNote(req({ paperId: id }), c))).toEqual(result);
  expect(mainNote(repo.db, id)?.revision).toBe(1);
  expect((await parse(artifacts.patch(req({ pinned: true }), c))).pinned).toBe(true);
  await parse(artifacts.remove(req(), c));
  expect((await parse(artifacts.list(req()))).items).toEqual([]);
});
it("maps every supported channel without allowing command arguments and preserves v1", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubGlobal("openfolio", { keys: {} });
  const path = join(root, "desktop.json");
  writeFileSync(path, JSON.stringify({ mode: "codex", model: "a", effort: "low" }));
  migrateDesktopSelection();
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    version: 2,
    unified: true,
  });
  for (const channel of modelChannelId.options) {
    const routing = {
      version: 2,
      fast: { channel, model: "", effort: "low" },
      deep: { channel: "claude", model: "b", effort: "high" },
      unified: false,
    };
    expect(await parse(PUT(req(routing)))).toMatchObject(routing);
    expect(await parse(GET())).toMatchObject(routing);
    for (const role of [
      "scorer",
      "recommend",
      "translate",
      "news",
      "triage",
    ] as const) {
      const result = resolveAiConfig({ role });
      expect(result.selection?.mode ?? result.provider + "_api").toBe(channel);
    }
    expect(resolveAiConfig({ role: "reader" }).selection).toMatchObject({
      mode: "claude",
      model: "b",
      effort: "high",
    });
    expect(resolveAiConfig({ role: "chat", channel: "codex", model: "c" }).model).toBe(
      "c",
    );
  }
  await parse(
    PUT(
      req({
        version: 2,
        fast: { channel: "codex", model: "--bad" },
        deep: { channel: "agy" },
      }),
    ),
    400,
  );
});
it("persists web role selection without exposing credentials", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const route = {
    version: 2,
    unified: false,
    fast: { channel: "gemini_api", model: "" },
    deep: { channel: "deepseek_api", model: "" },
  };
  await parse(PUT(req(route)));
  expect(await parse(GET())).toMatchObject(route);
  expect(resolveAiConfig({ role: "news" }).provider).toBe("gemini");
  expect(resolveAiConfig({ role: "weekly_digest" }).provider).toBe("deepseek");
});
it("keeps read status opt-in and exposes only tracked deadline nodes within fourteen days", async () => {
  const id = paper().id;
  const v = repo.addVenue(
    venueInput.parse({
      abbr: "ICLR",
      fullName: "ICLR",
      kind: "conference",
      enabled: true,
      connectorType: "openreview",
      connectorConfig: { groupId: "ICLR.cc" },
    }),
  );
  expect(v.enabled).toBe(true);
  const year = maxYear();
  repo.db
    .insert(conferenceDeadlines)
    .values({
      id: "iclr-" + year,
      edition: {
        year,
        milestones: [1, 15].map((day) => ({
          type: "submission" as const,
          label: "Deadline",
          dateIso: new Date(Date.now() + day * 86400000).toISOString(),
          rawDate: "",
          timezone: "UTC",
          comment: null,
        })),
      },
    })
    .run();
  const added = await parse(
    tasks.add(req({ kind: "reading", paperId: id, title: "Read" })),
    201,
  );
  const { upcomingDeadlines } = await parse(tasks.list());
  expect(upcomingDeadlines).toHaveLength(1);
  await parse(tasks.reminder(req({ action: "dismiss" }), ctx(upcomingDeadlines[0].id)));
  expect((await parse(tasks.list())).upcomingDeadlines).toHaveLength(0);
  await parse(tasks.update(req({ completed: true }), ctx(added.id)));
  expect(repo.getPaper(id)?.readStatus).toBe("unread");
  await parse(
    tasks.update(req({ status: "done", syncReadStatus: true }), ctx(added.id)),
  );
  expect(repo.getPaper(id)?.readStatus).toBe("read");
  await parse(tasks.remove(req(), ctx(added.id)));
});
it("deduplicates digest slots and observation receipts across repeated wakes", async () => {
  const d = repo.addDirection(
    directionInput.parse({ slug: "metrics", name: "质量测量" }),
  );
  const i = repo.db
    .insert(radarItems)
    .values({
      title: "sample",
      uniqueKey: "title:x",
      externalUrl: "https://example.org",
    })
    .returning()
    .get();
  repo.db
    .insert(radarEntries)
    .values({
      stream: "latest",
      day: db.shanghaiDay(),
      radarItemId: i.id,
      directionIds: [d.id],
      score: 90,
      recommendReason: "test",
    })
    .run();
  expect((await parse(rules.list())).items).toHaveLength(4);
  await parse(rules.update(req({ enabled: false, times: ["11:00"] }), ctx("patrol")));
  await parse(rules.create(req({ condition: { kind: "shell" } })), 400);
  const rule = await parse(
    rules.create(req({ condition: { kind: "direction_score", directionId: d.id } })),
    201,
  );
  await rules.executeRule(repo, rule, "one");
  await rules.executeRule(repo, rule, "two");
  expect((await parse(tasks.list())).tasks).toMatchObject([
    { radarItemId: i.id, sourceUrl: i.externalUrl },
  ]);
  const weekly = rules.rules(repo).find((r) => r.id === "weekly_digest")!;
  await rules.executeRule(repo, weekly, "slot");
  await rules.executeRule(repo, weekly, "slot");
  expect((await parse(artifacts.list(req()))).items).toHaveLength(1);
});
const events = async (r: Response) =>
  (await r.text())
    .trim()
    .split("\n")
    .map((line) => chatEventV7.parse(JSON.parse(line)));
it("persists a v7 answer, strips tool inputs and replays from Last-Event-ID", async () => {
  const input = { message: "查看科研画像", turnId: "t", version: 7 };
  const stream = await chat(req(input));
  const run = stream.headers.get("x-folio-run-id")!;
  const result = await events(stream);
  expect(result.map((e) => e.type)).toEqual(
    expect.arrayContaining([
      "meta",
      "plan_update",
      "tool_start",
      "tool_done",
      "delta",
      "done",
    ]),
  );
  const done = result.at(-1);
  expect(done).toMatchObject({
    type: "done",
    turn: { toolCalls: [], toolActivities: [{ ok: true }] },
  });
  const replay = await events(await runs.events(req(undefined, "?after=2"), ctx(run)));
  expect(replay).toEqual(result.slice(2));
  const sse = await chat(req(input, "", "text/event-stream"));
  expect(await sse.text()).toContain("event: done");
  expect((await chat(req({ ...input, message: "other" }))).status).toBe(409);
  const history = await parse(readChat(req(undefined, "?version=7")));
  expect(history.turns).toMatchObject([
    { runId: run, turn: { toolCalls: [], toolActivities: [{ ok: true }] } },
  ]);
  expect(history.messages.map((m: { role: string }) => m.role)).toEqual([
    "user",
    "assistant",
  ]);
  await parse(clearChat(req()));
  expect((await runs.events(req(), ctx(run))).status).toBe(404);
  expect((await chat(req(input))).status).toBe(409);
});
it("names the requested source on the single-venue grant before any execution", async () => {
  const stream = await chat(req({ message: "补档 NeurIPS", version: 7 }));
  const c = ctx(stream.headers.get("x-folio-run-id")!);
  await vi.waitFor(async () =>
    expect((await parse(runs.status(req(), c))).grant?.previewZh).toContain("NeurIPS"),
  );
  await parse(runs.cancel(req(), c));
  expect((await events(stream)).at(-1)?.type).toBe("error");
});
it.each(["approve", "deny", "cancel"])(
  "requires a one-use grant before a write (%s)",
  async (decision) => {
    const stream = await chat(req({ message: "添加方向 材料科学", version: 7 }));
    const c = ctx(stream.headers.get("x-folio-run-id")!);
    await vi.waitFor(async () =>
      expect((await parse(runs.status(req(), c))).grant).toBeTruthy(),
    );
    expect(repo.listDirections()).toHaveLength(0);
    const { grant } = await parse(runs.status(req(), c));
    expect(grant.previewZh).toBeTruthy();
    if (decision === "cancel") await parse(runs.cancel(req(), c));
    else {
      const data = { grantId: grant.grantId, decision };
      await parse(runs.confirm(req(data), c));
      await parse(runs.confirm(req(data), c), 409);
    }
    const result = await events(stream);
    if (decision === "deny") expect(JSON.stringify(result)).toContain("已由用户拒绝");
    expect(result.at(-1)?.type).toBe(decision === "cancel" ? "error" : "done");
    expect(repo.listDirections()).toHaveLength(decision === "approve" ? 1 : 0);
  },
);
it("produces a sourced comparison and captures explicit memory suggestions", async () => {
  paper("p1");
  paper("p2");
  const compare = await events(
    await chat(req({ version: 7, message: "对比论文 p1、p2" })),
  );
  expect(compare).toContainEqual(
    expect.objectContaining({
      type: "artifact",
      artifact: expect.objectContaining({ paperIds: ["p1", "p2"] }),
    }),
  );
  const memory = await events(
    await chat(req({ version: 7, message: "记住我偏好长期观测" })),
  );
  expect(memory.some((e) => e.type === "memory_suggestion")).toBe(true);
});

it("continues a balanced journal from the committed cursor and counts both pages exactly once", async () => {
  bootstrapWorkspace(repo);
  const venue = repo.listVenues()[0];
  const cursors: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const cursor = url.searchParams.get("cursor")!;
      cursors.push(cursor);
      if (cursors.length > 2) throw Error("unexpected page");
      const n = cursors.length;
      const item = {
        DOI: "10.5555/example." + n,
        ISSN: [venue.connectorConfig.issn],
        "container-title": [venue.fullName],
        type: "journal-article",
        issued: { "date-parts": [[2001, 5, 3]] },
        title: [
          n === 1
            ? "Regional distribution of dryland vegetation"
            : "Thermal behavior of an aqueous solution",
        ],
        abstract: "A replicated comparison of samples and measurements across regions.",
      };
      return Response.json({
        message: { "next-cursor": "page-" + n, "total-results": 2, items: [item] },
      });
    }),
  );
  const { jobId } = await parse(
    backfill(req({ year: 2001, venueIds: [venue.id] })),
    202,
  );
  await vi.waitFor(() =>
    expect(
      repo.client.prepare("SELECT status FROM jobs WHERE id=?").pluck().get(jobId),
    ).toBe("succeeded"),
  );
  expect(cursors).toEqual(["*", "page-1"]);
  expect(
    repo.client
      .prepare("SELECT count(*) FROM backfill_page_receipts WHERE job_id=?")
      .pluck()
      .get(jobId),
  ).toBe(2);
  expect(
    repo.client
      .prepare("SELECT scanned,matched,page_no FROM backfill_slices WHERE job_id=?")
      .get(jobId),
  ).toEqual({ scanned: 2, matched: 2, page_no: 2 });
  expect((await parse(status(req()))).yearHistogram[2001]).toBe(2);
});
it("keeps discrete years when no personal directions have been added", async () => {
  bootstrapWorkspace(repo);
  const { jobId } = await parse(backfill(req({ years: [2000, 2002] })), 202);
  const rows = repo.client
    .prepare("SELECT DISTINCT year FROM backfill_slices WHERE job_id=? ORDER BY year")
    .pluck()
    .all(jobId);
  expect(rows).toEqual([2000, 2002]);
});
it("rejects mixed year filters and invalid first-event cursors before running a tool", async () => {
  expect((await insights(req(undefined, "?year=2001&yearRange=2002"))).status).toBe(
    400,
  );
  expect(
    (await chat(req({ message: "添加方向 样例", version: 7 }, "?after=20"))).status,
  ).toBe(400);
  expect(repo.client.prepare("SELECT COUNT(*) FROM steward_runs").pluck().get()).toBe(
    0,
  );
});
it("resumes only an explicitly confirmed import and retains copied job holds", async () => {
  const runId = crypto.randomUUID();
  vi.stubGlobal("openfolio", { keys: {}, native: vi.fn() });
  vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", root);
  repo.client.exec("INSERT INTO workspace_state VALUES(1,'import',2,'personal',1,1)");
  repo.client
    .prepare("INSERT INTO import_runs(id,status,snapshot_at) VALUES(?,'verified',?)")
    .run(runId, new Date().toISOString());
  repo.client
    .prepare(
      "INSERT INTO import_job_holds(job_id,run_id,reason) VALUES('example',?,'review')",
    )
    .run(runId);
  expect(await parse(importRequest("status", req()))).toMatchObject({
    jobsPaused: true,
    runId,
    pendingReview: 1,
  });
  await parse(importRequest("resume", req({ runId, confirm: false })), 400);
  await parse(
    importRequest("resume", req({ runId: crypto.randomUUID(), confirm: true })),
    409,
  );
  await parse(importRequest("resume", req({ runId, confirm: true })));
  expect(await parse(importRequest("status", req()))).toMatchObject({
    jobsPaused: false,
    pendingReview: 1,
  });
});
it("does not replace a profile-only workspace with starters", () => {
  repo.client
    .prepare(
      "INSERT OR REPLACE INTO research_profile(id,markdown,details_json,updated_at) VALUES('local','',?,?)",
    )
    .run(JSON.stringify({ researchLines: ["Example"] }), new Date().toISOString());
  expect(bootstrapWorkspace(repo)).toBe(false);
  expect(repo.listVenues()).toHaveLength(0);
});
it("upgrades explicit API selection without writing over a missing desktop preference", () => {
  vi.stubGlobal("openfolio", { keys: {} });
  const path = join(root, "desktop.json");
  migrateDesktopSelection();
  expect(() => readFileSync(path)).toThrow();
  writeFileSync(path, JSON.stringify({ mode: "api" }));
  migrateDesktopSelection();
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    version: 2,
    unified: false,
  });
});

it("accepts canonical discrete years across read endpoints and rejects ambiguous selectors", async () => {
  for (const get of [status, radar, timeline, insights]) {
    await parse(get(req(undefined, "?years=2001,2003")));
    await parse(get(req(undefined, "?year=2000&years=2001,2002")), 400);
    await parse(get(req(undefined, "?years=2001,1999")), 400);
  }
  expect(
    (await parse(timeline(req(undefined, "?mode=overview&years=2003,2001,2001"))))
      .axisMode,
  ).toEqual({ kind: "multi_year", years: [2001, 2003] });
});
