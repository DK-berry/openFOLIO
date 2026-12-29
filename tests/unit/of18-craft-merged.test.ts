import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  computeSelectionPopoverPlacement,
  selectionBounds,
} from "@/components/reader/selection-popover";
import {
  computeMagneticRipples,
  projectDragGap,
} from "@/components/ui-craft/magnetic-sortable-math";

it("shares global craft tokens with the interaction modules and keeps standalone fallbacks", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const dir = "src/components/ui-craft";
  const used = new Set<string>();
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".css"))) {
    const moduleCss = readFileSync(`${dir}/${file}`, "utf8");
    for (const [call, name] of moduleCss.matchAll(/var\(\s*(--folio-[\w-]+)\s*[,)]/g)) {
      expect(call, file).toMatch(/,$/);
      expect(css, file).toContain(`${name}:`);
      used.add(name);
    }
  }
  expect(used).toContain("--folio-radius-chip");
  expect(used).toContain("--folio-ease-strong-out");
  expect(used).toContain("--folio-duration-fast");
});

describe("selection toolbar geometry", () => {
  const page = { left: 100, top: 0, width: 720, height: 1000 };
  const pane = { left: 0, top: 0, right: 900, bottom: 800 };

  it.each([434.42, 464.33])("fits a measured %d px toolbar against both page edges", (width) => {
    for (const x of [0, 0.98]) {
      const position = computeSelectionPopoverPlacement({
        rects: [{ x, y: 0.25, width: 0.02, height: 0.025 }],
        pageWidth: page.width,
        pageHeight: page.height,
        pageRectInViewport: page,
        paneRectInViewport: pane,
        halfWidth: width / 2,
      });
      const edge = x === 0 ? position.leftPx : page.width - position.leftPx;
      expect(edge - width / 2).toBeCloseTo(12);
      expect(Math.abs(position.caretOffsetPx)).toBeLessThanOrEqual(width / 2 - 22);
    }
  });

  it("uses the visible slice of a zoomed page and flips for a wrapped row", () => {
    const zoomed = { ...page, left: -300 };
    const narrow = { ...pane, right: 354 };
    expect(selectionBounds(zoomed, narrow)).toEqual({ left: 312, maxWidth: 330 });
    const position = computeSelectionPopoverPlacement({
      rects: [{ x: 0.8, y: 0.07, width: 0.1, height: 0.02 }],
      pageWidth: page.width,
      pageHeight: page.height,
      pageRectInViewport: zoomed,
      paneRectInViewport: narrow,
      halfWidth: 165,
      toolbarHeight: 73,
    });
    expect(position.leftPx).toBe(477);
    expect(position.above).toBe(false);
  });
});

describe("drag preview", () => {
  const boxes = [
    { top: 0, bottom: 156 },
    { top: 156, bottom: 240 },
    { top: 240, bottom: 350 },
    { top: 350, bottom: 505 },
  ];
  it.each([[0, 3], [3, 1], [0, 4], [2, 0]])(
    "keeps an unobstructed line and a compact origin for row %i at slot %i",
    (source, slot) => {
      const ripples = computeMagneticRipples(boxes.length, source, slot);
      for (const delta of [-900, 900]) {
        const preview = projectDragGap(boxes, source, slot, delta)!;
        const lifted = boxes[source]!;
        expect(preview.originHeight).toBeLessThanOrEqual(20);
        expect(lifted.top + preview.lift - preview.lineTop).toBeGreaterThanOrEqual(7);
        for (const [index, ripple] of ripples) {
          const row = boxes[index]!;
          for (const shift of [0, ripple.shiftPx]) {
            const offset = preview.offsetFor(index) + shift;
            if (index < slot) {
              expect(row.bottom + offset).toBeLessThan(preview.lineTop);
            } else {
              expect(row.top + offset).toBeGreaterThan(lifted.bottom + preview.lift);
            }
          }
        }
      }
    },
  );

  it("leaves the source in place for both adjacent no-op slots", () => {
    expect(projectDragGap(boxes, 1, 1, -1)).toBeNull();
    expect(projectDragGap(boxes, 1, 2, 1)).toBeNull();
  });
});
