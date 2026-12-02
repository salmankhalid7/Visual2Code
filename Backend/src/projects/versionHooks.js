/**
 * A tiny seam between saving a version and what wants to react to it (today:
 * the automatic backup to GitHub, src/github/githubService.js). The version
 * store only announces "a version was made"; listeners register themselves,
 * so it doesn't have to import them (they import it). Listeners must not
 * throw into the saver, and must be quick: anything slow starts its own work.
 */

const listeners = new Set();

/** Registers a function called with { projectId, versionId, source } after every new version. */
export function onVersionCreated(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyVersionCreated(event) {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // A listener's problem is never the saver's.
    }
  }
}
