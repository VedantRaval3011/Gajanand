'use client';
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { cacheAll, cacheGet, cachePut, outboxAdd, outboxAll, outboxPut, outboxRemove, type OutboxItem } from './db';
import { applyMutation } from './patch';
import { answerFromDataset, downloadDataset, loadDataset } from './localDaybook';
import { answerFromRaw, downloadRaw, RAW_URL, savedDayRows } from './localQueries';
import { getState, isOfflineMode, patchState, type SaveReport } from './mode';

// Online mode: requests go to the server as always, and every API GET answer is also kept on
// this computer. Offline mode: GETs are answered from that saved copy and changes are queued
// until Sync, so nothing needs the network. Pages are not changed: this sits under fetch/axios.

const SKIP_PREFIXES = ['/api/auth', '/api/health', '/api/shared-files', '/api/sync-collection', '/api/offline/raw'];
const MAX_CACHE_BYTES = 25_000_000;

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
// Pages add a throw-away value (?_=… or &timestamp=…) to force a fresh answer. It is left out of
// the saved copy's name, otherwise a page opened again offline would never find what was saved.
const BUSTERS = ['_', 'timestamp', 't', 'ts'];
const cacheKey = (u: URL) => {
  if (!BUSTERS.some((b) => u.searchParams.has(b))) return keyOf(u);
  const q = new URLSearchParams(u.search);
  for (const b of BUSTERS) q.delete(b);
  const rest = q.toString();
  return u.pathname + (rest ? `?${rest}` : '');
};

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
    await cachePut({ key: cacheKey(u), status, contentType, body, savedAt: Date.now() });
  } catch {
    /* quota or private mode: the page still works online */
  }
}

// ------------------------------------------------------------------ offline answers

async function offlineGet(u: URL) {
  const own = await answerFromDataset(u.pathname, u.searchParams).catch(() => null);
  if (own) return { ...own, savedAt: 0 };
  const hit = await cacheGet(cacheKey(u)).catch(() => undefined);
  // Worked out from all the saved records (any account range, date or file). Used unless the
  // page's own saved copy is newer and nothing was changed offline that it would miss.
  const computed = await answerFromRaw(u.pathname, u.searchParams).catch(() => null);
  if (computed && (!hit || computed.overlaid || computed.savedAt >= hit.savedAt)) {
    return { status: computed.status, body: computed.body, savedAt: computed.savedAt };
  }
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

    // A collection payment entered offline (id "<made-up id>~<account>"): deleting it takes that
    // account's row out of the day's queued saves instead of asking the server to delete it.
    if (u.pathname.startsWith('/api/payments/offline-') && method === 'DELETE') {
      const [tid, acc] = decodeURIComponent(last).split('~');
      const first = items.find((i) => i.tempId === tid);
      let day = '';
      try {
        day = String(JSON.parse(first?.body ?? '{}').paymentDate ?? '').slice(0, 10);
      } catch {
        /* keep empty */
      }
      for (const i of items) {
        if (i.method !== 'POST' || i.url.split('?')[0] !== '/api/payments' || !i.body) continue;
        try {
          const b = JSON.parse(i.body);
          if (String(b.paymentDate ?? '').slice(0, 10) !== day || !Array.isArray(b.payments)) continue;
          b.payments = b.payments.filter((p: { accountNo?: unknown }) => String(p.accountNo ?? '').trim() !== acc);
          if (b.payments.length) await outboxPut({ ...i, body: JSON.stringify(b) });
          else await outboxRemove(i.id!);
        } catch {
          /* leave it */
        }
      }
      await refreshCounts();
      return { status: 200, body: JSON.stringify({ message: 'Payment deleted successfully', offline: true }) };
    }

    // Editing or deleting something that was created offline and not sent yet: change the
    // queued creation instead of queueing a second request for an id the server never saw.
    // (Not for the Day Book's own copy of a loan: taking it out of the Day Book must not
    // cancel the loan itself. That delete is queued and gets the real id on Sync.)
    if (last.startsWith('offline-') && method !== 'POST' && !u.pathname.startsWith('/api/daybook/loans/')) {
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
    // Payments shown offline carry made-up ids; the server knows them by account and day.
    if (method === 'POST' && u.pathname === '/api/payments' && Array.isArray(body.payments) && rawBody) {
      const clean = { ...body, payments: (body.payments as Record<string, unknown>[]).map((p) => (String(p._id ?? '').startsWith('offline-') ? { ...p, _id: undefined } : p)) };
      rawBody = JSON.stringify(clean);
      body = clean;
    }
    const local = await applyMutation(method, u, body, tempId);
    // Refused on this computer (e.g. that account number is already taken): nothing to send later.
    if (local.status >= 400) return { status: local.status, body: JSON.stringify(local.json) };
    await outboxAdd({ method, url: keyOf(u), body: rawBody, tempId, createdAt: Date.now() });
    await refreshCounts();
    if (method === 'POST' && u.pathname === '/api/payments' && Array.isArray(body.payments)) {
      // Answer like the server: the day's saved rows for these accounts (the Collection Book
      // puts them straight back on screen; an empty list left the page blank).
      const payments = await savedDayRows(body, tempId!).catch(() => []);
      return { status: 201, body: JSON.stringify({ message: 'Payments saved offline', payments, offline: true }) };
    }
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
  await downloadRaw(send); // every record behind the other pages
  const records = (await cacheAll()).filter((r) => r.key.startsWith('/api/')).sort((a, b) => b.savedAt - a.savedAt).slice(0, 400);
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

// ------------------------------------------------------------------ saving everything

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
  '/api/loans/next-account', '/api/loansDoc', '/api/loanPayments',
];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const lastDays = (n: number) => {
  const t = new Date();
  return Array.from({ length: n }, (_, i) => ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - i)));
};

/** Downloads one API URL and keeps it. A 404 is kept too (it is the true answer: "nothing there"). */
async function fetchAndKeep(url: string): Promise<boolean> {
  const send = realFetch ?? fetch;
  try {
    const res = await send(url, { credentials: 'same-origin', cache: 'no-store' });
    if (res.status >= 500 || res.status === 401 || res.status === 403) return false;
    const text = await res.text();
    const u = new URL(url, window.location.href);
    await remember(u, res.status, res.headers.get('content-type') ?? 'application/json', text);
    return !!(await cacheGet(cacheKey(u)).catch(() => undefined)); // really on this computer?
  } catch {
    return false;
  }
}

async function runPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: size }, worker));
}

/**
 * Saves the app's data on this computer so Offline mode has it.
 * 'full' = everything (first time, or "Update saved data"); 'light' = what changes day to day.
 * Every item is checked to really be stored; the ones that were not are listed so they can be retried.
 */
export async function saveAllData(kind: 'full' | 'light'): Promise<SaveReport | 'no-network'> {
  if (!(await networkAvailable())) return 'no-network';
  const send = realFetch ?? fetch;
  const failed: string[] = [];
  let total = 0;
  let saved = 0;
  const progress = (label: string, done: number, of: number) => patchState({ progress: { label, done, total: of } });
  patchState({ preparing: true });

  try {
    // 1. The whole Day Book.
    progress('Day Book (all dates)', 0, 1);
    total++;
    if (await downloadDataset(send)) saved++;
    else failed.push('/api/daybook/offline-data');

    // 1b. Every record behind the other pages (accounts, payments, files, notes, extra cash),
    // so any account range or date can be shown offline, not only pages opened before.
    progress('All accounts and payments', 0, 1);
    total++;
    if (await downloadRaw(send)) saved++;
    else failed.push(RAW_URL);

    // 2. Lists and totals.
    const step = async (label: string, urls: string[]) => {
      const list = [...new Set(urls)];
      let done = 0;
      total += list.length;
      progress(label, 0, list.length);
      await runPool(list, 6, async (u) => {
        if (await fetchAndKeep(u)) saved++;
        else failed.push(u);
        if (++done % 10 === 0 || done === list.length) progress(label, done, list.length);
      });
    };
    await step('Loans, notes, cheques, users…', LISTS);

    // 3. Everything that depends on those: dates, months, accounts.
    const accountsRec = await cacheGet('/api/loans?allAccounts=true').catch(() => undefined);
    let accounts: string[] = [];
    try {
      const rows: Array<{ accountNo?: string }> = accountsRec ? JSON.parse(accountsRec.body) : [];
      accounts = [...new Set(rows.map((r) => r.accountNo).filter((n): n is string => !!n))];
    } catch {
      /* no account list */
    }
    const ds = await loadDataset();
    const payDates = new Set<string>(ds?.payments.map((p) => p.date) ?? []);
    const recent = lastDays(30);
    const today = new Date();
    const prev = new Date(today.getFullYear(), today.getMonth() - 1, 1);

    if (kind === 'full') {
      for (const d of recent) payDates.add(d);
      const months = new Set<string>([...payDates].map((d) => d.slice(0, 7)));
      const years = new Set<string>([...months].map((m) => m.slice(0, 4)));
      await step('Collection Book (every day)', [...payDates].map((d) => `/api/payments?date=${d}`));
      await step('Monthly reports', [
        ...[...months].map((m) => `/api/payment-history/data?year=${m.slice(0, 4)}&month=${m.slice(5, 7)}`),
        ...[...years].map((y) => `/api/payment-history?year=${y}`),
      ]);
      await step('Overdue and sync log', recent.flatMap((d) => [`/api/overdue?date=${d}`, `/api/sync-log?date=${d}`]));
      await step('Every account', accounts.flatMap((no) => [`/api/loans/${no}`, `/api/payment-history/${no}`]));
    } else {
      await step('Recent days', [
        ...recent.map((d) => `/api/payments?date=${d}`),
        `/api/payment-history/data?year=${today.getFullYear()}&month=${pad(today.getMonth() + 1)}`,
        `/api/payment-history/data?year=${prev.getFullYear()}&month=${pad(prev.getMonth() + 1)}`,
        `/api/payment-history?year=${today.getFullYear()}`,
        `/api/overdue?date=${recent[0]}`,
        `/api/sync-log?date=${recent[0]}`,
      ]);
    }

    // 4. Pages and their scripts, so the screens open without the network (service worker keeps them).
    if (kind === 'full') {
      const assets = new Set<string>();
      let done = 0;
      progress('Pages', 0, PAGES.length);
      await runPool(PAGES, 4, async (p) => {
        try {
          const res = await send(p, { credentials: 'same-origin' });
          if (res.ok && !res.redirected) {
            const html = await res.text();
            for (const m of html.matchAll(/(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s<>)]+?\.(?:js|css|woff2?)/g)) {
              assets.add(m[0].startsWith('/_next/') ? m[0] : `/_next/${m[0]}`);
            }
          }
        } catch {
          /* page not reachable: it still opens from the browser's own copy if it was visited */
        }
        progress('Pages', ++done, PAGES.length);
      });
      const list = [...assets];
      done = 0;
      progress('Scripts and styles', 0, list.length);
      await runPool(list, 6, async (a) => {
        try {
          await send(a);
        } catch {
          /* ignore */
        }
        if (++done % 10 === 0) progress('Scripts and styles', done, list.length);
      });
    }

    const report: SaveReport = { total, saved, failed, kind, at: new Date().toISOString() };
    patchState({ report, savedAt: failed.length < total ? report.at : null });
    return report;
  } finally {
    patchState({ preparing: false, progress: null });
  }
}

/** Tries again only the items that could not be saved. */
export async function retryFailed(report: SaveReport): Promise<SaveReport> {
  const still: string[] = [];
  const send = realFetch ?? fetch;
  patchState({ preparing: true });
  try {
    let done = 0;
    await runPool(report.failed, 4, async (u) => {
      const ok = u === '/api/daybook/offline-data' ? await downloadDataset(send) : u === RAW_URL ? await downloadRaw(send) : await fetchAndKeep(u);
      if (!ok) still.push(u);
      patchState({ progress: { label: 'Retrying', done: ++done, total: report.failed.length } });
    });
  } finally {
    patchState({ preparing: false, progress: null });
  }
  const next: SaveReport = { ...report, saved: report.total - still.length, failed: still, at: new Date().toISOString() };
  patchState({ report: next });
  return next;
}

export { refreshCounts };
