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
