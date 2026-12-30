import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveReaderBackTarget } from "@/components/reader/reader-utils";
import { leaveWorkspace, returnHref } from "@/components/reader/return-point";

const origin = "http://localhost:18500";
const session = "d449ab97-a630-420a-9fe6-c90d392357a2";
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["zh-CN", "今日", "返回今日", "返回学术热点"],
  ["en-US", "Today", "Back to Today", "Back to Pulse"],
] as const)("Today reader return in %s", (locale, label, title, pulse) => {
  it("preserves a validated Today query and same-origin referrer", () => {
    const href = "/pulse/today?day=2026-10-03&source=hand";
    expect(resolveReaderBackTarget(href, null, null, locale)).toEqual({ href, label, title });
    expect(resolveReaderBackTarget(null, origin + href, origin, locale)).toEqual({ href, label, title });
    expect(resolveReaderBackTarget(null, "https://example.org" + href, origin, locale).href).toBe(
      "/library",
    );
    expect(resolveReaderBackTarget("//example.org" + href, null, origin, locale).href).toBe("/library");
  });
  it("keeps other Pulse paths unchanged", () => {
    for (const href of ["/pulse", "/pulse?from=today", "/pulse/todays", "/pulse/today/other"])
      expect(resolveReaderBackTarget(href, null, null, locale)).toMatchObject({ href, title: pulse });
  });
  it("records a same-tab desk trip only for the current library and paper", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => storage.get(k),
      setItem: (k: string, v: string) => storage.set(k, v),
    });
    vi.stubGlobal("location", new URL("/pulse/today?filter=items", origin));
    leaveWorkspace(session, "paper", true);
    expect(returnHref("another", "paper")).toBeNull();
    expect(returnHref(session, "other")).toBeNull();
    expect(resolveReaderBackTarget(returnHref(session, "paper"), null, null, locale)).toEqual({
      href: "/pulse/today",
      label,
      title,
    });
    expect([...storage.values()].join("")).not.toContain("filter");
  });
});
