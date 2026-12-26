import { afterEach, expect, it, vi } from "vitest";
import { readLibraryState, saveLibraryState } from "@/components/library/library-session";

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
