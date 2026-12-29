"use client";

import { useEffect } from "react";
import { installInterestSignalListener } from "./signal-adapter";

/**
 * Single root-level receiver for cross-surface `folio:interest-signal` and
 * `folio:temporary-session` events (feed, reader, parallel re-read, desk,
 * library, settings). Uses a window-level singleton guard so multiple mounts
 * or React StrictMode never duplicate event handlers.
 */
export function InterestSignalHost() {
  useEffect(() => installInterestSignalListener(), []);
  return null;
}
