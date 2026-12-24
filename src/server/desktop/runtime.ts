import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { modelId } from "@/components/steward/chat-contract";

type BoundKey = { apiKey: string; keyBaseUrl: string };
declare global {
  var openfolio:
    | undefined
    | {
        keys: Partial<Record<"openai" | "deepseek" | "gemini", BoundKey>> & {
          backup?: string;
        };
        persist: (id: string, key: BoundKey | null) => Promise<void>;
        connector: string;
      };
}
export const accounts = ["agy", "codex", "gemini", "claude"] as const;
export const selection = z.strictObject({
  mode: z.enum(["api", "ollama", ...accounts]),
  model: modelId.or(z.literal("")).default(""),
  effort: z.enum(["low", "medium", "high"]).default("low"),
});
export type Selection = z.infer<typeof selection>;
export type Account = (typeof accounts)[number];
function file(name: string) {
  return join(/*turbopackIgnore: true*/ process.env.FOLIO_DATA_DIR!, name);
}
export function selected(): Selection {
  if (globalThis.openfolio) {
    try {
      return selection.parse(
        JSON.parse(readFileSync(file("desktop.json"), "utf8")),
      );
    } catch {}
  }
  return selection.parse({ mode: "api" });
}
export function save(name: "desktop.json" | "proxy.txt", text: string) {
  const target = file(name);
  writeFileSync(target + ".tmp", text, { mode: 0o600 });
  renameSync(target + ".tmp", target);
}
export function proxyState() {
  let override = "";
  try {
    override = readFileSync(file("proxy.txt"), "utf8");
  } catch {}
  return {
    system: process.env.OPENFOLIO_SYSTEM_PROXY ?? null,
    effective: process.env.HTTPS_PROXY ?? null,
    override,
  };
}
export function desktopModel() {
  if(!globalThis.openfolio)return;
  const choice = selected();
  if (choice.mode === "api") return;
  const ollama = choice.mode === "ollama";
  const model = choice.model || (ollama ? "llama3.2" : choice.mode);
  return {
    provider:
      choice.mode === "agy" || choice.mode === "gemini"
        ? ("gemini" as const)
        : ("openai" as const),
    providerLabel: choice.mode,
    model,
    modelLabel: model,
    baseUrl: ollama
      ? "http://127.0.0.1:11434/v1"
      : "https://cli.invalid/" + choice.mode,
    apiKey: "openfolio-local-adapter",
  };
}
