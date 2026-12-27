import type { Locale } from "../core/locale";
import type { Catalog } from "../core/types";
import type { Specs, Namespace, Pack } from "../registry";

type Loaders = {
  [N in Namespace]: Record<
    Locale,
    () => Promise<{ default: Catalog<Specs[N]> }>
  >;
};
// Explicit imports keep Next's standalone tracing precise.
const loaders: Loaders = {
  core: {
    "zh-CN": () => import("../messages/core/zh-CN"),
    "en-US": () => import("../messages/core/en-US"),
  },
  shell: {
    "zh-CN": () => import("../messages/shell/zh-CN"),
    "en-US": () => import("../messages/shell/en-US"),
  },
  errors: {
    "zh-CN": () => import("../messages/errors/zh-CN"),
    "en-US": () => import("../messages/errors/en-US"),
  },
  desk: {
    "zh-CN": () => import("../messages/desk/zh-CN"),
    "en-US": () => import("../messages/desk/en-US"),
  },
  audience: {
    "zh-CN": () => import("../messages/audience/zh-CN"),
    "en-US": () => import("../messages/audience/en-US"),
  },
  tasks: {
    "zh-CN": () => import("../messages/tasks/zh-CN"),
    "en-US": () => import("../messages/tasks/en-US"),
  },
  sync: {
    "zh-CN": () => import("../messages/sync/zh-CN"),
    "en-US": () => import("../messages/sync/en-US"),
  },
  update: {
    "zh-CN": () => import("../messages/update/zh-CN"),
    "en-US": () => import("../messages/update/en-US"),
  },
  onboarding: {
    "zh-CN": () => import("../messages/onboarding/zh-CN"),
    "en-US": () => import("../messages/onboarding/en-US"),
  },
  steward: {
    "zh-CN": () => import("../messages/steward/zh-CN"),
    "en-US": () => import("../messages/steward/en-US"),
  },
  work: {
    "zh-CN": () => import("../messages/work/zh-CN"),
    "en-US": () => import("../messages/work/en-US"),
  },
  backfill: {
    "zh-CN": () => import("../messages/backfill/zh-CN"),
    "en-US": () => import("../messages/backfill/en-US"),
  },
  gallery: {
    "zh-CN": () => import("../messages/gallery/zh-CN"),
    "en-US": () => import("../messages/gallery/en-US"),
  },
  library: {
    "zh-CN": () => import("../messages/library/zh-CN"),
    "en-US": () => import("../messages/library/en-US"),
  },
  memory: {
    "zh-CN": () => import("../messages/memory/zh-CN"),
    "en-US": () => import("../messages/memory/en-US"),
  },
  pulse: {
    "zh-CN": () => import("../messages/pulse/zh-CN"),
    "en-US": () => import("../messages/pulse/en-US"),
  },
  reader: {
    "zh-CN": () => import("../messages/reader/zh-CN"),
    "en-US": () => import("../messages/reader/en-US"),
  },
  scholars: {
    "zh-CN": () => import("../messages/scholars/zh-CN"),
    "en-US": () => import("../messages/scholars/en-US"),
  },
  settings: {
    "zh-CN": () => import("../messages/settings/zh-CN"),
    "en-US": () => import("../messages/settings/en-US"),
  },
  tracking: {
    "zh-CN": () => import("../messages/tracking/zh-CN"),
    "en-US": () => import("../messages/tracking/en-US"),
  },
  triage: {
    "zh-CN": () => import("../messages/triage/zh-CN"),
    "en-US": () => import("../messages/triage/en-US"),
  },
  venues: {
    "zh-CN": () => import("../messages/venues/zh-CN"),
    "en-US": () => import("../messages/venues/en-US"),
  },
};
export async function load<N extends Namespace>(
  locale: Locale,
  ns: N,
): Promise<Pack<N>> {
  const { default: messages } = await loaders[ns][locale]();
  return { ns, locale, messages };
}
