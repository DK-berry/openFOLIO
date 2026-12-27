import { checkLibraryRequest } from "@/server/library-session";
import { localDecision, reasonHeaders } from "@/server/http";
import { endpoint } from "@/server/v7-http";
import { publicJson } from "./public-text";

export function localJson(value: unknown, status = 200) {
  return new Response(publicJson(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(status >= 400
        ? reasonHeaders(
            status === 409
              ? "CONFLICT"
              : status === 404
                ? "NOT_FOUND"
                : status >= 500
                  ? "INTERNAL_ERROR"
                  : "INVALID_INPUT",
          )
        : {}),
    },
  });
}

// These endpoints have no pre-session legacy clients. Check the binding before
// even resolving the repository, including for previews and exports.
export async function localEndpoint(
  request: Request,
  work: Parameters<typeof endpoint>[0],
  status = 200,
) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  return endpoint(async (repo) => {
    localDecision(request);
    const result = await work(repo);
    if (result === undefined || result instanceof Response) return result;
    return localJson(result, status);
  });
}
