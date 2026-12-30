export type SettingsGroupId =
  | "appearance"
  | "models"
  | "research"
  | "publishers"
  | "backup";

export type SettingsGroupMeta = {
  id: SettingsGroupId;
  label: string;
  shortLabel: string;
  subtitle: string;
  tone: "blue" | "indigo" | "emerald" | "amber" | "sky";
};

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  {
    id: "appearance",
    label: "外观与语言",
    shortLabel: "外观与语言",
    subtitle: "主题、界面语言、后台同步健康与代理",
    tone: "blue",
  },
  {
    id: "models",
    label: "AI 工具",
    shortLabel: "AI 工具",
    subtitle: "检测文字与图片能力，管理连接与任务分工",
    tone: "indigo",
  },
  {
    id: "research",
    label: "科研画像与记忆",
    shortLabel: "画像与记忆",
    subtitle: "研究主线、筛选偏好与透明记忆列表",
    tone: "emerald",
  },
  {
    id: "publishers",
    label: "PDF 与插件",
    shortLabel: "PDF 与插件",
    subtitle: "浏览器扩展、配对码与下载目录自动入库",
    tone: "amber",
  },
  {
    id: "backup",
    label: "备份、迁移与更新",
    shortLabel: "备份与更新",
    subtitle: "云盘加密快照、旧库迁移清理与软件更新",
    tone: "sky",
  },
] as const;

export type ResolvedSettingsTarget = {
  group: SettingsGroupId;
  subAnchor?: string;
};

/**
 * Resolve any legacy or v0.9.0 `?tab=` or `#hash` deep link into the
 * authoritative Sequoia 5-group destination and optional sub-card anchor.
 */
export function resolveSettingsTarget(
  tabParam?: string | null,
  hash?: string | null,
): ResolvedSettingsTarget {
  const tab = tabParam?.trim().toLowerCase();
  const anchor = resolveAlias(hash?.replace(/^#/, "").trim().toLowerCase() ?? "");
  if (!tab) return anchor;
  const target = resolveAlias(tab);
  // A section hash may refine a group, but never override an explicit
  // destination or switch to a different group via a stale hash.
  return !target.subAnchor && anchor.subAnchor && anchor.group === target.group
    ? anchor
    : target;
}

function resolveAlias(raw: string): ResolvedSettingsTarget {
  switch (raw) {
    case "appearance":
    case "general":
    case "language":
      return { group: "appearance" };
    case "sync-health":
      return { group: "appearance", subAnchor: "sync-health" };
    case "proxy":
      return { group: "appearance", subAnchor: "desktop-proxy" };
    case "models":
    case "ai":
    case "routing":
    case "channel-credentials":
      return {
        group: "models",
        subAnchor: raw === "channel-credentials" ? "channel-credentials" : undefined,
      };
    case "research":
    case "profile":
      return {
        group: "research",
        subAnchor: raw === "profile" ? "profile" : undefined,
      };
    case "memory":
      return { group: "research", subAnchor: "memory" };
    case "interests":
    case "interest":
      return { group: "research", subAnchor: "interests" };
    case "publishers":
    case "pdf":
    case "connector":
      return { group: "publishers" };
    case "backup":
    case "migration":
    case "import":
    case "legacy-import":
      return { group: "backup" };
    case "update":
    case "desktop-update":
      return { group: "backup", subAnchor: "desktop-update" };
    default:
      return { group: "appearance" };
  }
}
