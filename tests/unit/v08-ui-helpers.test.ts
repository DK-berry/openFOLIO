import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHttpErrorMessage } from "@/components/api";
import { PDF_FILTER_OPTIONS } from "@/components/library/library-query";
import {
  CHANNEL_META,
  describeEndpointReadiness,
} from "@/components/settings/model-routing-utils";
import { formatModelDisplayName } from "@/components/steward/panel";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("v0.8.0 frontend helpers & HIG invariants", () => {
  it("reports real Ollama probe status and enables effort on openai_api", () => {
    expect(CHANNEL_META.openai_api.supportsEffort).toBe(true);
    expect(
      describeEndpointReadiness(
        { channel: "ollama", model: "qwen2.5:14b" },
        { desktop: false },
        undefined,
        { reachable: true, models: ["llama3.2", "qwen2.5:14b"] },
      ),
    ).toEqual({
      ready: true,
      text: "已连接本机 Ollama（2 个模型）",
    });

    expect(
      describeEndpointReadiness(
        { channel: "ollama", model: "llama3.2" },
        { desktop: false },
        undefined,
        { reachable: false, models: [] },
      ),
    ).toEqual({
      ready: false,
      text: "无法连接本机 Ollama（127.0.0.1:11434）。请打开 Ollama 后重试。",
    });
  });

  it("formats ollama provider labels cleanly without falling back to OpenAI", () => {
    expect(formatModelDisplayName("ollama", "qwen2.5:14b")).toBe(
      "本地 Ollama · qwen2.5:14b",
    );
  });

  it("extracts backend conflict messages for both string and structured error payloads", () => {
    expect(
      formatHttpErrorMessage(409, { error: "该论文已在精读清单中" }),
    ).toBe("该论文已在精读清单中");
    expect(
      formatHttpErrorMessage(409, {
        error: { code: "CONFLICT", message: "记忆已被更新，请刷新后重试" },
      }),
    ).toBe("记忆已被更新，请刷新后重试");
  });

  it("uses clear PDF missing label in library filters", () => {
    expect(PDF_FILTER_OPTIONS.find(([value]) => value === "none")?.[1]).toBe(
      "未下载",
    );
  });

  it("maintains WCAG AA (>= 4.5:1) contrast for light & dark --button-hover tokens", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const matches = [...css.matchAll(/--button-hover:\s*(#[0-9a-fA-F]{6})\s*;/g)];
    expect(matches.length).toBeGreaterThanOrEqual(2);
    for (const match of matches) {
      const ratio = contrastRatio(match[1]!, "#ffffff");
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    expect(css).toMatch(/\.primary:hover,\s*\n\.send:hover\s*\{\s*\n\s*background:\s*var\(--button-hover\);/);
  });
});
