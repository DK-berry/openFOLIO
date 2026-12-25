import {minYear,maxYear} from "@/shared/backfill-range";
import {
  Archive,
  BookOpen,
  Compass,
  Flame,
  Inbox,
  LibraryBig,
  Network,
  Settings2,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  path: string;
  name: string;
  icon: LucideIcon;
  subtitle?: string;
};

export const primaryPages: NavItem[] = [
  { path: "/triage", name: "待审阅", icon: Inbox },
  { path: "/pulse", name: "学术热点", icon: Flame },
  { path: "/scholars", name: "学术洞察", icon: Network },
  { path: "/library", name: "我的文献", icon: BookOpen },
  { path: "/backfill", name: "历史补档", icon: Archive, subtitle: minYear+"–"+maxYear() },
];

export const settingsPages: NavItem[] = [
  { path: "/venues", name: "会议与期刊", icon: LibraryBig },
  { path: "/directions", name: "研究兴趣", icon: Compass },
  { path: "/settings", name: "偏好与设置", icon: Settings2 },
];

export const pages: NavItem[] = [...primaryPages, ...settingsPages];
