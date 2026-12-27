import { describe, expect, it, vi } from "vitest";
import {
  extractCitationHintFromText,
  fetchCitationGlance,
} from "@/components/reader/companion-api";
import { computeSelectionPopoverPlacement } from "@/components/reader/selection-popover";

describe("PDF reader click targets", () => {
  it("matches a reference split by PDF font changes without activating adjacent prose", () => {
    const click = (start: number, end: number) => start === 0 && end === 2;
    expect(
      extractCitationHintFromText("12", click, { before: "Source [", after: "]." }),
    ).toEqual({ citationText: "[12]" });
    expect(
      extractCitationHintFromText("is", click, { before: "[12] ", after: " cited" }),
    ).toBeNull();
    expect(
      extractCitationHintFromText("ab", click, { before: "10.1234/", after: "cd" }),
    ).toEqual({ citationText: "10.1234/abcd", doi: "10.1234/abcd" });
  });

  it("opens only the clicked citation within a multi-reference PDF.js span", () => {
    const line = "See   [12] and [34] in 10.1234/research";
    function click(word: string) {
      const offset = line.indexOf(word);
      return extractCitationHintFromText(line, (start, end) => start <= offset && offset < end);
    }
    expect(click("See")).toBeNull();
    expect(click("and")).toBeNull();
    expect(click("12")).toEqual({ citationText: "[12]" });
    expect(click("34")).toEqual({ citationText: "[34]" });
    expect(click("research")?.doi).toBe("10.1234/research");
  });

  it("does not offer external search as if a failed library lookup were a miss", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 409 }));
    try {
      await expect(
        fetchCitationGlance({ sourcePaperId: "source", citationText: "[1]" }),
      ).rejects.toThrow("glance_unavailable");
    } finally {
      fetch.mockRestore();
    }
  });

  it.each([
    [0.1, false],
    [0.7, true],
  ] as const)(
    "keeps the expanded quick explanation inside the visible PDF pane at y=%s",
    (y, above) => {
      const placement = computeSelectionPopoverPlacement({
        rects: [{ x: 0.4, y, width: 0.2, height: 0.03 }],
        pageWidth: 600,
        pageHeight: 800,
        pageRectInViewport: { left: 0, top: 100, width: 600, height: 800 },
        paneRectInViewport: { left: 0, top: 100, right: 600, bottom: 740 },
        expanded: true,
      });
      expect(placement.above).toBe(above);
      expect(placement.maxHeightPx).toBeGreaterThan(240);
      const space = above ? placement.topPx : 640 - placement.topPx;
      expect(placement.maxHeightPx).toBeLessThan(space);
    },
  );
});
