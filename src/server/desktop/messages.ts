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
  localModel: Empty;
};

const zh = {
  preview: "当前为开发/私有预览版，未配置公开更新源",
  noRelease: "当前版本 v{current}，暂无公开正式版发布。",
  badStatus: "更新服务返回状态 {status}，请稍后重试。",
  available: "发现新正式版 v{latest}（当前 v{current}），请前往官方发布渠道核对签名后手动更新。",
  current: "当前已是最新正式版（v{current}）。",
  offline: "暂时无法连接更新服务，请检查网络或代理设置后重试。",
  settings: "请检查官方 CLI、登录状态、模型和代理设置",
  localModel: "本地 Ollama",
} as const satisfies Catalog<Spec>;

const en = {
  preview: "This preview has no public update channel configured.",
  noRelease: "You have v{current}. No public release is available yet.",
  badStatus: "The update service returned HTTP {status}. Try again later.",
  available: "Version {latest} is available. You have v{current}. Verify the signature on the official release page before updating manually.",
  current: "You have the latest release (v{current}).",
  offline: "Could not reach the update service. Check your network or proxy settings and try again.",
  settings: "Check the official CLI, your sign-in status, model and proxy settings.",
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
