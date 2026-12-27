import { afterEach, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/ui-locale/route";
import { librarySession } from "@/server/library-session";
import { outputContext, requestState } from "@/i18n/server/request";
import { htmlLang, negotiate } from "@/i18n/core/locale";

const origin = "http://127.0.0.1:13210";
function request(value?: unknown, session = librarySession) {
  return new Request(origin + "/api/ui-locale", {
    headers: {
      origin,
      "Content-Type": "application/json",
      "Accept-Language": "en-GB",
      "X-Library-Session": session,
    },
    ...(value === undefined
      ? {}
      : { method: "PUT", body: JSON.stringify(value) }),
  });
}
afterEach(() => vi.unstubAllGlobals());
it("negotiates the first supported preference and defaults safely", () => {
  expect(negotiate("fr,en-GB;q=0.7,zh-Hant;q=0.3")).toBe("en-US");
  expect(negotiate("en;q=0,zh")).toBe("zh-CN");
  expect(negotiate("de,enochian,*,en;q=2")).toBe("zh-CN");
  expect(negotiate("zh-TW,en")).toBe("zh-CN");
  expect(htmlLang["en-US"]).toBe("en");
});
it("round trips a host-only preference and removes it for system", async () => {
  expect(await (await GET(request())).json()).toEqual({
    preference: "system",
    locale: "en-US",
  });
  const saved = await PUT(request({ preference: "zh-CN" }));
  expect(saved.status).toBe(200);
  const cookie = saved.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly; SameSite=Lax; Max-Age=31536000");
  const r = request();
  r.headers.set("cookie", "other=x; " + cookie.split(";")[0]);
  expect(requestState(r.headers)).toEqual({
    preference: "zh-CN",
    locale: "zh-CN",
  });
  expect(outputContext(request()).locale).toBe("en-US");
  expect(Object.isFrozen(outputContext(r))).toBe(true);
  const reset = await PUT(request({ preference: "system" }));
  expect(reset.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await reset.json()).locale).toBe("en-US");
});
it("checks the binding before writes and rejects malformed input", async () => {
  expect((await PUT(request({ preference: "en-US" }, "old"))).status).toBe(403);
  expect((await PUT(request({ preference: "en" }))).status).toBe(400);
  expect(
    (await PUT(request({ preference: "system", extra: true }))).status,
  ).toBe(400);
  const tooLarge = await PUT(request({ preference: "x".repeat(128) }));
  expect(tooLarge.status).toBe(413);
  expect(tooLarge.headers.get("X-OpenFOLIO-Reason")).toBe("BODY_TOO_LARGE");
  const textRequest = request({ preference: "en-US" });
  textRequest.headers.set("content-type", "text/plain");
  expect((await PUT(textRequest)).headers.get("X-OpenFOLIO-Reason")).toBe(
    "UNSUPPORTED_MEDIA_TYPE",
  );
});
it("uses native state before browser hints, never returns a desktop locale cookie", async () => {
  const state = { preference: "zh-CN", locale: "zh-CN" };
  const native = vi.fn().mockResolvedValue(state);
  vi.stubGlobal("openfolio", { uiLocale: state, native });
  expect(outputContext(request()).locale).toBe("zh-CN");
  expect(await (await GET(request())).json()).toEqual(state);
  expect(native).toHaveBeenCalledWith("get_ui_locale", undefined);
  expect(
    (await PUT(request({ preference: "zh-CN" }))).headers.has("set-cookie"),
  ).toBe(false);
  expect(native).toHaveBeenCalledWith("set_ui_locale", { preference: "zh-CN" });
  native.mockRejectedValue(Error("private path"));
  const response = await PUT(request({ preference: "en-US" }));
  expect(response.status).toBe(503);
  expect(response.headers.get("X-OpenFOLIO-Reason")).toBe("LOCALE_SAVE_FAILED");
  expect(await response.text()).not.toContain("private path");
});
