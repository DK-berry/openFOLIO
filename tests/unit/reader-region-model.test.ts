import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { interpret, interpretation, recipient, visualResult } from "@/server/reader-regions/interpret";
import { resolveAiConfig, chatJson } from "@/server/ai/provider";
import { verifyRegion } from "@/server/reader-regions";
import type { Repository } from "@/server/db";

const state = vi.hoisted(() => ({ model: "chosen", image: "verified", text: "verified", checkedAt: "t1" }));
vi.mock("@/server/ai/capabilities", () => ({
  capabilitiesFor: () => ({ ...state, channel: "codex" }),
  capabilityIdentity: () => state.model,
}));
vi.mock("@/server/ai/routing", () => ({ routing: () => ({ deep: { channel: "codex", model: state.model } }) }));
vi.mock("@/server/ai/provider", () => ({
  resolveAiConfig: vi.fn(() => ({
    model: state.model,
    provider: "openai",
    modelLabel: state.model,
    providerLabel: "codex",
    baseUrl: "https://cli.invalid/codex",
    selection: { mode: "codex" },
  })),
  chatJson: vi.fn(),
}));
vi.mock("@/server/reader-regions/index", () => ({
  readRegions: vi.fn(async () => ({
    regions: [{ text: "α = β", caption: "", symbols: [], evidence: [] }],
  })),
  verifyRegion: vi.fn(async () => ({ verified: true })),
}));

const image = readFileSync("extensions/folio-connector/icons/folio-32.png").toString("base64");
const response = {
  intuition: "Example",
  symbols: [
    {
      label: "α",
      meaning: "",
      purpose: "",
      dimension: "",
      rect: { x: 0.2, y: 0.1, width: 0.3, height: 0.4 },
    },
  ],
  steps: [],
  nodes: [],
  edges: [],
  grid: [],
};
const sample = (mode: "text" | "image" = "image") => ({
  recipient: recipient()!.id,
  mode,
  kind: "formula" as const,
  depth: "intro" as const,
  consent: true as const,
  paperId: "p",
  page: 2,
  attachment: "v",
  rect: { x: 0.4, y: 0.3, width: 0.2, height: 0.1 },
  image: mode === "image" ? image : undefined,
});
const send = (q = sample()) => interpret({} as Repository, q, new AbortController().signal, true);
describe("single-use PDF analysis", () => {
  beforeEach(() => {
    vi.stubEnv("FOLIO_DISABLE_LLM", "0");
    Object.assign(state, { model: "chosen", image: "verified", text: "verified", checkedAt: "t1" });
    vi.mocked(chatJson).mockResolvedValue({ data: response, tokens: 10 });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });
  it("uses reader and projects a confirmed visual symbol into the crop", async () => {
    const result = await send();
    expect(resolveAiConfig).toHaveBeenCalledWith({ role: "reader" });
    expect(chatJson).toHaveBeenCalledTimes(1);
    expect(chatJson).toHaveBeenCalledWith(
      expect.objectContaining({
        image: { mimeType: "image/png", bytes: Buffer.from(image, "base64") },
        resolved: expect.objectContaining({ model: "chosen" }),
      }),
    );
    expect(result.insight?.symbols[0].rect?.x).toBeCloseTo(0.44);
  });
  it("rejects unverified image requests and does not silently send text", async () => {
    state.image = "unknown";
    expect(await send()).toMatchObject({ reason: "unverified" });
    state.image = "unsupported";
    expect(await send()).toMatchObject({ reason: "unsupported" });
    expect(chatJson).not.toHaveBeenCalled();
  });
  it("allows separate explicit text consent without image input or geometry", async () => {
    const q = sample("text");
    expect(interpretation.safeParse({ ...q, image }).success).toBe(false);
    const result = await send(q);
    expect(vi.mocked(chatJson).mock.calls[0][0].image).toBeUndefined();
    expect(result.insight?.symbols[0].rect).toBeUndefined();
    expect(result.insight?.graph).toBeUndefined();
  });
  it("rejects stale consent and results after a model switch or capability retest", async () => {
    const q = sample();
    state.model = "another";
    expect(await send(q)).toMatchObject({ reason: "changed" });
    expect(chatJson).not.toHaveBeenCalled();
    vi.mocked(chatJson).mockImplementationOnce(async () => {
      state.checkedAt = "t2";
      return { data: response, tokens: 1 };
    });
    expect(await send()).toMatchObject({ reason: "changed" });
    expect(verifyRegion).toHaveBeenCalledTimes(1);
  });
  it("separates timeouts and malformed replies without echoing provider errors", async () => {
    vi.mocked(chatJson).mockRejectedValueOnce(new DOMException("private", "TimeoutError"));
    expect(await send()).toEqual({ unavailable: true, reason: "timeout" });
    vi.mocked(chatJson).mockRejectedValueOnce(new SyntaxError("private"));
    expect(await send()).toEqual({ unavailable: true, reason: "invalid" });
  });
});

it("does not accept reversed AI arrow paths, phantom self-loops or missing anchors", () => {
  const nodes = [0.1, 0.7].map((x, i) => ({
    text: String(i),
    rect: { x, y: 0.2, width: 0.1, height: 0.1 },
    input: "",
    output: "",
    meaning: "",
  }));
  const edge = (path?: number[][], to = 1) =>
    visualResult.safeParse({ intuition: "", nodes, edges: [{ from: 0, to, path }] }).success;
  expect(
    edge([
      [0.2, 0.25],
      [0.7, 0.25],
    ]),
  ).toBe(true);
  expect(
    edge([
      [0.7, 0.25],
      [0.2, 0.25],
    ]),
  ).toBe(false);
  expect(edge()).toBe(false);
  expect(
    edge(
      [
        [0.2, 0.25],
        [0.2, 0.25],
        [0.2, 0.25],
        [0.2, 0.25],
      ],
      0,
    ),
  ).toBe(false);
  expect(
    edge(
      [
        [0.2, 0.25],
        [0.35, 0.15],
        [0.1, 0.1],
        [0.1, 0.2],
      ],
      0,
    ),
  ).toBe(true);
});
