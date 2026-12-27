import {
  isLocaleState,
  localeCookie,
  resolveLocale,
  type LocaleState,
  type OutputContext,
} from "../core/locale";
import type {} from "@/server/desktop/runtime";

export function requestState(headers?: Pick<Headers, "get">): LocaleState {
  const native = globalThis.openfolio;
  if (native)
    return isLocaleState(native.uiLocale) ? native.uiLocale : resolveLocale();
  const cookie = headers
    ?.get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(localeCookie + "="))
    ?.slice(localeCookie.length + 1);
  return resolveLocale(cookie, headers?.get("accept-language"));
}
export function requestLocale(request?: Request) {
  return requestState(request?.headers).locale;
}
export function outputContext(request?: Request): OutputContext {
  return Object.freeze({ locale: requestLocale(request), promptVersion: 1 });
}
