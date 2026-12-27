import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { desktopModel, selection } from "@/server/desktop/runtime";
import { POST } from "@/app/api/desktop/route";

it("offers a newer release but never offers the installed or previous minor version", async () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  vi.stubGlobal("openfolio", { keys: {} });
  vi.stubEnv("OPENFOLIO_UPDATE_REPO", "DK-berry/openFOLIO");
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  try {
    for (const tag of ["v0.9.0", `v${version}`, "v999.0.0"]) {
      network.mockResolvedValueOnce(Response.json({ tag_name: tag }));
      const result = await POST(new Request("http://localhost/api/desktop", {
        method: "POST",
        body: JSON.stringify({ action: "check_update" }),
      }));
      expect(await result.json()).toMatchObject({
        current: version, latest: tag.slice(1), available: tag === "v999.0.0",
      });
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("keeps the desktop opt-in and disables update traffic when the channel is empty", async () => {
  vi.stubGlobal("openfolio", { keys: {} });
  vi.stubEnv("OPENFOLIO_UPDATE_REPO", "");
  vi.stubEnv("FOLIO_DATA_DIR", "/nonexistent-openfolio-test");
  const network=vi.fn();
  vi.stubGlobal("fetch", network);
  try {
    const { readDownloadsSettings } = await import("@/server/publishers/downloads-bridge");
    expect(readDownloadsSettings().enabled).toBe(false);
    const check = () => POST(new Request("http://localhost/api/desktop", {method:"POST",body:JSON.stringify({action:"check_update"})}));
    expect(await (await check()).json()).toMatchObject({available:false,message:expect.stringContaining("未配置公开更新源")});
    expect(network).not.toHaveBeenCalled();
    vi.stubEnv("OPENFOLIO_UPDATE_REPO","sample/project");
    network.mockResolvedValue(Response.json({tag_name:"v1.0.0"}));
    expect(await (await check()).json()).toMatchObject({available:true});
    expect(network.mock.calls[0][0]).toBe("https://api.github.com/repos/sample/project/releases/latest");
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});
it("ships the approved channel and no machine-specific fixtures", () => {
  for(const file of ["desktop/docs/FULL-DESKTOP-ARCHITECTURE.md","desktop/src-tauri/src/proxy.rs","tests/unit/desktop-hig-050.test.ts","tests/e2e/desktop-hig-050.spec.ts","src/app/api/desktop/route.ts"]){
    const source=readFileSync(file,"utf8");
    expect(source).not.toContain(["65","18"].join(""));
    expect(source).not.toMatch(/api\.github\.com\/repos\/[\w.-]+\/openFOLIO/);
  }
  expect(readFileSync("src/app/icon.svg")).toEqual(readFileSync("desktop/icon.svg"));
});

it("uses the native language for legacy desktop replies and stable reasons on failures", async () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  vi.stubEnv("OPENFOLIO_UPDATE_REPO", "sample/project");
  const check = (action = "check_update") => POST(new Request("http://localhost/api/desktop", {
    method: "POST",
    headers: { "Accept-Language": "zh-CN" },
    body: JSON.stringify({ action }),
  }));
  try {
    const model = selection.parse({ mode: "ollama" });
    for (const locale of ["en-US", "zh-CN"]) {
      vi.stubGlobal("openfolio", { keys: {}, uiLocale: { preference: "system", locale } });
      const english = locale === "en-US";
      expect(desktopModel(model)?.providerLabel).toBe(english ? "Local Ollama" : "本地 Ollama");
      network.mockResolvedValueOnce(new Response(null, { status: 503 }));
      const failure = await check();
      expect(failure.headers.get("X-OpenFOLIO-Reason")).toBe("UPDATE_UNAVAILABLE");
      const { message } = await failure.json();
      expect(message).toContain("503");
      expect(/\p{Script=Han}/u.test(message)).toBe(!english);
      network.mockResolvedValueOnce(Response.json({ tag_name: "v999.0.0" }));
      const update = await check();
      expect(update.headers.has("X-OpenFOLIO-Reason")).toBe(false);
      const result = await update.json();
      expect(result.message).toContain("999.0.0");
      expect(/\p{Script=Han}/u.test(result.message)).toBe(!english);
      const invalid = await check("invalid");
      expect(invalid.headers.get("X-OpenFOLIO-Reason")).toBe("INVALID_INPUT");
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
