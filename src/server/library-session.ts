import { randomUUID } from "node:crypto";
import { failure } from "./http";

// Next can bundle route handlers separately. Share the lifetime of this
// process, just as repository() does, without opening a database.
const engine = globalThis as typeof globalThis & { librarySession?: string };
export const librarySession = (engine.librarySession ??= randomUUID());

export function checkLibraryRequest(request: Request) {
  // Same loopback policy as backup, plus the desktop shell's same-site guard.
  // Native clients can omit browser headers. The session prevents a stale
  // browser tab from writing to a different library after a port is reused.
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (
    !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
    (origin !== null && origin !== url.protocol + "//" + host) ||
    (site !== null && site !== "same-origin" && site !== "none") ||
    request.headers.get("X-Library-Session") !== librarySession
  ) {
    return failure(
      403,
      "INVALID_INPUT",
      "请在当前本机文库内操作，或刷新后重试",
      undefined,
      "LIBRARY_CHANGED",
    );
  }
}

export function checkLookup(request: Request) {
  if (
    request.headers.has("X-Library-Session") ||
    request.headers.has("X-Folio-Query")
  ) {
    return checkLibraryRequest(request);
  }
}

export function lookupQuery(request: Request) {
  const value = request.headers.get("X-Folio-Query");
  if (!value) return {};
  try {
    return { q: decodeURIComponent(value) };
  } catch {
    // Invalid encodings fail the existing search schema.
    return { q: null };
  }
}

// Local JSON clients predate browser sessions. Browser actions and any
// caller providing a binding must pass it before we consume a request body.
export function checkBrowserLibrary(request: Request) {
  return request.headers.has("sec-fetch-site") ||
    request.headers.has("origin") ||
    request.headers.has("X-Library-Session")
    ? checkLibraryRequest(request)
    : undefined;
}
