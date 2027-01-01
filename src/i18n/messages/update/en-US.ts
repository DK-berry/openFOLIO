import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  calculating: "Calculating…",
  seconds: "About {seconds} s remaining",
  minutes: "About {minutes} min {seconds} s remaining",
  current: "You’re up to date",
  checking: "Checking for updates…",
  ready: "Installer ready",
  incomplete: "Update incomplete",
  failed: "Couldn’t check for updates",
  available: "A new version of openFOLIO is available",
  title: "openFOLIO software update",
  version: "Current version v{version}",
  closeWindow: "Close update window",
  query: "Checking public release information anonymously…",
  latest: "Latest stable version (v{version})",
  privacy:
    "openFOLIO never uploads a device fingerprint. It checks public release information anonymously when you request an update.",
  verified: "Version verified via the official releases page",
  limit:
    "GitHub’s anonymous API limit was reached. We verified the release directly on the official page. The installer’s SHA-256 will be checked after download.",
  fallback:
    "Release and checksum list verified on the official releases page. The installer’s SHA-256 will be checked after download.",
  github: "See full release notes on GitHub",
  highlights: "Release highlights",
  changes: "What’s new",
  language: "Release notes language",
  checkingHash: "Download complete. Verifying SHA-256…",
  downloading: "Downloading {file}",
  download: "Downloading installer",
  progress: "Downloading",
  downloaded: "Downloaded",
  valid: "SHA-256 verified",
  showHash: "View checksum ({hash}…)",
  restartHint:
    "Signature and SHA-256 verified. Updating will restart the app and preserve your local library and keychain.",
  installerHint:
    "SHA-256 verified. Open the installer and follow the instructions. Your local library and keychain will be preserved.",
  ignore: "Skip this version",
  hide: "Continue in background",
  later: "Later",
  update: "Update now",
  cancel: "Cancel download",
  defer: "Install later",
  restart: "Restart and update",
  open: "Open installer",
  installing: "Saving your library and starting installation…",
  close: "Close",
  retry: "Retry",
  ok: "OK",
  nextGenerationTitle: "New major openFOLIO release",
  nextGenerationBody:
    "Major release v{version} is available. Please download it from the Releases page to install side by side (your existing library and rollback capability remain intact).",
  nextGenerationDownloadBtn: "Download from Releases",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
