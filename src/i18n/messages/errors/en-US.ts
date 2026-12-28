import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  DIRECTION_CONFLICT: "An interest already uses this name or identifier. Review it in Research interests or change the topic.",
  INVALID_INPUT: "Invalid input. Check the values and try again.",
  NOT_FOUND: "The requested item was not found or was removed.",
  CONFLICT: "This item has changed. Refresh and try again.",
  DATABASE_BUSY: "The database is busy. Try again shortly.",
  UNSUPPORTED_MEDIA_TYPE: "Send the request as JSON.",
  UPDATE_UNAVAILABLE: "The update service is unavailable.",
  LIBRARY_CHANGED: "The library has changed. Refresh and try again.",
  SOURCE_CHANGED: "The attachment has changed. Generate the result again.",
  BODY_TOO_LARGE: "The request is too large.",
  PDF_CONFLICT: "The PDF differs from the existing copy. The original and its annotations are unchanged. Import the other version separately.",
  PDF_TOO_LARGE: "Choose a PDF no larger than 50 MiB.",
  PDF_INVALID: "PDF upload failed. Check that the file is a valid PDF.",
  PDF_UNVERIFIED: "Couldn’t verify this paper by DOI or first-page title. Choose the matching PDF.",
  PDF_DOI_MISMATCH: "The DOI does not match this paper or the PDF has no readable first page.",
  INVALID_JSON: "Invalid JSON.",
  FORBIDDEN_LOCAL: "Open the local app to continue.",
  LOCALE_SAVE_FAILED: "Could not save your language preference.",
  QA_FAILED: "Paper Q&A is temporarily unavailable.",
  download: "Export failed. Refresh the library and try again.",
  unavailable: "Service unavailable (HTTP {status}). Try again shortly.",
  denied: "Access denied (HTTP {status}).",
  failed: "Request failed (HTTP {status}). Try again.",
  invalid: "Invalid response (HTTP {status}). Try again shortly.",
  clipUrl: "Invalid clip URL",
  noteRead: "Couldn’t load notes right now",
  noteSave: "Save failed",
  clipRead: "Couldn’t load the clip image. Try again later.",
  clipFormat: "Unsupported clip image format",
  ALREADY_QUEUED: "This paper is already on your reading list.",
  MEMORY_CHANGED: "This memory has changed. Refresh and try again.",
  desk_boardConflict:
    "The desk changed elsewhere. The latest version is now loaded.",
  desk_invalid: "Invalid desk response. Reload the desk.",
  desk_notSaved: "Couldn’t confirm that your desk was saved.",
  desk_arrangeFailed: "Couldn’t confirm the new arrangement. Try again.",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
