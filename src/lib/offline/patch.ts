import { cacheAll, cacheDelete, cachePut, type CachedResponse } from './db';
import type { DaybookEntryView, DaybookListResponse, DayTotal, Totals } from '@/lib/daybook/types';
import { extraCashToDataset, loanToDataset, mutateDataset, removeDatasetLoanRow, removeDatasetPayment } from './localDaybook';
import { instalmentOf, localLoans } from './localQueries';

// Applies a change made in Offline mode to the saved copies of the pages' data, so the
// screens show it straight away. The same change is queued and sent to the server on Sync.

export interface LocalResult {
  status: number;
  json: unknown;
}

type Json = Record<string, unknown>;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pathOf = (key: string) => key.split('?')[0];
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

async function save(rec: CachedResponse, json: unknown) {
  await cachePut({ ...rec, body: JSON.stringify(json) });
}

// ---------------------------------------------------------------- Day Book

const LOAN_CATEGORY = 'L loan';

function totalsOf(entries: DaybookEntryView[]): Totals {
  let income = 0;
  let expense = 0;
  for (const e of entries) {
    if (e.type === 'income') income += e.amount;
    else expense += e.amount;
  }
  return { income: r2(income), expense: r2(expense), net: r2(income - expense), count: entries.length };
}

function change(resp: DaybookListResponse, e: DaybookEntryView, sign: 1 | -1): DaybookListResponse {
  const next: DaybookListResponse = JSON.parse(JSON.stringify(resp));
  if (e.date >= next.from && e.date <= next.to) {
    next.entries =
      sign > 0
        ? [...next.entries, e].sort((a, b) => a.date.localeCompare(b.date))
        : next.entries.filter((x) => x._id !== e._id);
    next.totals = totalsOf(next.entries);
    const byDay = new Map<string, DaybookEntryView[]>();
    for (const x of next.entries) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x]);
    next.days = [...byDay].map(([date, list]): DayTotal => ({ date, ...totalsOf(list) }));
    if (sign > 0 && e.category && !next.categories.includes(e.category)) next.categories = [...next.categories, e.category].sort();
    if (next.balance) next.balance.closing = r2(next.balance.opening + next.totals.net);
  } else if (next.balance && next.setting && e.date < next.from && e.date >= next.setting.asOfDate) {
    const d = sign * (e.type === 'income' ? e.amount : -e.amount);
    next.balance.opening = r2(next.balance.opening + d);
    next.balance.closing = r2(next.balance.closing + d);
    const kind = e.type === 'income' ? 'income' : e.category === LOAN_CATEGORY ? 'loan' : 'expense';
    next.balance.before[kind] = r2(next.balance.before[kind] + sign * e.amount);
  }
  return next;
}

async function daybookEntry(method: string, id: string | null, body: Json, tempId?: string): Promise<LocalResult> {
  const caches = (await cacheAll()).filter((c) => c.key.startsWith('/api/daybook?'));
  const parsed = caches.map((c) => ({ rec: c, json: JSON.parse(c.body) as DaybookListResponse }));

  let old: DaybookEntryView | undefined;
  if (id) for (const p of parsed) old = old ?? p.json.entries?.find((x) => x._id === id);

  const now = new Date().toISOString();
  let next: DaybookEntryView | undefined;
  if (method === 'POST' || method === 'PUT') {
    next = {
      _id: id ?? tempId ?? `offline-${Date.now()}`,
      date: String(body.date ?? old?.date ?? ''),
      type: (body.type ?? old?.type ?? 'expense') as DaybookEntryView['type'],
      category: String(body.category ?? old?.category ?? ''),
      description: String(body.description ?? old?.description ?? ''),
      amount: Number(body.amount ?? old?.amount ?? 0),
      createdBy: old?.createdBy ?? '',
      createdAt: old?.createdAt ?? now,
      updatedBy: '',
      updatedAt: now,
    };
  }

  for (const p of parsed) {
    let resp = p.json;
    if (old) resp = change(resp, old, -1);
    if (next) resp = change(resp, next, 1);
    await save(p.rec, resp);
  }
  if (method === 'DELETE') return { status: 200, json: { ok: true, offline: true } };
  return { status: method === 'POST' ? 201 : 200, json: { entry: next, offline: true } };
}

// ---------------------------------------------------------------- every other screen

const AGGREGATE = /[?&](totalAmount|overallTotal|monthlyTotal|dailyTotal|monthlyAccountCount|dailyAccountCount|totalReceivedAmount|totalPerAccount)=true/;

const looksLikeId = (s: string) => /^[a-f0-9]{24}$/i.test(s) || /^offline-/.test(s) || /^\d+$/.test(s);

function sameRecord(o: unknown, id: string | null, body: Json, method: string): boolean {
  if (!isObj(o)) return false;
  if (id && (String(o._id) === id || String(o.accountNo) === id)) return true;
  return method !== 'POST' && body.accountNo != null && String(o.accountNo) === String(body.accountNo);
}

async function generic(method: string, url: URL, body: Json, tempId?: string): Promise<LocalResult> {
  const segs = url.pathname.split('/').filter(Boolean);
  const hasId = segs.length > 2 && looksLikeId(segs[segs.length - 1]);
  const base = hasId ? '/' + segs.slice(0, -1).join('/') : url.pathname;
  const id = hasId ? segs[segs.length - 1] : body._id != null ? String(body._id) : body.accountNo != null ? String(body.accountNo) : null;
  const created = { ...body, _id: tempId, offline: true };
  let merged: Json | null = null;

  for (const rec of await cacheAll()) {
    const path = pathOf(rec.key);
    // Totals and charts (?totalAmount=true, ?monthlyTotal=true …) are not lists of records:
    // they are worked out again from the saved records instead of having this one added.
    if (AGGREGATE.test(rec.key)) continue;
    let json: unknown;
    try {
      json = JSON.parse(rec.body);
    } catch {
      continue;
    }

    if (path === base) {
      // A list: the root array, or an array stored under a property.
      const patchList = (list: unknown[]): unknown[] => {
        if (method === 'POST') return [...list, created];
        if (method === 'DELETE') return list.filter((o) => !sameRecord(o, id, body, method));
        return list.map((o) => {
          if (!sameRecord(o, id, body, method)) return o;
          merged = { ...(o as Json), ...body };
          return merged;
        });
      };
      if (Array.isArray(json)) await save(rec, patchList(json));
      else if (isObj(json)) {
        const out: Json = { ...json };
        for (const [k, v] of Object.entries(json)) if (Array.isArray(v) && v.every(isObj)) out[k] = patchList(v);
        await save(rec, out);
      }
    } else if (id && (path === `${base}/${id}` || (body.accountNo != null && path === `${base}/${body.accountNo}`))) {
      // One record, fetched by its id.
      if (method === 'DELETE') await cacheDelete(rec.key);
      else if (method === 'PUT' && isObj(json)) {
        merged = { ...json, ...body };
        await save(rec, merged);
      }
    }
  }

  if (method === 'DELETE') return { status: 200, json: { success: true, message: 'Saved offline', offline: true } };
  if (method === 'POST') return { status: 201, json: created };
  return { status: 200, json: merged ?? { ...body, offline: true } };
}

export async function applyMutation(method: string, url: URL, body: Json, tempId?: string): Promise<LocalResult> {
  const segs = url.pathname.split('/').filter(Boolean);
  if (segs[1] === 'daybook' && (segs[2] === 'entries' || segs[2] === 'settings')) {
    // With the whole Day Book saved, change that: every date and balance then follows.
    const local = await mutateDataset(method, segs, body, tempId);
    if (local) return local;
  }
  if (segs[1] === 'daybook' && segs[2] === 'loans' && segs[3] && method === 'DELETE') {
    await removeDatasetLoanRow(`loan-${decodeURIComponent(segs[3])}`).catch(() => undefined);
    return { status: 200, json: { ok: true, offline: true } };
  }
  if (segs[1] === 'daybook' && segs[2] === 'collection' && segs[3] && method === 'DELETE') {
    await removeDatasetPayment(decodeURIComponent(segs[3])).catch(() => undefined);
    return { status: 200, json: { ok: true, offline: true } };
  }
  if (segs[1] === 'daybook' && segs[2] === 'entries') {
    return daybookEntry(method, segs[3] ?? null, body, tempId);
  }
  if (segs[1] === 'daybook' && segs[2] === 'settings') {
    return { status: 200, json: { offline: true, setting: method === 'DELETE' ? null : { ...body, updatedBy: '', updatedAt: new Date().toISOString() } } };
  }
  if (segs[1] === 'extra-cash' && ((method === 'POST' && !segs[2]) || (method === 'DELETE' && segs[2]))) {
    // Extra cash is Day Book income: keep the Day Book's saved copy in step.
    await extraCashToDataset(method, body, method === 'POST' ? (tempId ?? `offline-${Date.now()}`) : decodeURIComponent(segs[2])).catch(() => undefined);
  }
  if (url.pathname === '/api/payments' && method === 'POST' && Array.isArray(body.payments)) {
    // A day's collection: the Collection Book, totals and histories are worked out again
    // from the saved records with this change on top, so nothing is pasted into saved lists.
    return { status: 201, json: { message: 'Payments saved offline', payments: [], offline: true } };
  }
  if (url.pathname === '/api/loans' && (method === 'POST' || method === 'PUT')) {
    const loans = await localLoans().catch(() => null);
    const exists = loans?.some((l) => String(l.accountNo) === String(body.accountNo));
    // Same answers as the server, so the form shows the same messages offline.
    if (method === 'POST' && exists) return { status: 400, json: { message: 'Loan with this account number already exists' } };
    if (method === 'PUT' && loans && !exists) return { status: 404, json: { message: 'Loan not found' } };
    const full = method === 'POST' ? { ...body, instAmount: instalmentOf(body) } : body;
    await loanToDataset(method, full, tempId).catch(() => undefined); // the Day Book's "L loan" expense
    return generic(method, url, full, tempId);
  }
  return shaped(url.pathname, method, await generic(method, url, body, tempId));
}

/**
 * Pages read the saved record from the answer in the server's own shape ({ entry }, { note },
 * { payment }, { loan } …). Answering with a bare record left them with nothing (a blank page).
 */
function shaped(path: string, method: string, r: LocalResult): LocalResult {
  if (r.status >= 400 || !isObj(r.json)) return r;
  const rec = r.json as Json;
  const wrap = (key: string, extra: Json = {}) => ({ ...r, json: { ...extra, [key]: rec, offline: true } });
  if (path === '/api/extra-cash' && method === 'POST') return wrap('entry');
  if (path === '/api/notes' && method === 'POST') return wrap('note', { message: 'Note saved offline' });
  if ((path === '/api/loanPayments' && (method === 'POST' || method === 'PUT')) || (path.startsWith('/api/loanPayments/') && method === 'PUT')) {
    return wrap('payment');
  }
  if ((path === '/api/loansDoc' || path.startsWith('/api/loansDoc/')) && (method === 'POST' || method === 'PUT')) {
    return wrap('loan', { success: true, message: 'Loan saved offline' });
  }
  return r;
}
