import { cacheGet, cachePut } from './db';
import { fromPaise, toPaise } from '@/lib/daybook/money';
import { istToday } from '@/lib/daybook/istDate';
import type {
  CollectionDay,
  CollectionResponse,
  DaybookEntryView,
  DaybookListResponse,
  DaybookOfflineData,
  DayTotal,
  Totals,
} from '@/lib/daybook/types';

// The whole Day Book kept on this computer. In Offline mode every date and range is worked
// out from it with the same rules the server uses, so old data stays available and new
// changes show up in the totals and balances straight away.

const KEY = '/__dataset/daybook';
const LOAN_CATEGORY = 'L loan';
const EXTRA_CASH_CATEGORY = 'Extra Cash';
let memo: DaybookOfflineData | null | undefined;

export async function loadDataset(): Promise<DaybookOfflineData | null> {
  if (memo !== undefined) return memo;
  try {
    const rec = await cacheGet(KEY);
    memo = rec ? (JSON.parse(rec.body) as DaybookOfflineData) : null;
  } catch {
    memo = null;
  }
  return memo;
}

export async function saveDataset(ds: DaybookOfflineData): Promise<void> {
  memo = ds;
  await cachePut({ key: KEY, status: 200, contentType: 'application/json', body: JSON.stringify(ds), savedAt: Date.now() });
}

/** Downloads the whole Day Book. Needs the network. */
export async function downloadDataset(send: typeof fetch): Promise<boolean> {
  try {
    const res = await send('/api/daybook/offline-data', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return false;
    await saveDataset((await res.json()) as DaybookOfflineData);
    return true;
  } catch {
    return false;
  }
}

function totalsOf(entries: Pick<DaybookEntryView, 'type' | 'amount'>[]): Totals {
  let income = 0;
  let expense = 0;
  for (const e of entries) {
    if (e.type === 'income') income += toPaise(e.amount);
    else expense += toPaise(e.amount);
  }
  return { income: fromPaise(income), expense: fromPaise(expense), net: fromPaise(income - expense), count: entries.length };
}

const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);

export function buildList(ds: DaybookOfflineData, from: string, to: string): DaybookListResponse {
  const inRange = (d: string) => d >= from && d <= to;
  const entries = [...ds.entries.filter((e) => inRange(e.date)), ...ds.loanRows.filter((e) => inRange(e.date))].sort(byDate);
  const totals = totalsOf(entries);

  const byDay = new Map<string, DaybookEntryView[]>();
  for (const e of entries) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const days: DayTotal[] = [...byDay].map(([date, list]) => ({ date, ...totalsOf(list) }));

  const setting = ds.setting;
  let balance: DaybookListResponse['balance'] = null;
  if (setting && from >= setting.asOfDate) {
    let income = 0;
    let expense = 0;
    let loan = 0;
    for (const e of [...ds.entries, ...ds.loanRows]) {
      if (e.date < setting.asOfDate || e.date >= from) continue;
      const p = toPaise(e.amount);
      if (e.type === 'income') income += p;
      else if (e.category === LOAN_CATEGORY) loan += p;
      else expense += p;
    }
    const opening = toPaise(setting.openingBalance) + income - expense - loan;
    balance = {
      opening: fromPaise(opening),
      closing: fromPaise(opening + toPaise(totals.net)),
      before: { income: fromPaise(income), expense: fromPaise(expense), loan: fromPaise(loan) },
    };
  }

  const categories = new Set<string>(ds.entries.map((e) => e.category));
  for (const e of ds.loanRows) if (inRange(e.date)) categories.add(e.category || LOAN_CATEGORY);

  return {
    from,
    to,
    today: istToday(),
    entries,
    totals,
    days,
    balance,
    setting,
    categories: [...categories].filter(Boolean).sort((a, b) => a.localeCompare(b)),
  };
}

export function buildCollection(ds: DaybookOfflineData, from: string, to: string): CollectionResponse {
  const rows = ds.payments.filter((p) => p.date >= from && p.date <= to);
  const perDay = new Map<string, { total: number; count: number }>();
  let total = 0;
  for (const p of rows) {
    const cur = perDay.get(p.date) ?? { total: 0, count: 0 };
    cur.total += toPaise(p.amount);
    cur.count += 1;
    perDay.set(p.date, cur);
    total += toPaise(p.amount);
  }
  const days: CollectionDay[] = [...perDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, total: fromPaise(v.total), count: v.count }));

  let beforeFrom = 0;
  const setting = ds.setting;
  if (setting && from >= setting.asOfDate) {
    for (const p of ds.payments) if (p.date >= setting.asOfDate && p.date < from) beforeFrom += toPaise(p.amount);
  }

  return {
    from,
    to,
    total: fromPaise(total),
    count: rows.length,
    days,
    payments: from === to ? rows.map(({ _id, accountNo, name, amount, time }) => ({ _id, accountNo, name, amount, time })) : null,
    beforeFrom: fromPaise(beforeFrom),
  };
}

const ok = (json: unknown, status = 200) => ({ status, body: JSON.stringify(json) });

/** Answers an offline GET for the Day Book from the saved history, or null if there is none. */
export async function answerFromDataset(path: string, params: URLSearchParams): Promise<{ status: number; body: string } | null> {
  const isList = path === '/api/daybook';
  const isCollection = path === '/api/daybook/collection';
  const entryMatch = /^\/api\/daybook\/entries\/([^/]+)$/.exec(path);
  if (!isList && !isCollection && !entryMatch && path !== '/api/daybook/settings') return null;
  const ds = await loadDataset();
  if (!ds) return null;

  if (entryMatch) {
    const e = ds.entries.find((x) => x._id === entryMatch[1]);
    return e ? ok({ entry: e }) : ok({ message: 'This entry no longer exists.', code: 'NOT_FOUND' }, 404);
  }
  if (path === '/api/daybook/settings') return ok({ setting: ds.setting });

  const today = istToday();
  const from = params.get('from') || today;
  const to = params.get('to') || from;
  return ok(isList ? buildList(ds, from, to) : buildCollection(ds, from, to));
}

/** Applies an offline Day Book change to the saved history. Returns null when there is no saved history. */
export async function mutateDataset(
  method: string,
  segs: string[],
  body: Record<string, unknown>,
  tempId?: string
): Promise<{ status: number; json: unknown } | null> {
  const ds = await loadDataset();
  if (!ds) return null;
  const now = new Date().toISOString();

  if (segs[2] === 'settings') {
    ds.setting =
      method === 'DELETE'
        ? null
        : {
            openingBalance: Number(body.openingBalance),
            asOfDate: String(body.asOfDate),
            updatedBy: '',
            updatedAt: now,
          };
    await saveDataset(ds);
    return { status: 200, json: { setting: ds.setting, offline: true } };
  }

  const id = segs[3] ?? null;
  const old = id ? ds.entries.find((e) => e._id === id) : undefined;
  if (method === 'DELETE') {
    ds.entries = ds.entries.filter((e) => e._id !== id);
    await saveDataset(ds);
    return { status: 200, json: { ok: true, offline: true } };
  }

  const entry: DaybookEntryView = {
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
  ds.entries = [...ds.entries.filter((e) => e._id !== entry._id), entry].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  await saveDataset(ds);
  return { status: method === 'POST' ? 201 : 200, json: { entry, offline: true } };
}

/**
 * A loan saved offline appears in the Day Book as an "L loan" expense on its loan date, like
 * the server does once it is synced. Editing the loan's amount changes that row.
 */
export async function loanToDataset(method: string, body: Record<string, unknown>, tempId?: string): Promise<void> {
  const ds = await loadDataset();
  if (!ds) return;
  const accountNo = String(body.accountNo ?? '');
  const tag = `Loan given · A/C ${accountNo}`;
  const amount = Number(body.amount);
  if (method === 'POST') {
    const d = new Date(String(body.date ?? ''));
    if (isNaN(d.getTime()) || !(amount > 0)) return;
    const day = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // the loan date in India
    const now = new Date().toISOString();
    const name = String(body.holderName ?? '');
    ds.loanRows = [
      ...ds.loanRows,
      {
        _id: `loan-${tempId ?? Date.now()}`,
        date: day,
        type: 'expense' as const,
        category: LOAN_CATEGORY,
        description: `${tag}${name ? ` · ${name}` : ''}`,
        amount,
        createdBy: '',
        createdAt: now,
        updatedBy: '',
        updatedAt: now,
        readOnly: true,
      },
    ].sort((a, b) => a.date.localeCompare(b.date));
  } else if (method === 'PUT' && amount > 0) {
    const mine = ds.loanRows.filter((r) => r.description === tag || r.description.startsWith(`${tag} · `));
    const d = new Date(String(body.date ?? ''));
    const day = isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const same = day ? mine.find((r) => r.date === day) : mine[mine.length - 1];
    if (same) {
      // Edited on the same loan date: that row follows the edit.
      ds.loanRows = ds.loanRows.map((r) => (r === same ? { ...r, amount } : r));
    } else if (day) {
      // A new loan date for this account (given again / renewed): a new row, earlier rows stay.
      await loanToDataset('POST', body, `${tempId ?? Date.now()}-${day}`);
      return;
    } else return;
  } else return;
  await saveDataset(ds);
}

/** A collection payment taken out of the Day Book (Delete in its Collection Book popup). */
export async function removeDatasetPayment(id: string): Promise<void> {
  const ds = await loadDataset();
  if (!ds) return;
  ds.payments = ds.payments.filter((p) => p._id !== id);
  await saveDataset(ds);
}

/** An "L loan" row taken out of the Day Book (its Delete button). */
export async function removeDatasetLoanRow(rowId: string): Promise<void> {
  const ds = await loadDataset();
  if (!ds) return;
  ds.loanRows = ds.loanRows.filter((r) => r._id !== rowId);
  await saveDataset(ds);
}

/** Extra cash added or deleted offline shows in the Day Book straight away (as income). */
export async function extraCashToDataset(method: string, body: Record<string, unknown>, id: string): Promise<void> {
  const ds = await loadDataset();
  if (!ds) return;
  const rowId = `extra-${id}`;
  if (method === 'DELETE') {
    ds.loanRows = ds.loanRows.filter((r) => r._id !== rowId);
  } else if (method === 'POST') {
    const amount = Number(body.amount);
    const date = String(body.date ?? '');
    if (!(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const label: Record<string, string> = { daily: 'Daily', monthly: 'Monthly', pending: 'Pending' };
    const now = new Date().toISOString();
    ds.loanRows = [
      ...ds.loanRows,
      {
        _id: rowId,
        date,
        type: 'income' as const,
        category: EXTRA_CASH_CATEGORY,
        description: `Extra cash · ${label[String(body.loanType)] ?? String(body.loanType ?? '')} ${String(body.category ?? '').trim()} · ${String(body.name ?? '').trim()}`,
        amount,
        createdBy: '',
        createdAt: now,
        updatedBy: '',
        updatedAt: now,
        readOnly: true,
      },
    ].sort((a, b) => a.date.localeCompare(b.date));
  } else return;
  await saveDataset(ds);
}
