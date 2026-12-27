import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  appTitle: "openFOLIO · Your local-first research radar",
  appDescription:
    "Find relevant papers each day, read them and keep notes in your local openFOLIO library.",
  retry: "Retry",
  loading: "Loading…",
  close: "Close",
  cancel: "Cancel",
  confirm: "Confirm",
  save: "Save",
  workspaceRecovery: "openFOLIO · Workspace recovery",
  pageFailed: "This page stopped responding",
  pageRecovery:
    "Your saved papers, notes and settings are safe. Retry this page or go back to your review queue.",
  retryPage: "Retry this page",
  backToReview: "Back to review",
  workspaceLoading: "Loading workspace",
  presentRecovery: "openFOLIO · Presentation recovery",
  presentFailed: "Presentation interrupted",
  presentHelp:
    "Retry the presentation. Stop sharing your screen before returning to your workspace.",
  retryPresent: "Retry presentation",
  backWorkspace: "Back to workspace",
  appRecovery: "openFOLIO · App recovery",
  appFailed: "The app stopped responding",
  appHelp:
    "Try restoring the interface or reloading your workspace. Check your most recent edits after recovery.",
  appRestore: "Restore interface",
  notFoundTitle: "Page not found · openFOLIO",
  notFoundDesc:
    "This page has moved or no longer exists. Return to your review queue in openFOLIO.",
  notFound: "Page not found",
  notFoundHelp: "Check the address. The page may have moved or been deleted.",
  toLibrary: "Go to my library",
  confirmDelete: "Confirm deletion",
  remove: "Delete",
  busy: "Loading…",
  loadFailed: "Couldn’t load data",
  loadHelp:
    "Local data is unavailable. Try again. If this continues, check background services in Settings or reopen the app.",
  importance: "Paper importance",
  panelHelp:
    "Your workspace and saved data are safe. Retry to restore just this panel.",
  retryPanel: "Retry loading",
  closePanel: "Close panel",
  deletePrompt: "Deleting “{name}” is permanent. Saved papers will be kept.",
  panelFailed: "Couldn’t display “{name}”",
  reference: "For reference",
  important: "Important",
  mustRead: "Must read",
  onDesk: "Already on your desk",
  putOnDesk: "Added to your desk",
  putFailed: "Couldn’t add to your desk. Try again.",
  addDesk: "Add to desk",
  resume: "Resume reading",
  changed: "PDF replaced",
  page: "Page {page}",
  position: "Reading position",
  desk: "Desk",
  read: "Read",
  switched: "Library switched. Refresh and try again.",
  deskUnavailable: "Desk temporarily unavailable",
  tryLater: "Try again later",
  deskPanel: "Research desk",
  openingSource: "Opening source…",
  sourceChanged: "PDF replaced or unavailable",
  sourcePage: "Source page {page}",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
