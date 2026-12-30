import { createT } from "@/i18n/core/translate";
import type { Assert, Catalog, Exact } from "@/i18n/core/types";
import { requestLocale } from "@/i18n/server/request";

// Existing desktop clients display these compatibility messages directly.
type Empty = Record<never, never>;
type Spec = {
  preview: Empty;
  noRelease: { current: string };
  badStatus: { status: number };
  available: { current: string; latest: string };
  current: { current: string };
  offline: Empty;
  settings: Empty;
  checkDisabled: Empty;
  cancelled: Empty;
  cliTimeout: Empty;
  cliFailed: Empty;
  unexpectedReply: Empty;
  localModel: Empty;
};

const zh = {
  preview: "当前为开发/私有预览版，未配置公开更新源",
  noRelease: "当前版本 v{current}，暂无公开正式版发布。",
  badStatus: "更新服务返回状态 {status}，请稍后重试。",
  available: "发现新正式版 v{latest}（当前 v{current}），请前往官方发布渠道核对签名后手动更新。",
  current: "当前已是最新正式版（v{current}）。",
  offline: "暂时无法连接更新服务，请检查网络或代理设置后重试。",
  settings: "设置未完成，请检查输入后重试。",
  checkDisabled: "已启用离线模式，未发起测试。",
  cancelled: "已取消测试。",
  cliTimeout: "命令行工具响应超时。请检查网络和工具状态后重试。",
  cliFailed: "命令行工具未完成测试。请检查工具能否使用所选模型。",
  unexpectedReply: "工具已响应，但未返回预期内容。请检查所选模型。",
  localModel: "本地 Ollama",
} as const satisfies Catalog<Spec>;

const en = {
  preview: "This preview has no public update channel configured.",
  noRelease: "You have v{current}. No public release is available yet.",
  badStatus: "The update service returned HTTP {status}. Try again later.",
  available: "Version {latest} is available. You have v{current}. Verify the signature on the official release page before updating manually.",
  current: "You have the latest release (v{current}).",
  offline: "Could not reach the update service. Check your network or proxy settings and try again.",
  settings: "Could not complete the change. Check the settings and retry.",
  checkDisabled: "Offline mode is on. No test was sent.",
  cancelled: "Check cancelled.",
  cliTimeout: "The CLI timed out. Check the network and the tool, then retry.",
  cliFailed: "The CLI could not finish the test. Check that it can use the selected model.",
  unexpectedReply: "The tool responded with unexpected content. Check the selected model.",
  localModel: "Local Ollama",
} as const satisfies Catalog<Spec>;

export type DesktopMessageCheck = [Assert<Exact<Spec, typeof zh>>, Assert<Exact<Spec, typeof en>>];
const translations = {
  "zh-CN": createT<Spec>("zh-CN", zh),
  "en-US": createT<Spec>("en-US", en),
};
export function desktopMessages(request?: Request) {
  return translations[requestLocale(request)];
}
