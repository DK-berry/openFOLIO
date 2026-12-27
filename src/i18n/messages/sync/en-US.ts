import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  offline:
    "Scan deferred while offline or asleep. It will resume when connected.",
  completed: "Last scan: {scanned} screened · {added} relevant papers added",
  remaining:
    "Partial results · Sources pending: {venues} · Papers to score: {scores}",
  cancelled: "Last scan cancelled",
  retry:
    "Last scan interrupted by sleep, a lost connection or repeated errors. It will retry automatically.",
  recovery: "Background scan interrupted. Retry unfinished items.",
  failed: "Background scan incomplete. Retry unfinished items.",
  progress: "Scanning sources ({done}/{total})",
  inserted: "Relevant papers added in the last scan: {total}",
  tickError:
    "The last scheduled scan couldn’t start. It will retry automatically, or you can run a scan now.",
  news: "Research pulse refreshed",
  running: "Checking decisions",
  succeeded: "Decisions checked",
  partial: "Some decisions checked",
  error: "Decision check failed",
  daily: "Daily",
  weekly: "Every {day}",
  note: "From watch · {id}",
  added: "Reading tasks added: {total}",
  digest: "Saved papers selected from the past week: {total}",
  title: "{date} · Weekly research digest",
  unread: "To read",
  queued: "Scan queued",
  newsCount: "News items reviewed: {total}",
  releaseCount: "Decision dates checked: {total}",
  unfinished: "Watch incomplete",
  busy: "This watch is running",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
