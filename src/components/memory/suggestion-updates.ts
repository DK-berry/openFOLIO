// One channel per document. Publish only an invalidation, never card or paper data.
// The sender already refreshes its own state. Other windows read from their API.
let channel: BroadcastChannel | undefined;

export function suggestionUpdates() {
  const session = document.documentElement.dataset.librarySession;
  if (!session || typeof BroadcastChannel === "undefined") return;
  try {
    return (channel ??= new BroadcastChannel(`folio-suggestions-${session}`));
  } catch {
    // When storage is restricted, focus revalidation and submit checks still apply.
    return;
  }
}

export function notifySuggestionChange() {
  try {
    suggestionUpdates()?.postMessage(null);
  } catch {
    // A closed channel cannot undo a completed mutation.
    channel = undefined;
  }
}
