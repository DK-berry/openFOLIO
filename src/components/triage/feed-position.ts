import { FEED_PERSPECTIVES, type FeedPerspective } from "./feed-i18n";

export type FeedPosition = { item: string; view: FeedPerspective; slide: number };
export type FeedContext = {
  source: "radar" | "library";
  filter: "all" | "visual";
  position?: FeedPosition;
};

const storageKey = "openfolio:triage-position";
const todayKey = "openfolio:today-entries";

type Snapshot = { todayState?: string; libraryState?: string; radarState?: string };
type FeedEntry = Snapshot & { token: string; session: string; params: string };

function feedEntries(): FeedEntry[] {
  const entries = JSON.parse(sessionStorage.getItem(todayKey) ?? "[]");
  return Array.isArray(entries) ? entries : [];
}

// The reader return point is consumed once. A reload of the resulting
// history entry can still restore its filters, even after another visit.
// Only an opaque token goes into browser history, never the search text.
export function readFeedEntry(session: string, entryKey?: string) {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = window.history.state?.folioToday;
    if (typeof token !== "string") return;
    const context = parseFeedContext(params);
    const position = context.position;
    const today = params.get("from") === "today";
    // Next may render a new server navigation before window.history
    // changes. Do not carry a departing link's filters into the sidebar.
    if (entryKey && entryKey !== JSON.stringify([
      today, ...["source", "filter", "item", "view", "slide"].map((key) => params.get(key)),
    ])) return;
    if (params.has("item") && !position) return;
    const entry = feedEntries().find((row) => row?.token === token && row.session === session);
    if (!entry || entry.params !== feedParams(context).toString()) return;
    const snapshot = today ? entry.todayState : context.source === "library" ? entry.libraryState : entry.radarState;
    if (!snapshot) return;
    const saved = JSON.parse(snapshot);
    if (saved.session !== session || (saved.mode !== "list" && saved.mode !== "swipe")) return;
    return {
      context: { ...context, todayState: entry.todayState, libraryState: entry.libraryState, radarState: entry.radarState },
      origin: position && {
        item: position.item, mode: saved.mode as "list" | "swipe", detail: saved.detail === true,
        page: Number.isSafeInteger(saved.page) && saved.page >= 0 && saved.page <= 500 ? Number(saved.page) : 0,
        top: 0, body: 0,
      },
    };
  } catch {
    // Unavailable tab storage or an obsolete entry leaves the link in charge.
  }
}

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

export function readFeedContext(session: string, returnItem?: string): FeedContext & Snapshot {
  const params = new URLSearchParams(window.location.search);
  const link = parseFeedContext(params);
  const explicit = params.has("source") || params.has("item") || params.has("from");
  if (returnItem && (!explicit || link.position?.item === returnItem)) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (saved?.session === session && typeof saved.params === "string") {
        const context = parseFeedContext(new URLSearchParams(saved.params));
        if (context.position?.item === returnItem) {
          const result = explicit ? link : context;
          if (result.source === "library" && typeof saved.libraryState === "string" &&
              (!explicit || (params.get("from") !== "today" && saved.params === feedParams(link).toString())))
            return { ...result, libraryState: saved.libraryState };
          if (result.source === "radar" && typeof saved.radarState === "string" &&
              (!explicit || (params.get("from") !== "today" && saved.params === feedParams(link).toString())))
            return { ...result, radarState: saved.radarState };
          if ((!explicit || (params.get("from") === "today" && saved.params === feedParams(link).toString())) &&
              typeof saved.todayState === "string")
            return { ...result, todayState: saved.todayState };
          return result;
        }
      }
    } catch {
      // Storage is optional.
    }
  }
  return link;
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

export function rememberFeed(
  session: string,
  context: FeedContext,
  { keepBareUrl, fromToday, todayState, libraryState, radarState }: Snapshot & {
    keepBareUrl?: boolean;
    fromToday?: boolean;
  } = {},
) {
  if (window.location.pathname !== "/triage") return;
  const params = feedParams(context);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ session, params: params.toString(), todayState, libraryState, radarState }));
  } catch {
    // Browser back still works with the URL alone.
  }
  const url = new URL(window.location.href);
  if (fromToday) url.searchParams.set("from", "today");
  if (keepBareUrl && !url.searchParams.has("source") && !url.searchParams.has("item")) return;
  for (const key of ["source", "filter", "item", "view", "slide"]) {
    const value = params.get(key);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  let token: string | undefined;
  // Finishing a queue or filtering away its last paper only drops the
  // position. Keep private filters on this entry even without an item.
  if (fromToday ? todayState : context.source === "library" ? libraryState : radarState) {
    try {
      const current = window.history.state?.folioToday;
      token = typeof current === "string" ? current : crypto.randomUUID();
      const entries = feedEntries().filter((row) => row?.token !== token);
      entries.push({ token, session, params: params.toString(), todayState, libraryState, radarState });
      sessionStorage.setItem(todayKey, JSON.stringify(entries.slice(-20)));
    } catch {
      token = undefined;
    }
  }
  if (url.href !== window.location.href) {
    window.history.replaceState(token ? { folioToday: token } : null, "", url);
  } else if (token && window.history.state?.folioToday !== token) {
    window.history.replaceState({ ...window.history.state, folioToday: token }, "");
  }
}
