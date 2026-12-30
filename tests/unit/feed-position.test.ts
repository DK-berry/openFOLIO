import { describe, expect, it, vi } from "vitest";
import { feedParams, parseFeedContext, readFeedContext, readFeedEntry, rememberFeed, type FeedContext } from "@/components/triage/feed-position";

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

  it("restores a Today snapshot only on the matching return, never via the URL", () => {
    const location = new URL("https://example.org/triage?from=today#top");
    const replaceState = vi.fn();
    const data = new Map<string, string>();
    vi.stubGlobal("window", { location, history: { replaceState } });
    vi.stubGlobal("sessionStorage", { getItem: data.get.bind(data), setItem: data.set.bind(data) });
    try {
      const todayState = JSON.stringify({ query: "field research" });
      rememberFeed("local", entry, { fromToday: true, todayState });
      const target = replaceState.mock.calls[0][2] as URL;
      expect(target.searchParams.get("from")).toBe("today");
      expect(target.href).not.toContain("field");
      expect(readFeedContext("local", "lib:non-first")).toEqual({ source: "radar", filter: "all" });
      location.search = target.search;
      expect(readFeedContext("local", "lib:non-first")).toEqual({ ...entry, todayState });
      expect(readFeedContext("local")).toEqual(entry);
      expect(readFeedContext("other", "lib:non-first")).toEqual(entry);
      location.search = "?source=radar&item=newer";
      expect(readFeedContext("local", "lib:non-first").position?.item).toBe("newer");
      location.search = "";
      expect(readFeedContext("local", "lib:non-first")).toEqual({ ...entry, todayState });
      expect(readFeedContext("local", "lib:different").todayState).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scopes reloads to the exact Today history entry, library and link", () => {
    const location = new URL("https://example.org/triage?from=today");
    const history = {
      state: {} as object,
      replaceState(state: object, _title: string, url?: URL) {
        this.state = state;
        if (url) location.href = url.href;
      },
    };
    const data = new Map<string, string>();
    vi.stubGlobal("window", { location, history });
    vi.stubGlobal("sessionStorage", { getItem: data.get.bind(data), setItem: data.set.bind(data) });
    try {
      const snapshot = (query: string) => JSON.stringify({
        session: "local", mode: "swipe", query, page: 2, detail: true, status: "saved",
      });
      const todayState = snapshot("private field notes");
      rememberFeed("local", entry, { fromToday: true, todayState });
      expect(location.href).not.toContain("private");
      expect(JSON.stringify(history.state)).not.toContain("private");
      const first = history.state;
      expect(readFeedEntry("local")?.origin).toMatchObject({ item: entry.position?.item, page: 2, detail: true });
      expect(readFeedEntry("local", JSON.stringify([false, null, null, null, null, null]))).toBeUndefined();
      expect(readFeedEntry("local")?.context).toEqual({ ...entry, todayState });
      expect(readFeedEntry("another")).toBeUndefined();
      history.state = {};
      expect(readFeedEntry("local")).toBeUndefined();
      rememberFeed("local", entry, { fromToday: true, todayState: snapshot("") });
      expect(readFeedEntry("local")?.context.todayState).toBe(snapshot(""));
      history.state = first;
      expect(readFeedEntry("local")?.context.todayState).toBe(todayState);
      const radar = { source: "radar", filter: "all" } as const;
      rememberFeed("local", radar, { fromToday: true, todayState });
      expect(readFeedEntry("local")?.origin).toBeUndefined();
      expect(readFeedEntry("local")?.context.todayState).toBe(todayState);
      expect(location.search).toBe("?from=today&source=radar");
      expect(readFeedEntry("other")).toBeUndefined();
      rememberFeed("local", entry, { fromToday: true, todayState });
      location.searchParams.set("slide", "0");
      expect(readFeedEntry("local")).toBeUndefined();
      expect(readFeedContext("local", entry.position?.item).todayState).toBeUndefined();
      location.search = "from=today";
      expect(readFeedEntry("local")).toBeUndefined();
      data.clear();
      expect(readFeedEntry("local")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps private library filters without an item, isolated by tab entry, source and session", () => {
    const location = new URL("https://example.org/triage");
    const history = {
      state: {} as object,
      replaceState(state: object, _title: string, url?: URL) {
        this.state = state;
        if (url) location.href = url.href;
      },
    };
    const data = new Map<string, string>();
    vi.stubGlobal("window", { location, history });
    vi.stubGlobal("sessionStorage", { getItem: data.get.bind(data), setItem: data.set.bind(data) });
    try {
      const libraryState = JSON.stringify({ session: "local", mode: "list", query: "private word", detached: true });
      rememberFeed("local", entry, { libraryState });
      expect(readFeedContext("local", entry.position?.item)).toEqual({ ...entry, libraryState });
      const first = history.state;
      const empty = { source: "library", filter: "visual" } as const;
      rememberFeed("local", empty, { libraryState });
      expect(history.state).toEqual(first);
      expect(location.search).toBe("?source=library&filter=visual");
      expect(JSON.stringify(first)).not.toContain("private");
      expect(readFeedEntry("local")?.context).toEqual({ ...empty, libraryState });
      expect(readFeedEntry("local")?.origin).toBeUndefined();
      expect(readFeedEntry("other")).toBeUndefined();
      location.searchParams.set("from", "today");
      expect(readFeedEntry("local")).toBeUndefined();
      location.searchParams.delete("from");
      location.searchParams.set("source", "radar");
      expect(readFeedEntry("local")).toBeUndefined();
      for (let i = 0; i < 20; i++) {
        history.state = {};
        rememberFeed("local", empty, { fromToday: true, todayState: libraryState });
        expect(readFeedEntry("local")?.context.todayState).toBe(libraryState);
      }
      history.state = first;
      location.searchParams.delete("from");
      expect(readFeedEntry("local")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
