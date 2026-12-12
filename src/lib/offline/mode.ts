'use client';
import { useSyncExternalStore } from 'react';

const MODE_KEY = 'gajanand.mode';
const SYNC_KEY = 'gajanand.lastSync';

export type Mode = 'online' | 'offline';
export interface Notice {
  text: string;
  tone: 'ok' | 'warn' | 'info';
}
export interface OfflineState {
  mode: Mode;
  pending: number; // changes waiting to be sent
  failed: number; // changes the server refused on the last Sync
  syncing: boolean;
  preparing: boolean; // downloading data for offline use
  lastSync: string | null;
  notice: Notice | null;
}

const SERVER_STATE: OfflineState = { mode: 'online', pending: 0, failed: 0, syncing: false, preparing: false, lastSync: null, notice: null };

let state: OfflineState = SERVER_STATE;
let started = false;
const listeners = new Set<() => void>();

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  let mode: Mode = 'online';
  let lastSync: string | null = null;
  try {
    mode = localStorage.getItem(MODE_KEY) === 'offline' ? 'offline' : 'online';
    lastSync = localStorage.getItem(SYNC_KEY);
  } catch {
    /* storage blocked: stay online */
  }
  state = { ...SERVER_STATE, mode, lastSync };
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
      localStorage.setItem(MODE_KEY, p.mode);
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
