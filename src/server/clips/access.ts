import { createHmac } from "node:crypto";
import { checkLibraryRequest, librarySession } from "@/server/library-session";
import { failure } from "@/server/http";

function imageKey(paperId: string, id: string) {
  return createHmac("sha256", librarySession)
    .update(`${paperId}/${id}`)
    .digest("base64url");
}

// <img> cannot set a custom header. Grant access to this one image for the
// lifetime of this library session without putting the reusable session in a URL.
export function clipImageUrl(paperId: string, id: string) {
  return `/api/papers/${encodeURIComponent(paperId)}/highlights/${encodeURIComponent(id)}/image?key=${imageKey(paperId, id)}`;
}

// Existing reader markdown has bare URLs. Only allow those as same-origin
// images after the current engine has served the paper to a bound reader.
const runtime = globalThis as typeof globalThis & { clipReaders?: Set<string> };
const readers = runtime.clipReaders ??= new Set<string>();
export function authorizeClipReader(request: Request, paperId: string) {
  if (checkLibraryRequest(request)) return false;
  readers.add(paperId);
  return true;
}

export function checkClipRequest(request: Request, paperId: string, id: string) {
  const key = new URL(request.url).searchParams.get("key");
  if (key !== null && key !== imageKey(paperId, id))
    return failure(403, "INVALID_INPUT", "剪藏链接已失效，请刷新后重试");
  const headers = new Headers(request.headers);
  if (!headers.has("X-Library-Session") && (
    key !== null || (
      headers.get("sec-fetch-site") === "same-origin" &&
      headers.get("sec-fetch-dest") === "image" &&
      readers.has(paperId)
    )
  )) headers.set("X-Library-Session", librarySession);
  return checkLibraryRequest(new Request(request.url, { headers }));
}
