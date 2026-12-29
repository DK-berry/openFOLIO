import { FEED_PERSPECTIVES, type FeedPerspective } from "./feed-i18n";

export type FeedPosition = { item: string; view: FeedPerspective; slide: number };
export type FeedContext = {
  source: "radar" | "library";
  filter: "all" | "visual";
  position?: FeedPosition;
};

const storageKey = "openfolio:triage-position";

// The URL owns this history entry. The tab copy only fills a matching reader
// return point, never a fresh visit to the inbox or a different library.
export function parseFeedContext(params: URLSearchParams): FeedContext {
  const source = params.get("source") === "library" ? "library" : "radar";
  const filter = source === "library" && params.get("filter") === "visual" ? "visual" : "all";
  const item = params.get("item");
  if (!item || item.length > 132 || item.startsWith("lib:") !== (source === "library"))
    return { source, filter };
  const view = FEED_PERSPECTIVES.find((v) => v === params.get("view")) ?? "overview";
  const index = Number(params.get("slide"));
  const slide = Number.isSafeInteger(index) && index >= 0 && view !== "overview" && view !== "inspiration"
    ? index : 0;
  return { source, filter, position: { item, view, slide } };
}

export function readFeedContext(session: string, returnItem?: string) {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("source") && !params.has("item") && returnItem) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (saved?.session === session && typeof saved.params === "string") {
        const context = parseFeedContext(new URLSearchParams(saved.params));
        if (context.position?.item === returnItem) return context;
      }
    } catch {
      // Storage is optional.
    }
  }
  return parseFeedContext(params);
}

export function feedParams({ source, filter, position }: FeedContext) {
  const params = new URLSearchParams({ source });
  if (source === "library" && filter === "visual") params.set("filter", filter);
  if (position) {
    params.set("item", position.item);
    params.set("view", position.view);
    params.set("slide", String(position.slide));
  }
  return params;
}

export function rememberFeed(session: string, context: FeedContext, keepBareUrl = false) {
  if (window.location.pathname !== "/triage") return;
  const params = feedParams(context);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ session, params: params.toString() }));
  } catch {
    // Browser back still works with the URL alone.
  }
  const url = new URL(window.location.href);
  if (keepBareUrl && !url.searchParams.has("source")) return;
  for (const key of ["source", "filter", "item", "view", "slide"]) {
    const value = params.get(key);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  if (url.href !== window.location.href) window.history.replaceState(null, "", url);
}
