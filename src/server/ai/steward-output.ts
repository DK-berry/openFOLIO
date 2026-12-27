import { AsyncLocalStorage } from "node:async_hooks";
import type { OutputContext } from "@/i18n/core/locale";

// Tool definitions are shared across concurrent conversations. Bind a frozen
// snapshot to each turn, including continuations after an approval or I/O.
const context = new AsyncLocalStorage<OutputContext>();
const legacy: OutputContext = Object.freeze({ locale: "zh-CN", promptVersion: 1 });

export function stewardOutput() {
  return context.getStore() ?? legacy;
}

export function withStewardOutput<T>(output: OutputContext, run: () => T): T {
  return context.run(Object.freeze({ ...output }), run);
}

export function stewardText(zh: string, en: string) {
  return stewardOutput().locale === "en-US" ? en : zh;
}
