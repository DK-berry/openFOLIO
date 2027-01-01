import { createElement } from "react";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { editDesk, snapshot } from "@/server/db/desk";
import { papers } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { GET, PUT } from "@/app/api/desk/board/route";
import {
  BOARD_CARD_HEIGHT,
  COMPACT_CARD_MAX_HEIGHT,
  COMPACT_CARD_MIN_HEIGHT,
  estimateBoardCardHeight,
  isCompactDeskCard,
  saveDeskBoardMode,
} from "@/components/desk/board-api";
import { DeskBoardCanvas } from "@/components/desk/desk-board-canvas";
import type { DeskEntry } from "@/shared/desk";
import type { DeskBoardStateV1 } from "@/shared/desk-board-v1";
import { renderLocalized as renderToStaticMarkup } from "./i18n-render";

const ROOT = resolve(__dirname, "../..");
let repo: db.Repository;
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "desk-v100-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  repo = db.openRepository(join(root, "test.sqlite"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function stubBoardRouteFetch() {
  vi.stubGlobal("document", {
    documentElement: { dataset: { librarySession } },
  });
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    if (url === "/api/collections" && method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { "X-Library-Session": librarySession },
      });
    }
    const req = new Request(`http://localhost${url}`, {
      method,
      headers: init?.headers,
      body: init?.body,
    });
    if (url === "/api/desk/board" && method === "GET") return GET(req);
    if (url === "/api/desk/board" && method === "PUT") return PUT(req);
    return new Response("not found", { status: 404 });
  });
}

describe("P2-3 desk view mode SQLite persistence and compact pure-paper cards", () => {
  it("persists list/board mode in SQLite desk_board_state.mode across reloads and retries 409 conflicts", async () => {
    repo.db
      .insert(papers)
      .values({
        id: "paper-1",
        title: "Selective State Spaces",
        uniqueKey: "title:selective-state-spaces",
        externalUrl: "https://example.org/mamba",
      })
      .run();
    await editDesk(repo, snapshot(repo).revision, {
      action: "add",
      source: { paperId: "paper-1" },
    });

    const fetchSpy = stubBoardRouteFetch();
    vi.stubGlobal("fetch", fetchSpy);

    const savedBoard = await saveDeskBoardMode("board", librarySession);
    expect(savedBoard.mode).toBe("board");
    expect(
      repo.client.prepare("SELECT mode FROM desk_board_state WHERE id=1").pluck().get(),
    ).toBe("board");

    // Re-saving same mode with known board skips redundant PUT
    const callsBeforeNoop = fetchSpy.mock.calls.length;
    const noop = await saveDeskBoardMode("board", librarySession, savedBoard);
    expect(noop.revision).toBe(savedBoard.revision);
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeNoop);

    // Passing a stale revision recovers automatically via 409 retry and persists "list"
    const staleBoard: DeskBoardStateV1 = {
      ...savedBoard,
      revision: Math.max(0, savedBoard.revision - 1),
    };
    const backToList = await saveDeskBoardMode("list", librarySession, staleBoard);
    expect(backToList.mode).toBe("list");
    expect(
      repo.client.prepare("SELECT mode FROM desk_board_state WHERE id=1").pluck().get(),
    ).toBe("list");

    // DeskSheet wires both read hydration and SQLite write persistence
    const sheetSrc = readFileSync(
      resolve(ROOT, "src/components/desk/sheet.tsx"),
      "utf8",
    );
    expect(sheetSrc).toContain("fetchDeskBoard");
    expect(sheetSrc).toContain("saveDeskBoardMode");
  });

  it("renders pure-paper canvas cards with compact content height while keeping clip, excerpt, and synthesis cards full height", () => {
    const purePaperEntry: DeskEntry = {
      id: "desk-plain",
      paperId: "p-plain",
      radarId: null,
      title: "Attention Is All You Need",
      citation: "论文",
      status: "",
      changed: false,
      anchor: null,
    };
    const excerptEntry: DeskEntry = {
      id: "desk-excerpt",
      paperId: "p-excerpt",
      radarId: null,
      title: "Mamba: Linear-Time Sequence Modeling",
      citation: "摘录",
      status: "",
      changed: false,
      anchor: {
        page: 3,
        version: "a".repeat(64),
        selection: {
          text: "Selective state spaces filter irrelevant tokens dynamically.",
          rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.04 }],
        },
      },
    };
    const clipEntry: DeskEntry = {
      id: "desk-clip",
      paperId: "p-clip",
      radarId: null,
      title: "Architecture Figure",
      citation: "剪藏",
      status: "",
      changed: false,
      anchor: null,
      clipId: "clip-1",
      page: 4,
      imageUrl: "/api/papers/p-clip/highlights/clip-1/image?v=1",
      captionZh: "核心模块图",
    };

    const plainNode = {
      id: "desk-plain",
      kind: "desk_item" as const,
      deskItemId: "desk-plain",
      x: 40,
      y: 40,
      width: 280,
    };
    const excerptNode = {
      id: "desk-excerpt",
      kind: "desk_item" as const,
      deskItemId: "desk-excerpt",
      x: 360,
      y: 40,
      width: 280,
    };
    const clipNode = {
      id: "desk-clip",
      kind: "desk_item" as const,
      deskItemId: "desk-clip",
      x: 680,
      y: 40,
      width: 280,
    };
    const synNode = {
      id: "syn_11111111-1111-4111-8111-111111111111",
      kind: "synthesis_card" as const,
      x: 40,
      y: 400,
      width: 300,
      title: "方法对比提纲",
      markdown: "- 对比点 1",
    };

    expect(isCompactDeskCard(plainNode, purePaperEntry)).toBe(true);
    expect(isCompactDeskCard(excerptNode, excerptEntry)).toBe(false);
    expect(isCompactDeskCard(clipNode, clipEntry)).toBe(false);
    expect(isCompactDeskCard(synNode)).toBe(false);

    const compactH = estimateBoardCardHeight(plainNode, purePaperEntry);
    expect(compactH).toBeGreaterThanOrEqual(COMPACT_CARD_MIN_HEIGHT);
    expect(compactH).toBeLessThanOrEqual(COMPACT_CARD_MAX_HEIGHT);
    expect(compactH).toBeLessThan(BOARD_CARD_HEIGHT - 100);
    expect(estimateBoardCardHeight(excerptNode, excerptEntry)).toBe(BOARD_CARD_HEIGHT);
    expect(estimateBoardCardHeight(clipNode, clipEntry)).toBe(BOARD_CARD_HEIGHT);
    expect(estimateBoardCardHeight(synNode)).toBe(BOARD_CARD_HEIGHT);

    const board: DeskBoardStateV1 = {
      revision: 1,
      mode: "board",
      viewport: { panX: 0, panY: 0, zoom: 1 },
      nodes: [plainNode, excerptNode, clipNode, synNode],
      groups: [],
      edges: [],
      presentationOrder: [plainNode.id, excerptNode.id, clipNode.id, synNode.id],
      updatedAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(
      createElement(DeskBoardCanvas, {
        session: librarySession,
        items: [purePaperEntry, excerptEntry, clipEntry],
        initialBoard: board,
        onStartPresentation: () => {},
        onCloseDesk: () => {},
      }),
    );

    const plainTag = html.match(/<article[^>]*data-board-node="desk-plain"[^>]*>/)?.[0] ?? "";
    const excerptTag = html.match(/<article[^>]*data-board-node="desk-excerpt"[^>]*>/)?.[0] ?? "";
    const clipTag = html.match(/<article[^>]*data-board-node="desk-clip"[^>]*>/)?.[0] ?? "";
    expect(plainTag).toContain('data-compact-card="true"');
    expect(plainTag).not.toContain("height:320px");
    expect(excerptTag).not.toContain('data-compact-card="true"');
    expect(excerptTag).toContain("height:320px");
    expect(clipTag).not.toContain('data-compact-card="true"');
    expect(clipTag).toContain("height:320px");
  });
});
