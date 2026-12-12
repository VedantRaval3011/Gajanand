'use client';
import { getState, patchState } from './mode';
import { retryFailed, saveAllData, syncNow } from './layer';

// What the buttons do. The first time on a computer, going Offline first saves all the data.

function enterOffline(text: string, tone: 'ok' | 'warn' = 'ok') {
  patchState({ mode: 'offline', dialog: null, notice: { text, tone } });
}

/** The Offline button. */
export async function requestOffline() {
  const s = getState();
  if (s.preparing || s.syncing) return;
  if (!s.savedAt) {
    patchState({ dialog: 'confirm' }); // first time on this computer: ask before saving everything
    return;
  }
  // Already saved before: bring the saved data up to date, then go offline.
  const r = await saveAllData('light');
  if (r === 'no-network') {
    enterOffline(`No network, so Offline mode uses the data saved on ${new Date(s.savedAt).toLocaleString()}.`, 'warn');
  } else {
    enterOffline(r.failed.length ? `Offline mode is on. ${r.failed.length} item(s) could not be refreshed; the older saved copy is used for them.` : 'Offline mode is on. Saved data is up to date; changes wait for Sync.', r.failed.length ? 'warn' : 'ok');
  }
}

/** "Save all data" in the first-time question, and "Update saved data" later. */
export async function saveEverything() {
  patchState({ dialog: 'saving', report: null });
  const r = await saveAllData('full');
  patchState(r === 'no-network' ? { dialog: 'no-network' } : { dialog: 'done' });
}

export async function retrySaving() {
  const r = getState().report;
  if (!r) return;
  patchState({ dialog: 'saving' });
  await retryFailed(r);
  patchState({ dialog: 'done' });
}

export function finishFirstSave() {
  const r = getState().report;
  enterOffline(
    r && r.failed.length ? `Offline mode is on. ${r.failed.length} item(s) could not be saved yet; use "Update saved data" when online.` : 'Offline mode is on. All data is saved on this computer; changes wait for Sync.',
    r && r.failed.length ? 'warn' : 'ok'
  );
}

/** Pending changes are sent first; if that fails we stay offline so nothing is lost. */
export async function requestOnline() {
  if (getState().pending > 0) {
    const outcome = await syncNow();
    if (outcome === 'no-network' || outcome === 'auth' || outcome === 'server') return;
  }
  patchState({ mode: 'online', notice: { text: 'Online mode. The app is using the server again.', tone: 'ok' } });
}

/** Sends waiting changes, then saves everything again so nothing on the server is missed. */
export async function updateSavedData() {
  if (getState().pending > 0) {
    const outcome = await syncNow();
    if (outcome === 'no-network' || outcome === 'auth' || outcome === 'server') return;
  }
  await saveEverything();
}

/**
 * Quietly keeps the copy saved on this computer fresh. Runs only in Online mode, after the first
 * full save, with nothing waiting to sync, no dialog open and no other save/sync running.
 * Never shows a dialog or notice; returns true when a refresh ran.
 */
export async function autoRefreshSavedData(): Promise<boolean> {
  const s = getState();
  if (s.mode !== 'online' || !s.savedAt || s.pending > 0 || s.failed > 0) return false;
  if (s.preparing || s.syncing || s.dialog) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  const before = s.report;
  const r = await saveAllData('light').catch(() => 'no-network' as const);
  patchState({ report: before }); // a background run must not replace what the dialog shows
  return r !== 'no-network';
}
