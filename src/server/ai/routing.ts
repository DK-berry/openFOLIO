import {
  modelRoutingConfig,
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
import { resolveModelRuntime, webRouting, writeWebRouting } from "./models";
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
  if (globalThis.openfolio) save("desktop.json", JSON.stringify(next));
  else writeWebRouting(next);
  return next;
}
export function migrateDesktopSelection() {
  if (globalThis.openfolio && !desktopRouting() && hasLegacyDesktopSelection())
    saveRouting(routing());
}
export function saveLegacySelection(choice: Selection) {
  const current = desktopRouting();
  if (!current) {
    save("desktop.json", JSON.stringify(choice));
    migrateDesktopSelection();
    return;
  }
  saveRouting({ ...current, deep: fromLegacy(choice, "reader") });
}
export const GET = () => endpoint(() => routing());
export const PUT = (r: Request) =>
  endpoint(async () => saveRouting(await body(r, modelRoutingConfig)));
