import { z } from "zod";
import { desktopInput } from "@/server/desktop/input";
import {
  accounts,
  selected,
  selection,
  save,
  proxyState,
} from "@/server/desktop/runtime";
import {
  inspectAccount,
  clearAccountCache,
  recordAccountAuth,
  checkAuth,
  listModels,
  listOllamaModels,
  login,
  complete,
} from "@/server/desktop/accounts";

import { workspaceStatus } from "@/server/seed/bootstrap";
import { repository } from "@/server/db";
const DESKTOP_VERSION = "0.13.0";

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const action = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), selection }),
  z.strictObject({ action: z.literal("login"), account: z.enum(accounts) }),
  z.strictObject({ action: z.literal("models") }),
  z.strictObject({ action: z.literal("test"), selection }),
  z.strictObject({ action: z.literal("proxy"), url: z.string().max(512) }),
  z.strictObject({ action: z.literal("pair") }),
  z.strictObject({ action: z.literal("check_update") }),
]);
export function GET() {
  const status = workspaceStatus(repository());
  if (!globalThis.openfolio) return Response.json({ desktop: false, ...status });
  const skipSubprocess = process.env.OPENFOLIO_SMOKE === "1";
  return Response.json(
    {
      desktop: true,
      ...status,
      app: {
        version: DESKTOP_VERSION,
        build: process.env.OPENFOLIO_BUILD ?? "dev",
      },
      selection: selected(),
      accounts: accounts.map((id) => inspectAccount(id, { skipSubprocess })),
      proxy: proxyState(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(request: Request) {
  const native = globalThis.openfolio;
  if (!native) return new Response(null, { status: 404 });
  const body = await desktopInput(request, action);
  if (!body.success) return Response.json({ ok: false }, { status: body.status });
  const started = Date.now();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(18000)]);
  const reply = (ok: boolean, extra: object = {}) =>
    Response.json(
      { ok, elapsedMs: Date.now() - started, ...extra },
      { headers: { "Cache-Control": "no-store" } },
    );
  try {
    const v = body.data;
    switch (v.action) {
      case "save":
        await (await import("@/server/ai/routing")).saveLegacySelection(v.selection);
        return reply(true);
      case "pair":
        return reply(true, { code: process.env.PORT + "." + native.connector });
      case "proxy": {
        if (v.url && v.url !== "direct") {
          const u = new URL(v.url);
          if (
            !/^https?:$/.test(u.protocol) ||
            u.username ||
            u.password ||
            u.search ||
            u.hash ||
            u.pathname !== "/"
          )
            return reply(false);
          save("proxy.txt", u.origin);
        } else save("proxy.txt", v.url);
        return reply(true);
      }
      case "login":
        clearAccountCache(v.account);
        return reply(login(v.account));
      case "models":
        return reply(true, { models: await listModels(signal) });
      case "check_update": {
        const repo = (process.env.OPENFOLIO_UPDATE_REPO ?? "DK-berry/openFOLIO").trim();
        if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(repo))
          return reply(true, {current: DESKTOP_VERSION, available:false, message:"当前为开发/私有预览版，未配置公开更新源"});
        try {
          const res = await fetch(
            `https://api.github.com/repos/${repo}/releases/latest`,
            {
              headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": `openFOLIO/${DESKTOP_VERSION}`,
              },
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
              redirect: "error",
              cache: "no-store",
            },
          );
          if (res.status === 404) {
            return reply(true, {
              current: DESKTOP_VERSION,
              available: false,
              message: `当前版本 v${DESKTOP_VERSION}，暂无公开正式版发布。`,
            });
          }
          if (!res.ok) {
            return reply(false, {
              current: DESKTOP_VERSION,
              available: false,
              message: `更新服务返回状态 ${res.status}，请稍后重试。`,
            });
          }
          const payload = (await res.json().catch(() => null)) as {
            tag_name?: string;
            id?: number;
          } | null;
          const latest =
            typeof payload?.tag_name === "string"
              ? payload.tag_name.replace(/^v/i, "")
              : DESKTOP_VERSION;
          const available = compareSemver(latest, DESKTOP_VERSION) > 0;
          return reply(true, {
            current: DESKTOP_VERSION,
            latest,
            releaseId: payload?.id ?? null,
            available,
            message: available
              ? `发现新正式版 v${latest}（当前 v${DESKTOP_VERSION}），请前往官方发布渠道核对签名后手动更新。`
              : `当前已是最新正式版（v${DESKTOP_VERSION}）。`,
          });
        } catch {
          return reply(false, {
            current: DESKTOP_VERSION,
            available: false,
            message: "暂时无法连接更新服务，请检查网络或代理设置后重试。",
          });
        }
      }
      case "test": {
        if (v.selection.mode === "api") return reply(false);
        if (v.selection.mode === "ollama") {
          const models = await listOllamaModels(signal);
          return reply(true, { models });
        }
        if (v.selection.mode === "codex") await checkAuth(signal);
        const authMs =
          v.selection.mode === "codex" ? Date.now() - started : undefined;
        const result = await complete(
          { ...v.selection, effort: "low" },
          "Reply only OK.",
          signal,
        );
        const passed = /^OK[.!]?$/i.test(result);
        recordAccountAuth(v.selection.mode, passed);
        return reply(passed, { authMs });
      }
    }
  } catch {
    return reply(false, {
      message: "请检查官方 CLI、登录状态、模型和代理设置",
    });
  }
}
