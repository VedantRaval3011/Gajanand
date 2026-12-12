'use client';
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { cacheAll, cacheGet, cachePut, outboxAdd, outboxAll, outboxPut, outboxRemove, type OutboxItem } from './db';
import { applyMutation } from './patch';
import { answerFromDataset, downloadDataset } from './localDaybook';
import { getState, isOfflineMode, patchState } from './mode';

// Online mode: requests go to the server as always, and every API GET answer is also kept on
// this computer. Offline mode: GETs are answered from that saved copy and changes are queued
// until Sync, so nothing needs the network. Pages are not changed: this sits under fetch/axios.

const SKIP_PREFIXES = ['/api/auth', '/api/health', '/api/shared-files', '/api/sync-collection'];
const MAX_CACHE_BYTES = 4_000_000;

let realFetch: typeof fetch | null = null;
let installed = false;

const sameOriginApi = (raw: string): URL | null => {
  try {
    const u = new URL(raw, window.location.href);
    if (u.origin !== window.location.origin || !u.pathname.startsWith('/api/')) return null;
    return SKIP_PREFIXES.some((p) => u.pathname.startsWith(p)) ? null : u;
  } catch {
    return null;
  }
};
const keyOf = (u: URL) => u.pathname + u.search;

// One change at a time, so two quick edits do not overwrite each other's saved copy.
let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

async function refreshCounts() {
  try {
    const items = await outboxAll();
    patchState({ pending: items.filter((i) => !i.error).length, failed: items.filter((i) => i.error).length });
  } catch {
    /* storage unavailable */
  }
}

async function remember(u: URL, status: number, contentType: string, body: string) {
  if (body.length > MAX_CACHE_BYTES || !/json/i.test(contentType)) return;
  try {
    await cachePut({ key: keyOf(u), status, contentType, body, savedAt: Date.now() });
  } catch {
    /* quota or private mode: the page still works online */
  }
}

// ------------------------------------------------------------------ offline answers

async function offlineGet(u: URL) {
  const own = await answerFromDataset(u.pathname, u.searchParams).catch(() => null);
  if (own) return { ...own, savedAt: 0 };
  const hit = await cacheGet(keyOf(u)).catch(() => undefined);
  if (hit) return { status: hit.status, body: hit.body, savedAt: hit.savedAt };
  return {
    status: 503,
    savedAt: 0,
    body: JSON.stringify({
      message: 'Not saved for offline use yet. Open this page once while online (or switch to Offline mode while online).',
      error: 'OFFLINE_NOT_SAVED',
    }),
  };
}

async function offlineChange(method: string, u: URL, rawBody: string | null) {
  let body: Record<string, unknown> = {};
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
    } catch {
      /* not JSON: queued as sent */
    }
  }

  return serial(async () => {
    const items = await outboxAll();
    const last = u.pathname.split('/').pop() ?? '';

    // Editing or deleting something that was created offline and not sent yet: change the
    // queued creation instead of queueing a second request for an id the server never saw.
    if (last.startsWith('offline-') && method !== 'POST') {
      const created = items.find((i) => i.tempId === last);
      if (created?.id != null) {
        if (method === 'DELETE') {
          for (const i of items) if (i.tempId === last || i.url.includes(last)) await outboxRemove(i.id!);
        } else {
          let prev: Record<string, unknown> = {};
          try {
            prev = JSON.parse(created.body ?? '{}');
          } catch {
            /* keep empty */
          }
          await outboxPut({ ...created, body: JSON.stringify({ ...prev, ...body }) });
        }
        const local = await applyMutation(method, u, body);
        await refreshCounts();
        return { status: local.status, body: JSON.stringify(local.json) };
      }
    }

    const tempId = method === 'POST' ? `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` : undefined;
    const local = await applyMutation(method, u, body, tempId);
    await outboxAdd({ method, url: keyOf(u), body: rawBody, tempId, createdAt: Date.now() });
    await refreshCounts();
    return { status: local.status, body: JSON.stringify(local.json) };
  });
}

async function offlineAnswer(method: string, u: URL, rawBody: string | null | undefined, bodyIsText: boolean) {
  if (method === 'GET' || method === 'HEAD') return offlineGet(u);
  if (rawBody != null && !bodyIsText) {
    return { status: 503, savedAt: 0, body: JSON.stringify({ message: 'Files and uploads need the internet. Switch to Online mode.', error: 'OFFLINE_UPLOAD' }) };
  }
  const r = await offlineChange(method, u, rawBody ?? null);
  return { ...r, savedAt: 0 };
}

// ------------------------------------------------------------------ install

export function installOfflineLayer() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  realFetch = window.fetch.bind(window);
  const original = realFetch;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const isReq = typeof Request !== 'undefined' && input instanceof Request;
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = sameOriginApi(raw);
    if (!u || (isReq && init === undefined && (input as Request).method !== 'GET')) return original(input, init);

    const method = (init?.method ?? (isReq ? (input as Request).method : 'GET')).toUpperCase();

    if (!isOfflineMode()) {
      const res = await original(input, init);
      if (method === 'GET' && res.ok) {
        const type = res.headers.get('content-type') ?? '';
        res
          .clone()
          .text()
          .then((t) => remember(u, res.status, type, t))
          .catch(() => undefined);
      }
      return res;
    }

    const body = init?.body;
    const r = await offlineAnswer(method, u, typeof body === 'string' ? body : (body as unknown) == null ? null : '[binary]', typeof body === 'string' || body == null);
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', ...(r.savedAt ? { 'X-Offline-Saved-At': String(r.savedAt) } : {}) } });
  };

  // axios uses XMLHttpRequest by default, which fetch cannot see: give it the same behaviour.
  const xhr = axios.getAdapter('xhr') as AxiosAdapter;
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const full = axios.getUri(config);
    const u = sameOriginApi(full);
    const method = (config.method ?? 'get').toUpperCase();
    if (!u) return xhr(config);

    if (!isOfflineMode()) {
      const res = await xhr(config);
      if (method === 'GET' && res.status >= 200 && res.status < 300 && res.data !== undefined) {
        const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
        remember(u, res.status, 'application/json', text);
      }
      return res;
    }

    const data = config.data;
    const text = data == null ? null : typeof data === 'string' ? data : data instanceof FormData ? '[binary]' : JSON.stringify(data);
    const r = await offlineAnswer(method, u, text, !(data instanceof FormData));
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.body);
    } catch {
      parsed = r.body;
    }
    const response = { data: parsed, status: r.status, statusText: r.status < 300 ? 'OK' : 'Offline', headers: {}, config, request: {} };
    if (r.status >= 200 && r.status < 300) return response;
    throw new AxiosError(`Request failed with status code ${r.status}`, AxiosError.ERR_BAD_RESPONSE, config, {}, response);
  };
}

// ------------------------------------------------------------------ network check

async function networkAvailable(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const res = await (realFetch ?? fetch)('/api/health', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(timer);
    return res.status > 0; // any answer at all means the network is there
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Sync

export type SyncOutcome = 'done' | 'nothing' | 'no-network' | 'auth' | 'server';

function realIdOf(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  if (typeof o._id === 'string') return o._id;
  if (typeof o.id === 'string') return o.id;
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>)._id === 'string') return (v as Record<string, unknown>)._id as string;
  }
  return null;
}

export async function syncNow(): Promise<SyncOutcome> {
  if (getState().syncing) return 'nothing';
  patchState({ syncing: true, notice: { text: 'Checking the network…', tone: 'info' } });
  try {
    if (!(await networkAvailable())) {
      patchState({ notice: { text: 'No network. Turn on the internet, then press Sync again.', tone: 'warn' } });
      return 'no-network';
    }

    const send = realFetch ?? fetch;
    const items = (await outboxAll()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    let sent = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.error) continue;
      let res: Response;
      try {
        res = await send(item.url, {
          method: item.method,
          headers: item.body != null ? { 'Content-Type': 'application/json' } : undefined,
          body: item.body ?? undefined,
          credentials: 'same-origin',
          cache: 'no-store',
        });
      } catch {
        patchState({ notice: { text: `Lost the network after sending ${sent} change(s). Press Sync again.`, tone: 'warn' } });
        await refreshCounts();
        return 'no-network';
      }

      if (res.status === 401) {
        patchState({ notice: { text: 'Your login has expired. Log in again while online, then press Sync.', tone: 'warn' } });
        await refreshCounts();
        return 'auth';
      }
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }

      if (res.ok) {
        sent++;
        await outboxRemove(item.id!);
        if (item.tempId) {
          const real = realIdOf(json);
          if (real) {
            // Later queued changes that mention the made-up id now use the real one.
            for (const later of items.slice(i + 1)) {
              later.url = later.url.split(item.tempId).join(real);
              if (later.body) later.body = later.body.split(item.tempId).join(real);
              await outboxPut(later);
            }
          }
        }
      } else if (res.status >= 500 || res.status === 408 || res.status === 429) {
        patchState({ notice: { text: 'The server had a problem. Your changes are kept; press Sync again in a moment.', tone: 'warn' } });
        await refreshCounts();
        return 'server';
      } else {
        const msg = (json as { message?: string; error?: string } | null)?.message ?? (json as { error?: string } | null)?.error ?? `Refused (${res.status})`;
        await outboxPut({ ...item, error: msg });
      }
    }

    await refreshCounts();
    await refreshSavedData();
    const { failed } = getState();
    patchState({
      lastSync: new Date().toISOString(),
      notice: failed
        ? { text: `Synced ${sent}. ${failed} change(s) were refused by the server (see Sync details).`, tone: 'warn' }
        : { text: sent ? `Synced ${sent} change(s).` : 'Everything is already up to date.', tone: 'ok' },
    });
    return sent ? 'done' : 'nothing';
  } finally {
    patchState({ syncing: false });
  }
}

/** Re-downloads the saved copies so they match the server after a Sync. */
async function refreshSavedData() {
  const send = realFetch ?? fetch;
  await downloadDataset(send); // the whole Day Book, now including what was just synced
  const records = (await cacheAll()).filter((r) => r.key.startsWith('/api/')).sort((a, b) => b.savedAt - a.savedAt).slice(0, 150);
  let next = 0;
  const worker = async () => {
    while (next < records.length) {
      const rec = records[next++];
      try {
        const res = await send(rec.key, { credentials: 'same-origin', cache: 'no-store' });
        if (res.ok) await cachePut({ ...rec, body: await res.text(), savedAt: Date.now() });
      } catch {
        /* keep the older copy */
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

export async function discardFailed() {
  for (const i of await outboxAll()) if (i.error && i.id != null) await outboxRemove(i.id);
  await refreshCounts();
}

export async function listFailed(): Promise<OutboxItem[]> {
  return (await outboxAll()).filter((i) => i.error);
}

// ------------------------------------------------------------------ getting ready for offline

const PAGES = [
  '/', '/loan', '/collection-book', '/day-book', '/deposit-ledger', '/loan-wedger', '/payment-dashboard',
  '/month-wise-yearly-collection', '/financial-statement', '/overdue-dashboard', '/crediter-or-depositor',
  '/document-details', '/gajanand-forms', '/print-head', '/keyboard-shortcut', '/admin',
];
const LISTS = [
  '/api/loans', '/api/loans?allAccounts=true', '/api/loansDoc', '/api/notes', '/api/cheques', '/api/extra-cash',
  '/api/obsoleteLoans', '/api/users', '/api/payments?totalReceivedAmount=true', '/api/payments?totalPerAccount=true',
  '/api/loans?totalAmount=true', '/api/loans?overallTotal=true', '/api/loans?monthlyTotal=true',
  '/api/loans?monthlyAccountCount=true', '/api/loans?dailyTotal=true', '/api/loans?dailyAccountCount=true',
];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Needs the network: saves the pages, their scripts and the main data on this computer. */
export async function prepareForOffline(): Promise<boolean> {
  if (!(await networkAvailable())) return false;
  const send = realFetch ?? fetch;
  patchState({ preparing: true, notice: { text: 'Saving data on this computer for offline use…', tone: 'info' } });
  try {
    const today = new Date();
    const days = Array.from({ length: 30 }, (_, i) => ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
    // The whole Day Book (all dates) is saved as one piece; the rest is saved screen by screen.
    await downloadDataset(send);
    const api = [...LISTS, ...days.map((d) => `/api/payments?date=${d}`)];

    const assets = new Set<string>();
    const queue: Array<() => Promise<void>> = [];
    for (const p of PAGES) {
      queue.push(async () => {
        try {
          const res = await send(p, { credentials: 'same-origin' });
          if (!res.ok || res.redirected) return;
          const html = await res.text();
          for (const m of html.matchAll(/(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s<>)]+?\.(?:js|css|woff2?)/g)) {
            assets.add(m[0].startsWith('/_next/') ? m[0] : `/_next/${m[0]}`);
          }
        } catch {
          /* page not available */
        }
      });
    }
    for (const a of api) {
      queue.push(async () => {
        try {
          const res = await send(a, { credentials: 'same-origin', cache: 'no-store' });
          if (res.ok) {
            const u = new URL(a, window.location.href);
            await remember(u, res.status, res.headers.get('content-type') ?? '', await res.text());
          }
        } catch {
          /* keep going */
        }
      });
    }
    const pool = async () => {
      while (queue.length) await queue.shift()!();
    };
    await Promise.all([pool(), pool(), pool(), pool()]);

    // Every account's loan and payment history (Deposit Ledger, Loan Ledger).
    try {
      const accounts = await cacheGet('/api/loans?allAccounts=true');
      const list: Array<{ accountNo?: string }> = accounts ? JSON.parse(accounts.body) : [];
      const nos = [...new Set(list.map((l) => l.accountNo).filter((n): n is string => !!n))];
      let done = 0;
      const accountWorker = async () => {
        while (nos.length) {
          const no = nos.shift()!;
          for (const a of [`/api/loans/${no}`, `/api/payment-history/${no}`]) {
            try {
              const res = await send(a, { credentials: 'same-origin', cache: 'no-store' });
              if (res.ok) await remember(new URL(a, window.location.href), res.status, res.headers.get('content-type') ?? '', await res.text());
            } catch {
              /* skip this account */
            }
          }
          if (++done % 25 === 0) patchState({ notice: { text: `Saving accounts… ${done} done`, tone: 'info' } });
        }
      };
      await Promise.all([accountWorker(), accountWorker(), accountWorker(), accountWorker()]);
    } catch {
      /* the lists above are still saved */
    }

    // Scripts and styles the pages need (the service worker keeps them).
    const list = [...assets];
    let n = 0;
    const assetPool = async () => {
      while (n < list.length) {
        const a = list[n++];
        try {
          await send(a);
        } catch {
          /* ignore */
        }
      }
    };
    await Promise.all([assetPool(), assetPool(), assetPool(), assetPool()]);
    return true;
  } finally {
    patchState({ preparing: false });
  }
}

export { refreshCounts };
