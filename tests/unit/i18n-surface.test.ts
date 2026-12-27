import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { renderLocalized } from "./i18n-render";
import { decodeFault, formatFault } from "@/components/api";
import { failure } from "@/server/http";
import { localJson } from "@/server/research/work/http";
import { jobFailureReason } from "@/shared/v3";
import { PanelErrorBoundary } from "@/components/ui/panel-error-boundary";
import { Loading } from "@/components/ui/feedback";
import WorkspaceError from "@/app/(workspace)/error";
import PresentError from "@/app/present/error";
import { AudienceSlideContent } from "@/components/desk/audience";
import { createT } from "@/i18n/core/translate";
import type { Spec } from "@/i18n/messages/desk/spec";
import en from "@/i18n/messages/desk/en-US";
import { formatSynthesisCardMarkdown } from "@/components/desk/board-api";

describe("UI locale and durable data", () => {
  it("prefers protocol reasons over wire strings, codes and unknown diagnostics", async () => {
    const response = failure(
      409,
      "CONFLICT",
      "secret /private/file",
      undefined,
      "SOURCE_CHANGED",
    );
    const fault = decodeFault(
      response.status,
      await response.json(),
      response.headers,
    );
    expect(formatFault(fault, "en-US")).toContain("attachment");
    expect(formatFault(fault, "zh-CN")).toContain("附件");
    expect(fault.reason).toEqual("SOURCE_CHANGED");
    expect(
      localJson({ error: "private" }, 409).headers.get("X-OpenFOLIO-Reason"),
    ).toBe("CONFLICT");
    for (const unknown of [
      "secret /private/file",
      { message: "secret /private/file", code: "toString" },
    ]) {
      const f = decodeFault(
        502,
        { error: unknown },
        new Headers({ "X-OpenFOLIO-Reason": "__proto__" }),
      );
      expect(formatFault(f, "en-US")).toContain("502");
      expect(formatFault(f, "zh-CN")).not.toContain("secret");
    }
    expect(
      formatFault(decodeFault(409, { error: "该论文已在精读清单中" }), "en-US"),
    ).toContain("reading list");
  });

  it("reads pre-v014 cancellations but prefers structured state on new jobs", () => {
    expect(jobFailureReason({ lastError: "已取消" })).toBe("cancelled");
    expect(
      jobFailureReason({ lastError: "Cancelled", failureReason: "cancelled" }),
    ).toBe("cancelled");
    expect(
      jobFailureReason({ lastError: "已取消", failureReason: "other" }),
    ).toBe("other");
  });

  it("keeps a stable panel identifier when the display language changes", () => {
    const boundary = new PanelErrorBoundary({
      panelName: "Research desk",
      panelId: "desk",
      children: null,
    });
    boundary.state = { failed: true, retryCount: 0 };
    for (const locale of ["en-US", "zh-CN"] as const) {
      const html = renderLocalized(boundary.render(), locale);
      expect(html).toContain('data-panel-error-boundary="desk"');
      expect(html).toContain(locale === "en-US" ? "Retry loading" : "重试加载");
    }
  });

  it("renders localized recovery surfaces without exposing exception text", () => {
    for (const boundary of [WorkspaceError, PresentError]) {
      const element = createElement(boundary, {
        error: new Error("private"),
        reset: () => {},
      });
      const english = renderLocalized(element, "en-US");
      expect(english).not.toMatch(/private|\p{Script=Han}/u);
      expect(english).toContain("Retry");
      expect(renderLocalized(element)).toContain("重试");
    }
    expect(renderLocalized(createElement(Loading), "en-US")).toContain(
      "Loading",
    );
  });

  it("projects historical slide content and exports with only the new headings localized", () => {
    const node = {
      id: "outline",
      kind: "synthesis_card" as const,
      markdown: "原始摘录",
      citations: [{ paperId: "a", paperTitle: "文献", page: 3 }],
      x: 0,
      y: 0,
      width: 280,
    };
    const slide = { id: "outline", kind: "synthesis_card" as const, node };
    const body = renderLocalized(
      createElement(AudienceSlideContent, { slide }),
      "en-US",
    );
    expect(body).toContain("Section outline");
    expect(body).toContain("原始摘录");
    expect(body).toContain("p. 3");
    expect(formatSynthesisCardMarkdown(node, createT<Spec>("en-US", en))).toBe(
      "原始摘录\n\n### Sources\n- 文献 · p. 3",
    );
  });
});
