import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  outline: "Section outline",
  pageSuffix: "· p. {page}",
  pageTitle: "{title}, p. {page}",
  presentation: "Presentation",
  exit: "Exit presentation",
  leaveFull: "Exit full screen",
  full: "Full screen",
  checking: "Checking sources…",
  paused: "Presentation paused",
  ended: "Presentation ended",
  changed: "Source changed or unavailable",
  resume: "Resume presentation",
  previous: "Previous slide",
  next: "Next slide",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
