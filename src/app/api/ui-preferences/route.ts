import { body, failure, InvalidInput, localDecision } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import {
  patchClientPreferences,
  readClientPreferences,
} from "@/server/ui-preferences";
import {
  clientPrefsPatchSchema,
  formatThemeCookie,
} from "@/shared/client-prefs";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function failed(error: unknown) {
  if (error instanceof InvalidInput) {
    const code =
      error.status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INVALID_INPUT";
    return failure(
      error.status,
      code,
      "Unable to save UI preferences.",
      undefined,
      error.reason ?? (error.status === 403 ? "FORBIDDEN_LOCAL" : code),
    );
  }
  return failure(
    503,
    "INTERNAL_ERROR",
    "Unable to save UI preferences.",
    undefined,
    "INTERNAL_ERROR",
  );
}

export async function GET(request: Request) {
  const rejected = checkLibraryRequest(request);
  if (rejected) return rejected;
  try {
    localDecision(request);
    return Response.json(
      { version: 1, prefs: readClientPreferences() },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return failed(error);
  }
}

export async function PATCH(request: Request) {
  const rejected = checkLibraryRequest(request);
  if (rejected) return rejected;
  try {
    localDecision(request);
    const patch = await body(request, clientPrefsPatchSchema, 2048);
    const prefs = patchClientPreferences(patch);
    const response = Response.json(
      { version: 1, prefs },
      { headers: NO_STORE_HEADERS },
    );
    if (patch.theme) {
      response.headers.set(
        "Set-Cookie",
        formatThemeCookie(patch.theme, {
          secure: request.url.startsWith("https:"),
        }),
      );
    }
    return response;
  } catch (error) {
    return failed(error);
  }
}
