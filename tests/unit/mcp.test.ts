import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import {
  JsonRpcLineBuffer,
  createFolioMcpServer,
  serializeJsonRpcMessage,
  type FolioMcpServer,
} from "@/server/mcp";
import { openRepository } from "@/server/db";
import { directionInput, venueInput } from "@/shared";
import { seedPresetData } from "@/server/seed/presets";
import { highlights, jobs, papers } from "@/server/db/schema";
import { radarInput } from "@/shared";

const TOOL_NAMES = [
  "folio_search_papers",
  "folio_get_paper",
  "folio_list_triage",
  "folio_triage_action",
  "folio_list_venues",
  "folio_list_directions",
  "folio_get_profile",
  "folio_save_note",
  "folio_list_scholars",
  "folio_get_pulse",
  "folio_backfill_status",
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

function createTestServer(options: { seed?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "folio-mcp-test-"));
  const repo = openRepository(join(dir, "app.db"));
  if (options.seed !== false) seedPresetData(repo);
  const server = createFolioMcpServer(repo);
  return {
    repo,
    server,
    cleanup: () => {
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

type RpcResponseRecord = {
  jsonrpc?: unknown;
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

async function send(
  server: FolioMcpServer,
  message: unknown,
): Promise<RpcResponseRecord | undefined> {
  const response = await server.handleMessage(message);
  if (Array.isArray(response)) {
    throw new Error("Unexpected JSON-RPC batch response");
  }
  return response as RpcResponseRecord | undefined;
}

async function request(
  server: FolioMcpServer,
  method: string,
  params?: unknown,
  id: string | number = 1,
): Promise<RpcResponseRecord> {
  const response = await send(server, {
    jsonrpc: "2.0",
    id,
    method,
    ...(params !== undefined ? { params } : {}),
  });
  expect(response, `${method} should respond`).toBeDefined();
  return response!;
}

async function callTool(
  server: FolioMcpServer,
  name: string,
  args: Record<string, unknown> = {},
  id: string | number = 1,
): Promise<Record<string, unknown>> {
  const response = await request(
    server,
    "tools/call",
    { name, arguments: args },
    id,
  );
  expect(response.error, `${name} protocol error`).toBeUndefined();
  return response.result as Record<string, unknown>;
}

it("completes the MCP initialize handshake, absorbs notifications and answers ping", async ({
  onTestFinished,
}) => {
  const { server, cleanup } = createTestServer();
  onTestFinished(cleanup);

  const initialized = await request(
    server,
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "vitest", version: "1.0.0" },
    },
    1,
  );
  expect(initialized).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: "2025-06-18",
      serverInfo: { name: "folio-mcp", version: "0.7.0" },
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
    },
  });
  expect(
    (await request(
      server,
      "initialize",
      { protocolVersion: "2024-11-05" },
      2,
    )).result?.protocolVersion,
  ).toBe("2024-11-05");
  expect(
    (await request(
      server,
      "initialize",
      { protocolVersion: "2099-01-01" },
      3,
    )).result?.protocolVersion,
  ).toBe("2025-06-18");

  expect(
    await send(server, { jsonrpc: "2.0", method: "notifications/initialized" }),
  ).toBeUndefined();
  const ping = await request(server, "ping", undefined, 4);
  expect(ping).toMatchObject({ jsonrpc: "2.0", id: 4, result: {} });
});

it("lists every Folio tool with a JSON Schema", async ({ onTestFinished }) => {
  const { server, cleanup } = createTestServer();
  onTestFinished(cleanup);

  const response = await request(server, "tools/list", {}, 5);
  const tools = (
    response.result as {
      tools: Array<{
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
      }>;
    }
  ).tools;
  expect(tools).toHaveLength(TOOL_NAMES.length);
  expect(tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
  for (const tool of tools) {
    expect(tool.description.length).toBeGreaterThan(0);
    expect(tool.inputSchema).toMatchObject({ type: "object" });
    expect(tool.inputSchema).not.toHaveProperty("$schema");
    expect(tool.inputSchema.properties).toBeTypeOf("object");
  }
  const getPaper = tools.find((tool) => tool.name === "folio_get_paper")!;
  expect(getPaper.inputSchema).toMatchObject({
    type: "object",
    additionalProperties: false,
  });
});

it("backs all read/write tools with the temp SQLite repository", async ({
  onTestFinished,
}) => {
  const { repo, server, cleanup } = createTestServer();
  onTestFinished(cleanup);

  repo.addVenue(venueInput.parse({abbr:"arXiv",kind:"preprint",fullName:"arXiv",connectorType:"arxiv",connectorConfig:{},enabled:false}));
  for (const abbr of ["Sample-A", "Sample-B"]) {
    repo.addVenue(venueInput.parse({
      abbr,
      fullName: abbr + " journal",
      kind: "journal",
      connectorType: "custom_url",
      connectorConfig: { url: "https://example.org/" },
    }));
  }
  for (const [slug, name] of [["graph-analysis", "Cognitive Methods"], ["llm-reasoning-agents", "Reasoning Models"]]) {
    repo.addDirection(directionInput.parse({ slug, name }));
  }
  const profileResult = await callTool(server, "folio_get_profile");
  const profileData = profileResult.structuredContent as {
    profile: {
      markdown: string;
      details: { researchLines: string[] };
    };
  };
  expect(profileData.profile.markdown).toBe("");
  expect(profileData.profile.details.researchLines).toEqual([]);

  const venuesResult = await callTool(server, "folio_list_venues");
  expect(venuesResult.structuredContent).toMatchObject({ count: 15 });
  const disabledVenues = await callTool(server, "folio_list_venues", {
    enabled: false,
  });
  expect(disabledVenues.structuredContent).toMatchObject({ count: 1 });
  const arxivVenues = await callTool(server, "folio_list_venues", {
    connectorType: "arxiv",
  });
  expect(arxivVenues.structuredContent).toMatchObject({
    count: 1,
    venues: [expect.objectContaining({ abbr: "arXiv", connectorType: "arxiv" })],
  });
  const queryVenues = await callTool(server, "folio_list_venues", {
    query: "sample",
  });
  expect(queryVenues.structuredContent).toMatchObject({
    count: 2,
    venues: expect.arrayContaining([
      expect.objectContaining({ abbr: "Sample-A" }),
      expect.objectContaining({ abbr: "Sample-B" }),
    ]),
  });

  const directionsResult = await callTool(server, "folio_list_directions", {
    enabled: true,
  });
  expect(directionsResult.structuredContent).toMatchObject({ count: 2 });
  const disabledDirections = await callTool(server, "folio_list_directions", {
    enabled: false,
  });
  expect(disabledDirections.structuredContent).toMatchObject({ count: 1 });
  const directions = (
    directionsResult.structuredContent as {
      directions: Array<{ id: string; slug: string }>;
    }
  ).directions;
  const cognitive = directions.find(
    (direction) => direction.slug === "graph-analysis",
  )!;
  const general = directions.find(
    (direction) => direction.slug === "llm-reasoning-agents",
  )!;
  const neurips = repo.listVenues().find((venue) => venue.abbr === "Sample-A")!;

  const itemA = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.5555/mcp.paper-a",
      title: "Information Retrieval with Graph Analysis",
      authors: ["Ada Lovelace"],
      abstract: "We model knowledge state and cognitive structure.",
      externalUrl: "https://example.org/a",
      doi: "10.5555/mcp.paper-a",
      venueId: neurips.id,
      aiScore: 88,
      aiTldr: "追踪文档索引状态。",
      aiTransferNote: "可用于图分析。",
      matchedDirectionIds: [cognitive.id],
    }),
  );
  const itemB = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.5555/mcp.paper-b",
      title: "Graph Neural Networks for Molecules",
      authors: ["Noise Author"],
      abstract: "Molecular graph benchmark.",
      externalUrl: "https://example.org/b",
      doi: "10.5555/mcp.paper-b",
      aiScore: 35,
      matchedDirectionIds: [],
    }),
  );
  const itemC = repo.addRadar(
    radarInput.parse({
      uniqueKey: "arxiv:2603.00003",
      title: "Process Reward Model for Agentic RL",
      authors: ["Grace Hopper"],
      abstract: "Test-time compute and process reward model.",
      externalUrl: "https://arxiv.org/abs/2603.00003",
      arxivId: "2603.00003",
      oaPdfUrl: "https://arxiv.org/pdf/2603.00003",
      aiScore: 91,
      matchedDirectionIds: [general.id],
    }),
  );

  const defaultTriage = await callTool(server, "folio_list_triage");
  expect(defaultTriage.structuredContent).toMatchObject({
    count: 3,
    total: 3,
    status: "new",
    items: [
      expect.objectContaining({ id: itemC.id }),
      expect.objectContaining({ id: itemA.id }),
      expect.objectContaining({ id: itemB.id }),
    ],
  });
  const scoredTriage = await callTool(server, "folio_list_triage", {
    minScore: 80,
  });
  expect(scoredTriage.structuredContent).toMatchObject({ count: 2, total: 2 });
  const searchedTriage = await callTool(server, "folio_list_triage", {
    query: "cognitive",
  });
  expect(searchedTriage.structuredContent).toMatchObject({
    count: 1,
    total: 1,
    items: [expect.objectContaining({ id: itemA.id })],
  });
  const limitedTriage = await callTool(server, "folio_list_triage", {
    limit: 1,
  });
  expect(limitedTriage.structuredContent).toMatchObject({
    count: 1,
    total: 3,
  });

  const dismissed = await callTool(server, "folio_triage_action", {
    id: itemB.id,
    action: "dismiss",
  });
  expect(dismissed.structuredContent).toMatchObject({
    item: { id: itemB.id, triageStatus: "dismissed" },
  });
  expect(dismissed.structuredContent).not.toHaveProperty("paperId");
  expect(
    (await callTool(server, "folio_list_triage")).structuredContent,
  ).toMatchObject({ count: 2, total: 2 });
  expect(
    (await callTool(server, "folio_list_triage", { status: "all" }))
      .structuredContent,
  ).toMatchObject({ count: 3, total: 3 });
  const restored = await callTool(server, "folio_triage_action", {
    id: itemB.id,
    action: "restore",
  });
  expect(restored.structuredContent).toMatchObject({
    item: { triageStatus: "new" },
  });

  await callTool(server, "folio_triage_action", {
    id: itemA.id,
    action: "snooze",
  });
  expect(repo.getRadar(itemA.id)?.triageStatus).toBe("snoozed");
  const saved = await callTool(server, "folio_triage_action", {
    id: itemA.id,
    action: "save",
  });
  const savedData = saved.structuredContent as {
    item: { id: string; triageStatus: string };
    paperId: string;
  };
  expect(savedData).toMatchObject({
    item: { id: itemA.id, triageStatus: "saved" },
  });
  expect(typeof savedData.paperId).toBe("string");
  expect(repo.getPaper(savedData.paperId)).toMatchObject({
    radarItemId: itemA.id,
    title: itemA.title,
    metadata: { source: "triage", aiScore: 88 },
  });
  const savedAgain = await callTool(server, "folio_triage_action", {
    id: itemA.id,
    action: "save",
  });
  expect(savedAgain.structuredContent).toMatchObject({
    paperId: savedData.paperId,
  });
  expect(repo.listPapers()).toHaveLength(1);

  const queued = await callTool(server, "folio_triage_action", {
    id: itemC.id,
    action: "save_and_queue_pdf",
  });
  const queuedData = queued.structuredContent as {
    item: { triageStatus: string };
    paperId: string;
  };
  expect(queuedData.item.triageStatus).toBe("saved");
  const pdfPaper = repo.getPaper(queuedData.paperId)!;
  expect(pdfPaper).toMatchObject({
    pdfStatus: "queued",
    oaPdfUrl: "https://arxiv.org/pdf/2603.00003",
  });
  expect(repo.db.select().from(jobs).all()).toContainEqual(
    expect.objectContaining({
      kind: "download",
      status: "pending",
      payload: expect.objectContaining({
        paperId: pdfPaper.id,
        oaPdfUrl: "https://arxiv.org/pdf/2603.00003",
      }),
    }),
  );

  const firstNote = await callTool(server, "folio_save_note", {
    paperId: savedData.paperId,
    title: "读后笔记",
    markdown: "# 要点\n\n- 双状态耦合",
  });
  const firstNoteData = firstNote.structuredContent as {
    note: { id: string; paperId: string; title: string; markdown: string };
  };
  expect(firstNoteData.note).toMatchObject({
    paperId: savedData.paperId,
    title: "读后笔记",
    markdown: "# 要点\n\n- 双状态耦合",
  });
  const updatedNote = await callTool(server, "folio_save_note", {
    noteId: firstNoteData.note.id,
    paperId: savedData.paperId,
    title: "更新笔记",
    markdown: "# 新要点",
  });
  expect(
    (
      updatedNote.structuredContent as {
        note: { id: string; title: string; markdown: string };
      }
    ).note,
  ).toMatchObject({
    id: firstNoteData.note.id,
    title: "更新笔记",
    markdown: "# 新要点",
  });
  expect(
    (await callTool(server, "folio_save_note", {
      paperId: savedData.paperId,
      title: "第二条",
      markdown: "补充",
    })).isError,
  ).toBeUndefined();

  repo.db
    .insert(highlights)
    .values({
      paperId: savedData.paperId,
      page: 2,
      rects: [{ x: 1, y: 2, width: 3, height: 4 }],
      text: "重要证据",
      color: "#ffcc00",
      annotation: "与 replication 相关",
    })
    .run();
  repo.db
    .update(papers)
    .set({ briefMd: "# 读前简报\n\n- 结论：有效" })
    .where(eq(papers.id, savedData.paperId))
    .run();

  const detail = await callTool(server, "folio_get_paper", {
    id: savedData.paperId,
  });
  const detailData = detail.structuredContent as {
    paper: {
      id: string;
      title: string;
      briefMd: string | null;
      transferMd: string | null;
    };
    notes: Array<{ title: string; markdown: string }>;
    highlights: Array<{
      page: number;
      text: string;
      annotation: string | null;
    }>;
  };
  expect(detailData.paper).toMatchObject({
    id: savedData.paperId,
    title: itemA.title,
    briefMd: "# 读前简报\n\n- 结论：有效",
    transferMd: null,
  });
  expect(detailData.notes.map((note) => note.title).sort()).toEqual(
    ["更新笔记", "第二条"].sort(),
  );
  expect(detailData.highlights).toMatchObject([
    { page: 2, text: "重要证据", annotation: "与 replication 相关" },
  ]);

  expect(
    (
      (await callTool(server, "folio_get_paper", {
        doi: "https://doi.org/10.5555/MCP.PAPER-A",
      })).structuredContent as { paper: { id: string } }
    ).paper.id,
  ).toBe(savedData.paperId);
  expect(
    (
      (await callTool(server, "folio_get_paper", {
        uniqueKey: "arxiv:2603.00003",
      })).structuredContent as { paper: { id: string } }
    ).paper.id,
  ).toBe(pdfPaper.id);
  expect(
    (
      (await callTool(server, "folio_get_paper", {
        arxivId: "arXiv:2603.00003v1",
      })).structuredContent as { paper: { id: string } }
    ).paper.id,
  ).toBe(pdfPaper.id);

  expect(
    (await callTool(server, "folio_search_papers")).structuredContent,
  ).toMatchObject({ count: 2, total: 2 });
  expect(
    (await callTool(server, "folio_search_papers", { query: "cognitive" }))
      .structuredContent,
  ).toMatchObject({
    count: 1,
    total: 1,
    papers: [expect.objectContaining({ id: savedData.paperId })],
  });
  expect(
    (await callTool(server, "folio_search_papers", { readStatus: "reading" }))
      .structuredContent,
  ).toMatchObject({ count: 0, total: 0 });
  repo.updatePaper(savedData.paperId, { readStatus: "reading", readProgress: 25 });
  expect(
    (await callTool(server, "folio_search_papers", { readStatus: "reading" }))
      .structuredContent,
  ).toMatchObject({ count: 1, total: 1 });
  expect(
    (await callTool(server, "folio_search_papers", { pdfStatus: "queued" }))
      .structuredContent,
  ).toMatchObject({
    count: 1,
    total: 1,
    papers: [expect.objectContaining({ id: pdfPaper.id })],
  });
  expect(
    (await callTool(server, "folio_search_papers", { limit: 1 }))
      .structuredContent,
  ).toMatchObject({ count: 1, total: 2 });

  for (const [name, args] of [
    ["folio_get_paper", { id: "missing" }],
    ["folio_save_note", { paperId: "missing", title: "Note", markdown: "Body" }],
    ["folio_triage_action", { id: "missing", action: "save" }],
  ] as const) {
    const result = await callTool(server, name, args);
    expect(result.isError, name).toBe(true);
    expect(result.content).toMatchObject([
      { type: "text", text: expect.stringContaining("未找到") },
    ]);
  }
});

it("serves profile, triage, venues, directions and paper briefs/notes/highlights as resources", async ({
  onTestFinished,
}) => {
  const { repo, server, cleanup } = createTestServer();
  onTestFinished(cleanup);

  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.5555/mcp.resource",
      title: "Resource Paper",
      authors: ["Ada Lovelace"],
      abstract: "Resource abstract",
      externalUrl: "https://example.org/resource",
      doi: "10.5555/mcp.resource",
    }),
  );
  const saved = await callTool(server, "folio_triage_action", {
    id: item.id,
    action: "save",
  });
  const paperId = (saved.structuredContent as { paperId: string }).paperId;
  await callTool(server, "folio_save_note", {
    paperId,
    title: "笔记一",
    markdown: "- 要点一",
  });
  repo.db
    .insert(highlights)
    .values({
      paperId,
      page: 1,
      rects: [{ x: 1, y: 2, width: 3, height: 4 }],
      text: "高亮文本",
      color: "#007aff",
    })
    .run();
  repo.db
    .update(papers)
    .set({ briefMd: "# 简报\n\n核心贡献", transferMd: "# 迁移\n\n气候迁移" })
    .where(eq(papers.id, paperId))
    .run();

  const listed = await request(server, "resources/list", {}, 10);
  const resources = (
    listed.result as {
      resources: Array<{ uri: string; name: string; mimeType?: string }>;
    }
  ).resources;
  expect(resources.map((resource) => resource.uri)).toEqual(
    expect.arrayContaining([
      "folio://profile",
      "folio://venues",
      "folio://directions",
      "folio://triage",
      "folio://papers",
      `folio://papers/${paperId}`,
      `folio://papers/${paperId}/brief`,
      `folio://papers/${paperId}/notes`,
      `folio://papers/${paperId}/highlights`,
    ]),
  );
  expect(
    resources.find((resource) => resource.uri === `folio://papers/${paperId}/brief`),
  ).toMatchObject({ mimeType: "text/markdown" });

  async function readResource(uri: string) {
    const response = await request(server, "resources/read", { uri }, 11);
    expect(response.error, uri).toBeUndefined();
    const contents = (
      response.result as {
        contents: Array<{ uri: string; mimeType: string; text: string }>;
      }
    ).contents;
    expect(contents).toHaveLength(1);
    return contents[0];
  }

  const profileContent = await readResource("folio://profile");
  expect(profileContent.mimeType).toBe("application/json");
  expect(
    JSON.parse(profileContent.text) as { id: string; markdown: string },
  ).toMatchObject({ id: "local", markdown: "" });

  const paperContent = await readResource(`folio://papers/${paperId}`);
  expect(
    JSON.parse(paperContent.text) as {
      paper: { id: string; briefMd: string; transferMd: string };
      notes: Array<{ title: string; markdown: string }>;
      highlights: Array<{ page: number; text: string }>;
    },
  ).toMatchObject({
    paper: {
      id: paperId,
      briefMd: "# 简报\n\n核心贡献",
      transferMd: "# 迁移\n\n气候迁移",
    },
    notes: [{ title: "笔记一", markdown: "- 要点一" }],
    highlights: [{ page: 1, text: "高亮文本" }],
  });

  expect(await readResource(`folio://papers/${paperId}/brief`)).toMatchObject({
    mimeType: "text/markdown",
    text: "# 简报\n\n核心贡献",
  });
  const notesContent = await readResource(`folio://papers/${paperId}/notes`);
  expect(notesContent.mimeType).toBe("text/markdown");
  expect(notesContent.text).toContain("笔记一");
  expect(notesContent.text).toContain("- 要点一");
  expect(
    JSON.parse(
      (await readResource(`folio://papers/${paperId}/highlights`)).text,
    ) as { highlights: Array<{ page: number; text: string }> },
  ).toMatchObject({ highlights: [{ page: 1, text: "高亮文本" }] });

  expect(
    JSON.parse((await readResource("folio://venues")).text) as unknown[],
  ).toHaveLength(12);
  expect(
    JSON.parse((await readResource("folio://directions")).text) as unknown[],
  ).toHaveLength(1);
  expect(
    JSON.parse((await readResource("folio://triage")).text) as {
      items: Array<{ id: string }>;
    },
  ).toMatchObject({ items: [{ id: item.id }] });
  expect(
    JSON.parse((await readResource("folio://papers")).text) as {
      papers: Array<{ id: string }>;
    },
  ).toMatchObject({ papers: [{ id: paperId }] });

  const missingPaper = await send(server, {
    jsonrpc: "2.0",
    id: 12,
    method: "resources/read",
    params: { uri: "folio://papers/missing" },
  });
  expect(missingPaper?.error).toMatchObject({ code: -32002 });
  const unknownUri = await send(server, {
    jsonrpc: "2.0",
    id: 13,
    method: "resources/read",
    params: { uri: "folio://unknown" },
  });
  expect(unknownUri?.error).toMatchObject({ code: -32002 });
  const badResourceParams = await request(server, "resources/read", {}, 14);
  expect(badResourceParams.error).toMatchObject({ code: -32602 });
});

it("reports JSON-RPC protocol errors and tool errors distinctly", async ({
  onTestFinished,
}) => {
  const { server, cleanup } = createTestServer();
  onTestFinished(cleanup);

  const parseError = await server.handleLine("{not json");
  expect(parseError).toMatchObject({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700 },
  });
  expect(await server.handleLine("   ")).toBeUndefined();
  const invalidRequest = await send(server, {
    jsonrpc: "2.0",
    id: 1,
    params: {},
  });
  expect(invalidRequest?.error).toMatchObject({ code: -32600 });
  const invalidJsonRpc = await send(server, {
    jsonrpc: "1.0",
    id: 2,
    method: "ping",
  });
  expect(invalidJsonRpc?.error).toMatchObject({ code: -32600, });

  expect(
    await send(server, { jsonrpc: "2.0", method: "tools/nope" }),
  ).toBeUndefined();
  expect(
    (await request(server, "prompts/list", {}, 3)).error,
  ).toMatchObject({ code: -32601 });
  expect(
    (
      await request(
        server,
        "tools/call",
        { name: "folio_missing", arguments: {} },
        4,
      )
    ).error,
  ).toMatchObject({ code: -32602 });
  const badArgs = await request(
    server,
    "tools/call",
    { name: "folio_get_paper", arguments: {} },
    5,
  );
  expect(badArgs.error).toMatchObject({ code: -32602 });
  expect(badArgs.error?.data).toMatchObject({ tool: "folio_get_paper" });
  expect(
    (
      await request(
        server,
        "tools/call",
        { name: "folio_list_venues", arguments: { connectorType: "nope" } },
        6,
      )
    ).error,
  ).toMatchObject({ code: -32602 });
  expect(
    (
      await request(
        server,
        "tools/call",
        { name: "folio_get_profile", arguments: [] },
        7,
      )
    ).error,
  ).toMatchObject({ code: -32602 });
  const missingPaper = await request(
    server,
    "tools/call",
    { name: "folio_get_paper", arguments: { id: "missing" } },
    8,
  );
  expect(missingPaper.error).toBeUndefined();
  expect(missingPaper.result).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("未找到") }],
  });

  const batch = await server.handleMessage([
    { jsonrpc: "2.0", id: 9, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 10, method: "ping" },
  ]);
  expect(Array.isArray(batch)).toBe(true);
  expect(batch as unknown[]).toHaveLength(2);
  expect(await server.handleMessage([])).toMatchObject({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32600 },
  });
});

it("frames newline-delimited JSON-RPC messages across split UTF-8 chunks", () => {
  const framer = new JsonRpcLineBuffer();
  const line1 = `${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "ping",
    params: { text: "气候" },
  })}\r\n`;
  const line2 = serializeJsonRpcMessage({ jsonrpc: "2.0", id: 2, result: {} });
  expect(line2.endsWith("\n")).toBe(true);
  const bytes = Buffer.from(line1 + line2, "utf8");
  const split = bytes.indexOf(Buffer.from("教", "utf8")) + 1;
  expect(framer.push(bytes.subarray(0, split))).toEqual([]);
  const framed = framer.push(bytes.subarray(split, bytes.length - 1));
  expect(framed).toHaveLength(1);
  expect(JSON.parse(framed[0]!)).toMatchObject({
    id: 1,
    method: "ping",
    params: { text: "气候" },
  });
  const flushed = framer.flush();
  expect(flushed).toHaveLength(1);
  expect(JSON.parse(flushed[0]!)).toMatchObject({ id: 2, result: {} });
  expect(framer.flush()).toEqual([]);
});

it("smoke-tests scripts/mcp-server.mjs over stdio with initialize and tools/list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-mcp-stdio-"));
  const dbPath = join(dir, "app.db");
  const scriptPath = resolve(process.cwd(), "scripts/mcp-server.mjs");
  try {
    const result = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolvePromise, reject) => {
      const child = spawn(process.execPath, [scriptPath], {
        cwd: dir,
        env: { ...process.env, FOLIO_DB_PATH: dbPath, NO_COLOR: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`MCP server timed out. stderr: ${stderr}`));
      }, 30_000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ code, stdout, stderr });
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "vitest", version: "1.0.0" },
          },
        })}\n`,
      );
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        })}\n`,
      );
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        })}\n`,
      );
      child.stdin.end();
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.trim().length).toBeGreaterThan(0);
    const lines = result.stdout
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            jsonrpc?: string;
            id?: number;
            result?: Record<string, unknown>;
            error?: unknown;
          },
      );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        serverInfo: { name: "folio-mcp" },
      },
    });
    const tools = (
      lines[1].result as { tools: Array<{ name: string }> }
    ).tools;
    expect(tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
    expect(lines.some((line) => line.error !== undefined)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
