'use client';
import { useSyncExternalStore } from 'react';

const MODE_KEY = 'gajanand.mode';
const SYNC_KEY = 'gajanand.lastSync';
const SAVED_KEY = 'gajanand.savedAll'; // set once the first full save has run on this computer

export type Mode = 'online' | 'offline';
export interface Notice {
  text: string;
  tone: 'ok' | 'warn' | 'info';
}
export interface SaveReport {
  total: number; // items that should be on this computer
  saved: number; // items confirmed saved
  failed: string[]; // items that could not be saved
  kind: 'full' | 'light';
  at: string;
}
export type Dialog = 'confirm' | 'saving' | 'done' | 'no-network' | null;

export interface OfflineState {
  mode: Mode;
  pending: number; // changes waiting to be sent
  failed: number; // changes the server refused on the last Sync
  syncing: boolean;
  preparing: boolean; // downloading data for offline use
  lastSync: string | null;
  notice: Notice | null;
  savedAt: string | null; // when all data was last saved on this computer (null = never)
  dialog: Dialog;
  progress: { label: string; done: number; total: number } | null;
  report: SaveReport | null;
}

const SERVER_STATE: OfflineState = { mode: 'online', pending: 0, failed: 0, syncing: false, preparing: false, lastSync: null, notice: null, savedAt: null, dialog: null, progress: null, report: null };

let state: OfflineState = SERVER_STATE;
let started = false;
const listeners = new Set<() => void>();

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  let mode: Mode = 'online';
  let lastSync: string | null = null;
  let savedAt: string | null = null;
  try {
    // Online is the default every time the app is opened. The choice is only kept for this
    // browser tab (so a refresh while offline does not switch back), never across visits.
    localStorage.removeItem(MODE_KEY); // older versions kept it here
    mode = sessionStorage.getItem(MODE_KEY) === 'offline' ? 'offline' : 'online';
    lastSync = localStorage.getItem(SYNC_KEY);
    savedAt = localStorage.getItem(SAVED_KEY);
  } catch {
    /* storage blocked: stay online */
  }
  state = { ...SERVER_STATE, mode, lastSync, savedAt };
}

export function getState(): OfflineState {
  start();
  return state;
}

export function isOfflineMode(): boolean {
  return getState().mode === 'offline';
}

export function patchState(p: Partial<OfflineState>) {
  start();
  state = { ...state, ...p };
  if (p.mode) {
    try {
      sessionStorage.setItem(MODE_KEY, p.mode);
    } catch {
      /* ignore */
    }
  }
  if (p.savedAt) {
    try {
      localStorage.setItem(SAVED_KEY, p.savedAt);
    } catch {
      /* ignore */
    }
  }
  if (p.lastSync) {
    try {
      localStorage.setItem(SYNC_KEY, p.lastSync);
    } catch {
      /* ignore */
    }
  }
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useOffline(): OfflineState {
  return useSyncExternalStore(subscribe, getState, () => SERVER_STATE);
}
