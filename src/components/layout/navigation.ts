import { minYear, maxYear } from "@/shared/backfill-range";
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
  name:
    | "triage"
    | "pulse"
    | "scholars"
    | "library"
    | "backfill"
    | "venues"
    | "directions"
    | "settings";
  icon: LucideIcon;
  subtitle?: string;
};

export const primaryPages: NavItem[] = [
  { path: "/triage", name: "triage", icon: Inbox },
  { path: "/pulse", name: "pulse", icon: Flame },
  { path: "/scholars", name: "scholars", icon: Network },
  { path: "/library", name: "library", icon: BookOpen },
  {
    path: "/backfill",
    name: "backfill",
    icon: Archive,
    subtitle: minYear + "–" + maxYear(),
  },
];

export const settingsPages: NavItem[] = [
  { path: "/venues", name: "venues", icon: LibraryBig },
  { path: "/directions", name: "directions", icon: Compass },
  { path: "/settings", name: "settings", icon: Settings2 },
];

export const pages: NavItem[] = [...primaryPages, ...settingsPages];
