import type { Locale } from "@/i18n/core/locale";

export type OllamaTagsState = {
  reachable: boolean;
  models: readonly string[];
  problem?: "timeout" | "invalid" | "cancelled";
};

export function selectedOllamaModel(models: readonly string[], model: string) {
  const id = model.trim() || "llama3.2";
  return models.find((m) => m === id) ?? models.find((m) => m === id + ":latest");
}

// Inventory checks do not run the model or establish its text/image abilities.
export function ollamaProblem(state: OllamaTagsState, model: string, locale: Locale) {
  const en = locale === "en-US";
  switch (state.problem) {
    case "timeout":
      return en ? "Ollama timed out. Check that it is responding and retry."
        : "本机 Ollama 响应超时。请确认服务能响应后重试。";
    case "cancelled":
      return en ? "Ollama check cancelled." : "已取消 Ollama 检查。";
    case "invalid":
      return en ? "Could not read the model list. Check that Ollama is using port 11434."
        : "无法读取模型列表。请确认 11434 端口运行的是 Ollama。";
  }
  if (!state.reachable) return en
    ? "Cannot reach Ollama at 127.0.0.1:11434. Open Ollama and retry."
    : "无法连接本机 Ollama（127.0.0.1:11434）。请打开 Ollama 后重试。";
  if (!state.models.length) return en
    ? "Connected to Ollama, but no models are installed. Add one in Ollama and retry."
    : "已连接 Ollama，本机还没有模型。请先在 Ollama 中添加一个模型再重试。";
  if (!selectedOllamaModel(state.models, model)) return en
    ? "Ollama is connected. The selected model is missing. Choose an installed model or add it in Ollama."
    : "已连接 Ollama，未找到所选模型。请选择已安装的模型，或在 Ollama 中添加它。";
}
