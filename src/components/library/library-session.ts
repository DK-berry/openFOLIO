import { z } from "zod";
import { paperCollectionList } from "@/shared";
import { libraryCriteria } from "@/shared/library-views";
import { libraryFetch, request } from "../api";

const LIBRARY_STATE_KEY = "openfolio:library-state";
// Every mount, reconnect or library change checks collections again. A HEAD
// sent before that check might still be answered by the previous engine.
let collectionsGeneration = 0;

export class LibrarySessionChanged extends Error {}

export async function loadLibraryCollections(path: string) {
  collectionsGeneration++;
  const response = await libraryFetch(path, { cache: "no-store" });
  // A reused port rejects the old document's session. Confirm the change
  // without a body or query before asking the library page to start afresh.
  if (response.status === 403) {
    const probe = await fetch("/api/collections", {
      method: "HEAD", cache: "no-store", redirect: "error",
    });
    const current = z.uuid().safeParse(probe.headers.get("X-Library-Session"));
    const owner = document.documentElement.dataset.librarySession;
    if (probe.ok && current.success && owner && owner !== current.data)
      throw new LibrarySessionChanged();
  }
  const scope = z.uuid().parse(response.headers.get("X-Library-Session"));
  // Failure to load groups need not prevent browsing the papers.
  const collections = response.ok
    ? paperCollectionList.parse(await response.json())
    : [];
  return { scope, collections };
}

// A route can stay mounted while the desktop engine on this port changes.
// Never replay a keyword or submit a view definition without a fresh check.
export async function scopedRequest<T>(
  scope: string,
  path: string,
  schema: z.ZodType<T>,
  method = "GET",
  data?: unknown,
) {
  const lookup = await privateLookup(scope, path, method);
  return request(lookup.path, schema, method, data, {
    headers: lookup.headers,
  });
}

// Keep search terms out of browser history, network URLs and engine access logs.
// The regular GET query remains available to local integrations.
export async function privateLookup(
  scope: string,
  path: string,
  method = "GET",
) {
  const url = new URL(path, window.location.origin);
  const query = url.searchParams.get("q");
  if (method !== "GET" || query) {
    let generation;
    do {
      generation = collectionsGeneration;
      const probe = await fetch("/api/collections", {
        method: "HEAD",
        cache: "no-store",
      });
      if (!probe.ok || probe.headers.get("X-Library-Session") !== scope) {
        throw new Error("文库已切换，请刷新后重试");
      }
    } while (generation !== collectionsGeneration);
  }
  const headers: Record<string, string> = { "X-Library-Session": scope };
  if (query) {
    headers["X-Folio-Query"] = encodeURIComponent(query);
    url.searchParams.delete("q");
  }
  return { path: url.pathname + url.search, headers };
}

const fields = libraryCriteria.shape;
const libraryState = z.object({
  collectionFilter: fields.collectionFilter.catch(""),
  statusFilter: fields.statusFilter.catch("all"),
  directionFilter: fields.directionFilter.catch(""),
  importanceFilter: fields.importanceFilter.catch("all"),
  yearFilter: fields.yearFilter.catch("all"),
  pdfFilter: fields.pdfFilter.catch("all"),
  sortField: fields.sortField.catch("saved"),
  sortDir: fields.sortDir.catch("desc"),
  query: z
    .string()
    .max(200)
    .regex(/^[^\uD800-\uDFFF]*$/u)
    .catch(""),
});

export type LibraryState = z.infer<typeof libraryState>;

export function readLibraryState(scope: string): LibraryState {
  try {
    const raw = window.sessionStorage.getItem(LIBRARY_STATE_KEY);
    const saved = raw && JSON.parse(raw);
    // Legacy snapshots have no verifiable owner.
    if (saved?.scope === scope) return libraryState.parse(saved);
  } catch {
    // Missing, corrupt or blocked storage must not prevent browsing.
  }
  return libraryState.parse({});
}

export function saveLibraryState(scope: string, state: LibraryState) {
  try {
    window.sessionStorage.setItem(
      LIBRARY_STATE_KEY,
      JSON.stringify({ scope, ...state }),
    );
  } catch {
    // Session storage is optional.
  }
}
