import { z } from "zod";
import { resetCliChecks } from "@/server/ai/capabilities";
import { requestLocale } from "@/i18n/server/request";
import { ollamaProblem } from "@/shared/ollama";
import { desktopMessages } from "@/server/desktop/messages";
import { reasonHeaders, type FailureReason } from "@/server/http";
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
  ollamaInventory,
  login,
  complete,
} from "@/server/desktop/accounts";

import { isPersonalDiscovery, workspaceStatus } from "@/server/seed/bootstrap";
import { readMigrationNotice } from "@/server/research/work/holds";
import { repository } from "@/server/db";
const DESKTOP_VERSION = "0.19.2-beta.1";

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
  z.strictObject({ action: z.literal("refresh") }),
  z.strictObject({ action: z.literal("test"), selection }),
  z.strictObject({ action: z.literal("proxy"), url: z.string().max(512) }),
  z.strictObject({ action: z.literal("pair") }),
  z.strictObject({ action: z.literal("check_update") }),
]);
function readVaultStatus(): "ok" | "denied" {
  return process.env.OPENFOLIO_VAULT_STATUS?.trim().toLowerCase() === "denied"
    ? "denied"
    : "ok";
}

export function GET() {
  const repo = repository();
  const migrationNotice = readMigrationNotice(repo.client);
  const status = {
    ...workspaceStatus(repo),
    personalDiscovery: isPersonalDiscovery(repo),
    ...(migrationNotice ? { migrationNotice } : {}),
  };
  if (!globalThis.openfolio) return Response.json({ desktop: false, ...status });
  const skipSubprocess = process.env.OPENFOLIO_SMOKE === "1";
  return Response.json(
    {
      desktop: true,
      ...status,
      vaultStatus: readVaultStatus(),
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
  if (!native)
    return new Response(null, { status: 404, headers: reasonHeaders("NOT_FOUND") });
  const body = await desktopInput(request, action);
  if (!body.success)
    return Response.json({ ok: false }, {
      status: body.status,
      headers: reasonHeaders(body.status === 413 ? "BODY_TOO_LARGE" : "INVALID_INPUT"),
    });
  const t = desktopMessages(request);
  const started = Date.now();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(18000)]);
  const reply = (ok: boolean, extra: object = {}, reason: FailureReason = "INTERNAL_ERROR") =>
    Response.json(
      { ok, elapsedMs: Date.now() - started, ...extra },
      { headers: ok ? { "Cache-Control": "no-store" } : reasonHeaders(reason) },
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
            return reply(false, {}, "INVALID_INPUT");
          save("proxy.txt", u.origin);
        } else save("proxy.txt", v.url);
        return reply(true);
      }
      case "login": {
        clearAccountCache(v.account);
        const opened = login(v.account);
        if (opened) resetCliChecks(v.account);
        return reply(opened);
      }
      case "refresh":
        // Only Codex has an independent sign-in status probe. Preserve model lists.
        clearAccountCache("codex");
        return reply(true);
      case "models":
        return reply(true, { models: await listModels(signal) });
      case "check_update": {
        const repo = (process.env.OPENFOLIO_UPDATE_REPO ?? "DK-berry/openFOLIO").trim();
        if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(repo))
          return reply(true, { current: DESKTOP_VERSION, available: false, message: t("preview") });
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
              message: t("noRelease", { current: DESKTOP_VERSION }),
            });
          }
          if (!res.ok) {
            return reply(false, {
              current: DESKTOP_VERSION,
              available: false,
              message: t("badStatus", { status: res.status }),
            }, "UPDATE_UNAVAILABLE");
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
              ? t("available", { latest, current: DESKTOP_VERSION })
              : t("current", { current: DESKTOP_VERSION }),
          });
        } catch {
          return reply(false, {
            current: DESKTOP_VERSION,
            available: false,
            message: t("offline"),
          }, "UPDATE_UNAVAILABLE");
        }
      }
      case "test": {
        if (v.selection.mode === "api") return reply(false, {}, "INVALID_INPUT");
        if (process.env.FOLIO_DISABLE_LLM === "1")
          return reply(false, { message: t("checkDisabled") }, "INVALID_INPUT");
        if (v.selection.mode === "ollama") {
          const state = await ollamaInventory(signal);
          const message = ollamaProblem(state, v.selection.model, requestLocale(request));
          return reply(!message, { ...state, message });
        }
        if (v.selection.mode === "codex") {
          await checkAuth(signal);
          recordAccountAuth("codex", true);
        }
        const authMs =
          v.selection.mode === "codex" ? Date.now() - started : undefined;
        const result = await complete(
          { ...v.selection, effort: "low" },
          "Reply only OK.",
          signal,
        );
        const passed = /^OK[.!]?$/i.test(result);
        return reply(passed, { authMs, message: passed ? undefined : t("unexpectedReply") });
      }
    }
  } catch {
    if (body.data.action === "test") {
      const message = request.signal.aborted ? t("cancelled")
        : signal.aborted ? t("cliTimeout") : t("cliFailed");
      return reply(false, { message });
    }
    return reply(false, { message: t("settings") });
  }
}
