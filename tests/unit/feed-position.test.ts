import { describe, expect, it, vi } from "vitest";
import { feedParams, parseFeedContext, readFeedContext, rememberFeed, type FeedContext } from "@/components/triage/feed-position";

describe("feed history", () => {
  const entry: FeedContext = {
    source: "library", filter: "visual",
    position: { item: "lib:non-first", view: "model", slide: 1 },
  };

  it("round-trips both feeds and rejects mismatched items and invalid slides", () => {
    expect(parseFeedContext(feedParams(entry))).toEqual(entry);
    const params = feedParams(entry);
    params.set("source", "radar");
    expect(parseFeedContext(params)).toEqual({ source: "radar", filter: "all" });
    params.set("item", "elsewhere");
    params.set("slide", "-2");
    expect(parseFeedContext(params).position).toEqual({ item: "elsewhere", view: "model", slide: 0 });
    params.set("view", "missing");
    expect(parseFeedContext(params).position?.view).toBe("overview");
  });

  it("replaces the current entry, preserves unrelated parameters and scopes tab fallback to the return trip", () => {
    const location = new URL("https://example.org/triage?other=1#top");
    const replaceState = vi.fn();
    const data = new Map<string, string>();
    vi.stubGlobal("window", { location, history: { replaceState } });
    vi.stubGlobal("sessionStorage", { getItem: data.get.bind(data), setItem: data.set.bind(data) });
    try {
      rememberFeed("local", entry);
      expect(replaceState).toHaveBeenCalledTimes(1);
      const target = replaceState.mock.calls[0][2] as URL;
      expect(target.searchParams.get("other")).toBe("1");
      expect(target.hash).toBe("#top");
      expect(target.href).not.toContain("local");
      expect(parseFeedContext(target.searchParams)).toEqual(entry);
      expect(readFeedContext("local")).toEqual({ source: "radar", filter: "all" });
      expect(readFeedContext("local", "lib:non-first")).toEqual(entry);
      expect(readFeedContext("other", "lib:non-first").position).toBeUndefined();
      location.search = "source=radar";
      expect(readFeedContext("local", "lib:non-first").position).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
