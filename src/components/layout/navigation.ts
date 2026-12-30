import { TODAY_PATH } from "@/shared/today";
import { minYear, maxYear } from "@/shared/backfill-range";
import {
  Archive,
  BookOpen,
  Compass,
  Flame,
  Inbox,
  LibraryBig,
  ListChecks,
  Network,
  Settings2,
  Sunrise,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  path: string;
  name:
    | "today"
    | "triage"
    | "pulse"
    | "scholars"
    | "library"
    | "readingPlans"
    | "backfill"
    | "venues"
    | "directions"
    | "settings";
  icon: LucideIcon;
  subtitle?: string;
};

export const dailyPages: NavItem[] = [
  { path: "/triage", name: "triage", icon: Inbox },
  { path: TODAY_PATH, name: "today", icon: Sunrise },
  { path: "/pulse", name: "pulse", icon: Flame },
];

export const researchPages: NavItem[] = [
  { path: "/scholars", name: "scholars", icon: Network },
  { path: "/library", name: "library", icon: BookOpen },
  { path: "/reading-plans", name: "readingPlans", icon: ListChecks },
  {
    path: "/backfill",
    name: "backfill",
    icon: Archive,
    subtitle: minYear + "–" + maxYear(),
  },
];

export const primaryPages = [...dailyPages, ...researchPages];

export const settingsPages: NavItem[] = [
  { path: "/venues", name: "venues", icon: LibraryBig },
  { path: "/directions", name: "directions", icon: Compass },
  { path: "/settings", name: "settings", icon: Settings2 },
];

export const pages: NavItem[] = [...primaryPages, ...settingsPages];
