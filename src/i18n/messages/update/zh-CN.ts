import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  calculating: "计算中…",
  seconds: "预计剩余 {seconds} 秒",
  minutes: "预计剩余 {minutes} 分 {seconds} 秒",
  current: "当前已是最新版本",
  checking: "正在检查软件更新…",
  ready: "安装程序已就绪",
  incomplete: "更新未能完成",
  failed: "检查更新失败",
  available: "发现 openFOLIO 新版本",
  title: "openFOLIO 软件更新",
  version: "当前版本 v{version}",
  closeWindow: "关闭更新窗口",
  query: "正在匿名查询公开正式版元数据…",
  latest: "当前已是最新正式版（v{version}）",
  privacy:
    "openFOLIO 不会静默上传设备指纹，仅在你主动检查更新时匿名读取公开版本信息。",
  verified: "已通过官方直连通道核验版本",
  limit:
    "当前网络出口触发 GitHub API 匿名限流，已自动切换官方发布页直连校验；安装包下载后仍严格执行 SHA-256 完整性校验。",
  fallback:
    "已通过官方发布页直连通道核验版本与摘要清单；安装包下载后仍严格执行 SHA-256 完整性校验。",
  github: "前往 GitHub 官方发布页查看完整更新说明",
  highlights: "更新亮点",
  changes: "本次更新亮点",
  language: "更新说明语言",
  checkingHash: "下载完成，正在独立核验 SHA-256 摘要…",
  downloading: "正在下载 {file}",
  download: "正在下载安装包",
  progress: "下载中",
  downloaded: "已下载",
  valid: "SHA-256 校验通过",
  showHash: "查看完整性摘要（{hash}…）",
  restartHint:
    "安装包已通过签名与 SHA-256 双重校验，点击下方按钮将自动完成更新并重启；本地文献库与钥匙串数据完整保留。",
  installerHint:
    "安装包已通过 SHA-256 完整性校验。点击下方按钮将为你打开安装包，按系统引导完成覆盖即可；你的本地文献库与钥匙串凭据将完整保留。",
  ignore: "忽略此版本",
  hide: "后台收起",
  later: "稍后再说",
  update: "立即更新",
  cancel: "取消下载",
  defer: "稍后安装",
  restart: "重启并完成更新",
  open: "打开安装程序",
  installing: "正在安全保存文库并启动安装…",
  close: "关闭",
  retry: "重试",
  ok: "好的",
  nextGenerationTitle: "发现 openFOLIO 新大版本",
  nextGenerationBody:
    "新大版本 v{version} 已发布，请前往发布页下载并列安装（旧版数据与回退能力保持完整）。",
  nextGenerationDownloadBtn: "前往发布页下载",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
