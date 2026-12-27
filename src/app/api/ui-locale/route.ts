import { z } from "zod";
import { body, failure, InvalidInput, localDecision } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { requestState } from "@/i18n/server/request";
import {
  isLocaleState,
  localeCookie,
  resolveLocale,
  type LocaleState,
} from "@/i18n/core/locale";

const input = z.strictObject({
  preference: z.enum(["system", "zh-CN", "en-US"]),
});
const headers = { "Cache-Control": "private, no-store" };
function reply(state: LocaleState) {
  return Response.json(state, { headers });
}
function failed(error: unknown) {
  if (error instanceof InvalidInput) {
    const code =
      error.status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INVALID_INPUT";
    return failure(
      error.status,
      code,
      "Unable to change language.",
      undefined,
      error.reason ?? (error.status === 403 ? "FORBIDDEN_LOCAL" : code),
    );
  }
  return failure(
    503,
    "INTERNAL_ERROR",
    "Unable to change language.",
    undefined,
    "LOCALE_SAVE_FAILED",
  );
}
async function desktopState(
  op: "get_ui_locale" | "set_ui_locale",
  args?: z.infer<typeof input>,
) {
  const state = await globalThis.openfolio?.native?.(op, args);
  if (!isLocaleState(state)) throw Error("Invalid native locale");
  return reply(state);
}
export async function GET(request: Request) {
  try {
    localDecision(request);
    return globalThis.openfolio
      ? await desktopState("get_ui_locale")
      : reply(requestState(request.headers));
  } catch (error) {
    return failed(error);
  }
}
export async function PUT(request: Request) {
  const rejected = checkLibraryRequest(request);
  if (rejected) return rejected;
  try {
    localDecision(request);
    if (globalThis.openfolio && !request.headers.get("origin"))
      throw new InvalidInput("Origin required", undefined, 403);
    const args = await body(request, input, 128);
    if (globalThis.openfolio) return await desktopState("set_ui_locale", args);
    const { preference } = args;
    const state = resolveLocale(
      preference,
      request.headers.get("accept-language"),
    );
    const response = reply(state);
    const reset = preference === "system";
    response.headers.set(
      "Set-Cookie",
      localeCookie +
        "=" +
        (reset ? "" : preference) +
        "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
        (reset ? 0 : 31536000) +
        (request.url.startsWith("https:") ? "; Secure" : ""),
    );
    return response;
  } catch (error) {
    return failed(error);
  }
}
