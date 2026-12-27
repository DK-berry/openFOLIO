import { afterEach, expect, it, vi } from "vitest";
import { privateLookup, readLibraryState, saveLibraryState } from "@/components/library/library-session";

afterEach(() => vi.unstubAllGlobals());

function session() {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    },
  });
  return entries;
}

it("keeps one tab snapshot and restores it only for its owner", () => {
  const entries = session();
  const defaults = readLibraryState("first");
  const filters = {
    ...defaults,
    query: " 岩层 🧭 ",
    yearFilter: "2000",
    importanceFilter: 2,
    pdfFilter: "ready",
    statusFilter: "reading",
    sortField: "title",
    sortDir: "asc",
    directionFilter: "sample-direction",
    collectionFilter: "sample-group",
  } as const;
  saveLibraryState("first", filters);
  expect(readLibraryState("first")).toEqual(filters);
  expect(readLibraryState("second")).toEqual(defaults);
  saveLibraryState("second", defaults);
  expect(entries.size).toBe(1);
  expect(readLibraryState("first")).toEqual(defaults);
});

it("a broken filter cannot discard a valid selective query", () => {
  const entries = session();
  const defaults = readLibraryState("first");
  entries.set(
    "openfolio:library-state",
    JSON.stringify({
      scope: "first",
      query: "Quartz",
      sortField: "invalid",
      importanceFilter: -1,
      statusFilter: "invalid",
      yearFilter: "invalid",
      pdfFilter: [],
      directionFilter: {},
    }),
  );
  expect(readLibraryState("first")).toEqual({ ...defaults, query: "Quartz" });
});

it("rejects malformed and oversized queries without truncating valid Unicode", () => {
  const entries = session();
  for (const query of [42, {}, "x".repeat(201), "\ud800"]) {
    entries.set("openfolio:library-state", JSON.stringify({ scope: "first", query }));
    expect(readLibraryState("first").query).toBe("");
  }
});

it.each([
  ["en", "en-US", "The library has changed. Refresh and try again."],
  ["zh-CN", "zh-CN", "文库已切换，请刷新后重试"],
])("rejects private lookups in the page locale (%s) before sending the query", async (lang, locale, message) => {
  vi.stubGlobal("document", { documentElement: { lang, dataset: { locale } } });
  vi.stubGlobal("window", { location: { origin: "http://localhost" } });
  const fetch = vi.fn().mockResolvedValue(
    new Response(null, { headers: { "X-Library-Session": "other" } }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(privateLookup("initial", "/api/papers?q=private")).rejects.toThrow(message);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/collections", expect.objectContaining({ method: "HEAD" }));
});
