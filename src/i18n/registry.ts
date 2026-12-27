// Type-only references keep every dictionary out of the shared bundle.
export type Specs = {
  core: import("./messages/core/spec").Spec;
  shell: import("./messages/shell/spec").Spec;
  errors: import("./messages/errors/spec").Spec;
  desk: import("./messages/desk/spec").Spec;
  audience: import("./messages/audience/spec").Spec;
  tasks: import("./messages/tasks/spec").Spec;
  sync: import("./messages/sync/spec").Spec;
  update: import("./messages/update/spec").Spec;
  onboarding: import("./messages/onboarding/spec").Spec;
  steward: import("./messages/steward/spec").Spec;
  work: import("./messages/work/spec").Spec;
  backfill: import("./messages/backfill/spec").Spec;
  gallery: import("./messages/gallery/spec").Spec;
  library: import("./messages/library/spec").Spec;
  memory: import("./messages/memory/spec").Spec;
  pulse: import("./messages/pulse/spec").Spec;
  reader: import("./messages/reader/spec").Spec;
  scholars: import("./messages/scholars/spec").Spec;
  settings: import("./messages/settings/spec").Spec;
  tracking: import("./messages/tracking/spec").Spec;
  triage: import("./messages/triage/spec").Spec;
  venues: import("./messages/venues/spec").Spec;
};
export type Namespace = keyof Specs;
export type Pack<N extends Namespace> = Readonly<{
  ns: N;
  locale: import("./core/locale").Locale;
  messages: import("./core/types").Catalog<Specs[N]>;
}>;
