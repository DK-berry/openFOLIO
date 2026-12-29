import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadingClock, StableLabel } from "@/components/ui/timing";
import { middleEllipsis, movingToPanel, overflows, placePanel } from "@/components/ui/geometry";
import { SmartTruncate } from "@/components/ui/tooltip";

describe("loading feedback", () => {
  afterEach(() => vi.useRealTimers());

  it("suppresses a completed request at 299 ms and cleans up on unmount", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const update = loadingClock(emit);
    update(true);
    vi.advanceTimersByTime(299);
    update(false);
    vi.advanceTimersByTime(1000);
    const dispose = update(true);
    dispose();
    vi.runAllTimers();
    expect(emit).not.toHaveBeenCalled();
  });

  it("appears at 300 ms, then stays visible at least 500 ms even across retries", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const update = loadingClock(emit);
    update(true);
    vi.advanceTimersByTime(300);
    expect(emit.mock.calls).toEqual([[true]]);
    update(false);
    vi.advanceTimersByTime(250);
    update(true);
    vi.advanceTimersByTime(200);
    update(false);
    vi.advanceTimersByTime(49);
    expect(emit.mock.calls).toEqual([[true]]);
    vi.advanceTimersByTime(1);
    expect(emit.mock.calls).toEqual([[true], [false]]);
  });

  it("does not impose another half second on a long request", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const update = loadingClock(emit);
    update(true);
    vi.advanceTimersByTime(1500);
    update(false);
    vi.advanceTimersByTime(0);
    expect(emit.mock.calls).toEqual([[true], [false]]);
  });
});

describe("text geometry and stable controls", () => {
  it("shows no tooltip for an exact fit, catches both ellipses and clamped lines", () => {
    const box = { clientWidth: 100, scrollWidth: 100, clientHeight: 44, scrollHeight: 44 };
    expect(overflows(box)).toBe(false);
    expect(overflows({ ...box, scrollWidth: 101 })).toBe(true);
    expect(overflows({ ...box, scrollHeight: 65 })).toBe(true);
    const html = renderToStaticMarkup(createElement(SmartTruncate, { text: "Unclipped title" }));
    expect(html).not.toMatch(/title=|role="tooltip"/);
  });

  it.each([
    ["paper-2026-revision-v11.pdf", "paper", "11.pdf"],
    ["arXiv:2605.12345v4", "arXiv", "v4"],
    ["10.1000/long-study.9842", "10.", "9842"],
  ])("retains both ends of %s within its measured budget", (text, first, last) => {
    const output = middleEllipsis(text, (s) => s.length <= 15);
    expect(output.length).toBe(15);
    expect(output.startsWith(first)).toBe(true);
    expect(output.endsWith(last)).toBe(true);
    expect(output).toContain("…");
  });

  it("handles narrow bounds and graphemes without breaking composed characters", () => {
    expect(middleEllipsis("实验.pdf", () => true)).toBe("实验.pdf");
    expect(middleEllipsis("abcdef", () => false)).toBe("…");
    const splitter = new Intl.Segmenter();
    const clipped = middleEllipsis("é🇫🇷-long-file.pdf", (s) => Array.from(splitter.segment(s)).length <= 7);
    expect(clipped).toBe("é🇫🇷….pdf");
  });

  it("reserves the same two labels in both loading states with one spoken name", () => {
    const markup = (props: Parameters<typeof StableLabel>[0]) =>
      renderToStaticMarkup(createElement(StableLabel, props));
    for (const [a, b] of [["Search", "Searching…"], ["检索", "检索中…"]]) {
      for (const html of [markup({ children: a, alternate: b }), markup({ children: b, alternate: a })]) {
        expect(html).toContain('aria-hidden="true" data-width-label="' + a + '"');
        expect(html).toContain('aria-hidden="true" data-width-label="' + b + '"');
        expect(html.match(/<span>[^<]+<\/span>/g)).toHaveLength(1);
      }
    }
  });
});

describe("floating surfaces", () => {
  const viewport = { top: 52, left: 0, right: 800, bottom: 544 };
  const anchor = { top: 482, left: 754, right: 785, bottom: 512 };

  it("flips above a bottom bar before shifting left", () => {
    expect(placePanel(anchor, { width: 250, height: 180 }, viewport)).toMatchObject({
      side: "top", left: 534, top: 296, maxWidth: 768,
    });
  });

  it("clamps oversized content within the usable rectangle and respects visual offsets", () => {
    const result = placePanel(
      { left: 2, right: 22, top: 32, bottom: 52 },
      { width: 999, height: 900 }, { ...viewport, left: 10 }, "top", "end",
    );
    expect(result).toEqual({ side: "bottom", left: 26, top: 68, maxWidth: 758, maxHeight: 460 });
  });

  it("accepts diagonal intent to either facing edge and rejects sibling drift", () => {
    const panel = { top: 40, bottom: 200, left: 160, right: 360 };
    expect(movingToPanel({ x: 100, y: 80 }, { x: 130, y: 120 }, panel)).toBe(true);
    expect(movingToPanel({ x: 420, y: 80 }, { x: 390, y: 120 }, panel)).toBe(true);
    expect(movingToPanel({ x: 220, y: 10 }, { x: 250, y: 25 }, panel)).toBe(true);
    expect(movingToPanel({ x: 100, y: 80 }, { x: 104, y: 120 }, panel)).toBe(false);
    expect(movingToPanel({ x: 100, y: 80 }, { x: 98, y: 80 }, panel)).toBe(false);
    expect(movingToPanel({ x: 100, y: 80 }, { x: 100, y: 80 }, panel)).toBe(false);
  });
});
