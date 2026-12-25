import {
  modelRoutingConfig,
  modelRoutingStatus,
  type ModelRoutingConfig,
  type ModelEndpointRef,
} from "@/shared/model-routing";
import {
  desktopRouting,
  hasLegacyDesktopSelection,
  selected,
  selectionFor,
  save,
  type Selection,
} from "../desktop/runtime";
import {
  resolveModelRuntime,
  webRouting,
  syncRouting,
  getModelsPayload,
} from "./models";
import { listOllamaModels, inspectAccount } from "../desktop/accounts";
import { endpoint, body, InvalidInput } from "../v7-http";

function fromLegacy(choice: Selection, role: "reader" | "scorer"): ModelEndpointRef {
  if (choice.mode !== "api")
    return { channel: choice.mode, model: choice.model, effort: choice.effort };
  const model = resolveModelRuntime({ role, model: choice.model });
  return {
    channel: (model.provider + "_api") as ModelEndpointRef["channel"],
    model: model.model,
  };
}
export function routing() {
  const current = globalThis.openfolio ? desktopRouting() : webRouting();
  if (current) return current;
  const choice = selected(),
    fast = fromLegacy(choice, "scorer"),
    deep = fromLegacy(choice, "reader");
  return modelRoutingConfig.parse({
    version: 2,
    unified: choice.mode !== "api",
    fast,
    deep,
  });
}
export function saveRouting(config: ModelRoutingConfig) {
  const next = modelRoutingConfig.parse(
    config.unified ? { ...config, fast: config.deep } : config,
  );
  for (const endpoint of [next.fast, next.deep]) {
    const choice = selectionFor(endpoint);
    if (!globalThis.openfolio && !["api", "ollama"].includes(choice.mode))
      throw new InvalidInput("此通道需要桌面应用");
  }
  syncRouting(next);
  if (globalThis.openfolio) save("desktop.json", JSON.stringify(next));
  return next;
}
export function migrateDesktopSelection() {
  if (globalThis.openfolio && !desktopRouting() && hasLegacyDesktopSelection())
    saveRouting(routing());
}
export async function saveLegacySelection(choice: Selection) {
  const current = desktopRouting();
  if (!current) {
    save("desktop.json", JSON.stringify(choice));
    migrateDesktopSelection();
    return;
  }
  const deep = fromLegacy(choice, "reader");
  const keepFast = await fastReady(current.fast);
  // A model probe can be in flight while a different window changes the route.
  if (JSON.stringify(current) !== JSON.stringify(desktopRouting()))
    throw new InvalidInput("模型路由已更改，请刷新后重试", undefined, 409);
  saveRouting({ ...current, deep, fast: keepFast ? current.fast : deep });
}
async function fastReady(ref: ModelEndpointRef) {
  const choice = selectionFor(ref);
  if (choice.mode === "api") return apiReady(ref);
  if (choice.mode === "ollama") {
    const models = await listOllamaModels(AbortSignal.timeout(1200)).catch(
      () => [] as string[],
    );
    const id = choice.model || "llama3.2";
    return models.includes(id) || models.includes(id + ":latest");
  }
  const account = inspectAccount(choice.mode, {
    skipSubprocess: process.env.OPENFOLIO_SMOKE === "1",
  });
  return account.installed && account.authorized !== false;
}
function apiReady(ref: ModelEndpointRef) {
  return (
    !ref.channel.endsWith("_api") ||
    getModelsPayload().providers.some((p) => p.id + "_api" === ref.channel && p.hasKey)
  );
}
function response(config: ModelRoutingConfig) {
  const missingKeys = (["fast", "deep"] as const).filter(
    (role) => !apiReady(config[role]),
  );
  return modelRoutingStatus.parse({
    ...config,
    ready: missingKeys.length === 0,
    missingKeys,
    ...(missingKeys.length > 0 && {
      reason: "所选 API 通道尚未配置密钥，请在模型设置中补充",
    }),
  });
}
export const GET = () => endpoint(() => response(routing()));
export const PUT = (r: Request) =>
  endpoint(async () =>
    response(saveRouting(await body(r, modelRoutingConfig.strict()))),
  );
