import { cacheGet, cachePut, outboxAll } from './db';

// Every record the screens are built from (loans, files, loan payments, collection payments,
// notes, extra cash), kept on this computer. In Offline mode a page asking for any account
// range, date or file is worked out from it with the same rules the server uses, so nothing
// depends on that exact page having been opened online before. Changes made offline (still
// waiting for Sync) are laid on top, so they show up straight away.

type Json = Record<string, unknown>;
export interface RawData {
  loans: Json[];
  loanDocs: Json[];
  loanPayments: Json[];
  payments: Json[];
  notes: Json[];
  extraCash: Json[];
  savedAt: number;
}
export interface RawAnswer {
  status: number;
  body: string;
  savedAt: number;
  /** true when changes made offline were laid on top of the saved records */
  overlaid: boolean;
}

export const RAW_URL = '/api/offline/raw';
const KEY = '/__dataset/raw';
let memo: RawData | null | undefined;

export async function loadRaw(): Promise<RawData | null> {
  if (memo !== undefined) return memo;
  try {
    const rec = await cacheGet(KEY);
    memo = rec ? (JSON.parse(rec.body) as RawData) : null;
  } catch {
    memo = null;
  }
  return memo;
}

const PARTS = ['loans', 'loanDocs', 'loanPayments', 'payments', 'notes', 'extraCash'] as const;

/** Downloads every record, a page at a time. Needs the network. True only when all of it is stored. */
export async function downloadRaw(send: typeof fetch): Promise<boolean> {
  try {
    const data = { savedAt: Date.now() } as RawData;
    await Promise.all(
      PARTS.map(async (part) => {
        const items: Json[] = [];
        for (let page = 0; page < 1000; page++) {
          const res = await send(`${RAW_URL}?part=${part}&page=${page}`, { credentials: 'same-origin', cache: 'no-store' });
          if (!res.ok) throw new Error(`${part} ${res.status}`);
          const got = (await res.json()) as { items?: Json[]; more?: boolean };
          if (!Array.isArray(got.items)) throw new Error(`${part} bad answer`);
          items.push(...got.items);
          if (!got.more) break;
        }
        (data[part] as Json[]) = items;
      })
    );
    // Sorted like the server's own lists.
    data.loanDocs.sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
    data.notes.sort((a, b) => s(b.createdAt).localeCompare(s(a.createdAt)));
    data.extraCash.sort((a, b) => s(a.createdAt).localeCompare(s(b.createdAt)));
    await cachePut({ key: KEY, status: 200, contentType: 'application/json', body: JSON.stringify(data), savedAt: data.savedAt });
    memo = data;
    return !!(await cacheGet(KEY));
  } catch {
    return false; // the older saved copy (if any) stays
  }
}

// ------------------------------------------------------------------ helpers

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The calendar day of a stored date, as the server (running in UTC) sees it. */
export function dayOf(v: unknown): string {
  if (typeof v === 'string' && DAY_RE.test(v)) return v;
  const d = new Date(v as string);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}
const s = (v: unknown) => (v == null ? '' : String(v));
const sameId = (o: Json, id: string) => s(o._id) === id;
const json = (status: number, body: unknown, savedAt: number, overlaid: boolean): RawAnswer => ({
  status,
  body: JSON.stringify(body),
  savedAt,
  overlaid,
});

// Which saved collections each kind of change touches.
const TOUCHES: Record<string, (keyof RawData)[]> = {
  '/api/payments': ['payments'],
  '/api/loanPayments': ['loanPayments'],
  '/api/notes': ['notes'],
  '/api/extra-cash': ['extraCash'],
  '/api/loansDoc': ['loanDocs'],
  '/api/loans': ['loans'],
};
const familyOf = (path: string) => Object.keys(TOUCHES).find((p) => path === p || path.startsWith(p + '/'));

/** Lays the changes waiting for Sync on top of the saved records. */
async function withPendingChanges(raw: RawData): Promise<{ data: RawData; touched: Set<keyof RawData> }> {
  const touched = new Set<keyof RawData>();
  let items: Awaited<ReturnType<typeof outboxAll>> = [];
  try {
    items = (await outboxAll()).filter((i) => !i.error).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  } catch {
    /* no outbox */
  }
  if (!items.length) return { data: raw, touched };

  const data: RawData = { ...raw };
  const copy = (k: keyof RawData) => {
    if (!touched.has(k)) {
      (data[k] as Json[]) = [...(raw[k] as Json[])];
      touched.add(k);
    }
    return data[k] as Json[];
  };

  for (const it of items) {
    const path = it.url.split('?')[0];
    const fam = familyOf(path);
    if (!fam) continue;
    let body: Json = {};
    try {
      body = it.body ? JSON.parse(it.body) : {};
    } catch {
      /* not JSON */
    }
    const rest = path.slice(fam.length).split('/').filter(Boolean);
    const id = rest[0] && rest[0] !== 'deleteAll' ? decodeURIComponent(rest[0]) : null;
    const now = new Date(it.createdAt).toISOString();
    const newId = it.tempId ?? `offline-${it.id}`;

    if (fam === '/api/payments') {
      const list = copy('payments');
      if (it.method === 'POST' && !id && Array.isArray(body.payments)) {
        const day = dayOf(body.paymentDate);
        (body.payments as Json[]).forEach((p, n) => {
          const at = list.findIndex((x) => (p._id ? sameId(x, s(p._id)) : s(x.accountNo) === s(p.accountNo) && dayOf(x.paymentDate) === day));
          const row: Json = { ...(at >= 0 ? list[at] : {}), loanId: body.loanId, accountNo: p.accountNo, amountPaid: Number(p.amountPaid) || 0, paymentDate: day, lateAmount: p.lateAmount, paymentTime: p.paymentTime };
          if (at >= 0) list[at] = row;
          else list.push({ ...row, _id: p._id ?? `${newId}-${n}` });
        });
      } else if (id && it.method === 'DELETE') {
        data.payments = list.filter((x) => !sameId(x, id));
      } else if (id && (it.method === 'PUT' || it.method === 'PATCH')) {
        data.payments = list.map((x) => (sameId(x, id) ? { ...x, ...body } : x));
      }
    } else if (fam === '/api/loanPayments') {
      const list = copy('loanPayments');
      if (rest[0] === 'deleteAll') {
        const doc = data.loanDocs.find((d) => sameId(d, s(body.loanId)));
        data.loanPayments = list.filter((p) => !matchesLoan(p, s(body.loanId), doc ? s(doc.accountNo) : '', liveIds(data)));
      } else if (!id && it.method === 'POST') {
        const day = dayOf(body.date);
        const at = list.findIndex((p) => s(p.loanId) === s(body.loanId) && dayOf(p.date) === day);
        if (at >= 0) list[at] = { ...list[at], amount: Number(body.amount) };
        else list.push({ _id: newId, loanId: body.loanId, amount: Number(body.amount), date: day, createdAt: now });
      } else if (!id && it.method === 'DELETE') {
        const doc = data.loanDocs.find((d) => sameId(d, s(body.loanId)));
        const day = dayOf(body.date);
        const live = liveIds(data);
        const at = list.findIndex((p) => dayOf(p.date) === day && matchesLoan(p, s(body.loanId), doc ? s(doc.accountNo) : '', live));
        if (at >= 0) list.splice(at, 1);
      } else if (id && it.method === 'DELETE') {
        data.loanPayments = list.filter((p) => !sameId(p, id));
      } else if (id && it.method === 'PUT') {
        data.loanPayments = list.map((p) => (sameId(p, id) ? { ...p, amount: Number(body.amount) } : p));
      }
    } else if (fam === '/api/notes') {
      const list = copy('notes');
      if (!id && it.method === 'POST') {
        const day = dayOf(body.date);
        const at = list.findIndex((n) => dayOf(n.date) === day && s(n.category) === s(body.category) && s(n.loanType) === s(body.loanType));
        const row = { ...(at >= 0 ? list[at] : { _id: newId }), date: `${day}T00:00:00.000Z`, category: body.category, loanType: body.loanType, content: body.content, createdAt: now };
        if (at >= 0) list.splice(at, 1);
        list.unshift(row); // newest first, like the server
      } else if (id && it.method === 'DELETE') {
        data.notes = list.filter((n) => !sameId(n, id));
      } else if (id && it.method === 'PUT') {
        data.notes = list.map((n) => (sameId(n, id) ? { ...n, ...body } : n));
      }
    } else if (fam === '/api/extra-cash') {
      const list = copy('extraCash');
      if (!id && it.method === 'POST') {
        list.push({ _id: newId, date: body.date, loanType: body.loanType, category: s(body.category).trim(), name: s(body.name).trim(), amount: Number(body.amount), createdAt: now });
      } else if (id && it.method === 'DELETE') {
        data.extraCash = list.filter((e) => !sameId(e, id));
      } else if (id && it.method === 'PUT') {
        data.extraCash = list.map((e) => (sameId(e, id) ? { ...e, ...body } : e));
      }
    } else if (fam === '/api/loansDoc') {
      const list = copy('loanDocs');
      const target = id ?? (body.id != null ? s(body.id) : body._id != null ? s(body._id) : null);
      if (it.method === 'POST' && !target) {
        list.push({ ...body, _id: newId, createdAt: now });
      } else if (target && it.method === 'DELETE') {
        data.loanDocs = list.filter((d) => !sameId(d, target));
      } else if (target && (it.method === 'PUT' || it.method === 'POST')) {
        const { id: _drop, ...fields } = body;
        void _drop;
        data.loanDocs = list.map((d) => (sameId(d, target) ? { ...d, ...fields } : d));
      }
    } else if (fam === '/api/loans') {
      const list = copy('loans');
      if (id && it.method === 'DELETE') {
        data.loans = list.filter((l) => s(l.accountNo) !== id && !sameId(l, id));
      } else if (!id && it.method === 'POST') {
        const at = list.findIndex((l) => s(l.accountNo) === s(body.accountNo));
        if (at >= 0) list[at] = { ...list[at], ...body };
        else list.push({ ...body, _id: newId, createdAt: now, updatedAt: now });
      } else if (it.method === 'PUT') {
        const key = id ?? s(body.accountNo);
        data.loans = list.map((l) => (s(l.accountNo) === key || sameId(l, key) ? { ...l, ...body, updatedAt: now } : l));
      }
    }
  }
  return { data, touched };
}

const liveIds = (d: RawData) => new Set(d.loanDocs.map((l) => s(l._id)));
/** The same matching the server uses: by loanId, or by account number when the original loan was deleted. */
function matchesLoan(p: Json, loanId: string, accountNo: string, live: Set<string>): boolean {
  if (s(p.loanId) === loanId) return true;
  return !!accountNo && !!p.accountNo && !live.has(s(p.loanId)) && s(p.accountNo).trim() === accountNo.trim();
}

// ------------------------------------------------------------------ the answers

/** What each kind of page needs from the saved records. */
function needs(path: string, q: URLSearchParams): (keyof RawData)[] | null {
  if (path === '/api/payment-histories') return ['payments'];
  if (path === '/api/payments' && (q.get('totalReceivedAmount') === 'true' || q.get('totalPerAccount') === 'true')) return ['payments'];
  if (path === '/api/loanPayments') return ['loanPayments', 'loanDocs'];
  if (path === '/api/loansDoc') return ['loanDocs', 'loanPayments', 'payments'];
  if (path === '/api/loansDoc/available-slots') return ['loanDocs'];
  if (path === '/api/notes') return ['notes'];
  if (path === '/api/extra-cash') return ['extraCash'];
  if (path === '/api/loans' && (q.get('allAccounts') === 'true' || (q.get('fromDate') && q.get('toDate')) || q.get('totalAmount') === 'true')) return ['loans'];
  return null;
}

/**
 * Works out a page's data from the saved records, or null when this kind of request is not
 * covered (then the saved copy of that exact request is used).
 */
export async function answerFromRaw(path: string, q: URLSearchParams): Promise<RawAnswer | null> {
  const need = needs(path, q);
  if (!need) return null;
  const raw = await loadRaw();
  if (!raw) return null;
  const { data, touched } = await withPendingChanges(raw);
  const overlaid = need.some((k) => touched.has(k));
  const out = (status: number, body: unknown) => json(status, body, raw.savedAt, overlaid);

  if (path === '/api/payment-histories') {
    const wanted = new Set((q.get('accountNos') ?? '').split(','));
    const from = q.get('startDate');
    const to = q.get('endDate');
    const grouped: Record<string, Json[]> = {};
    const rows = data.payments
      .filter((p) => wanted.has(s(p.accountNo)))
      .filter((p) => (!from || dayOf(p.paymentDate) >= dayOf(from)) && (!to || dayOf(p.paymentDate) <= dayOf(to)))
      .sort((a, b) => dayOf(b.paymentDate).localeCompare(dayOf(a.paymentDate)));
    for (const p of rows) (grouped[s(p.accountNo)] ??= []).push(p);
    return out(200, grouped);
  }

  if (path === '/api/payments') {
    if (q.get('totalReceivedAmount') === 'true') {
      return out(200, { totalReceivedAmount: data.payments.reduce((t, p) => t + (Number(p.amountPaid) || 0), 0) });
    }
    const per = new Map<string, number>();
    for (const p of data.payments) per.set(s(p.accountNo), (per.get(s(p.accountNo)) ?? 0) + (Number(p.amountPaid) || 0));
    return out(200, { payments: [...per].map(([accountNo, totalPaid]) => ({ accountNo, totalPaid })) });
  }

  if (path === '/api/loanPayments') {
    const loanId = q.get('loanId');
    const date = q.get('date');
    const exact = q.get('exactDate') === 'true';
    let list = data.loanPayments;
    if (loanId) {
      const doc = data.loanDocs.find((d) => sameId(d, loanId));
      const live = liveIds(data);
      list = list.filter((p) => (doc?.accountNo ? matchesLoan(p, loanId, s(doc.accountNo), live) : s(p.loanId) === loanId));
    }
    if (date) {
      const day = dayOf(date);
      list = list.filter((p) => (exact ? dayOf(p.date) === day : dayOf(p.date) <= day));
    }
    return out(200, { payments: list });
  }

  if (path === '/api/loansDoc') {
    const type = q.get('type');
    const category = q.get('category');
    const date = q.get('date') || new Date().toISOString().split('T')[0];
    const docs = data.loanDocs
      .filter((d) => (!type || d.loanType === type) && (!category || d.fileCategory === category))
      .sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
    const upTo = data.loanPayments.filter((p) => dayOf(p.date) <= date);
    const collected = new Map<string, number>();
    for (const p of data.payments) {
      if (dayOf(p.paymentDate) !== date) continue;
      const k = s(p.accountNo).trim();
      collected.set(k, (collected.get(k) ?? 0) + (Number(p.amountPaid) || 0));
    }
    const live = liveIds(data);
    const loans = docs.map((loan) => {
      const mine = upTo.filter((p) => matchesLoan(p, s(loan._id), s(loan.accountNo), live));
      const history = mine.map((p) => ({ date: dayOf(p.date), amount: Number(p.amount) || 0 }));
      const today = mine.filter((p) => dayOf(p.date) === date);
      let paymentReceivedToday = today.reduce((t, p) => t + (Number(p.amount) || 0), 0);
      if (today.length === 0) {
        const fromCollection = collected.get(s(loan.accountNo).trim());
        if (fromCollection) {
          paymentReceivedToday = fromCollection;
          history.push({ date, amount: fromCollection });
        }
      }
      const totalPaid = history.reduce((t, h) => t + h.amount, 0);
      return {
        ...loan,
        paymentHistory: history,
        paymentReceivedToday,
        paymentStatus: loan.loanType === 'pending' ? (Number(loan.totalToBePaid) || 1000) - totalPaid : undefined,
      };
    });
    return out(200, { loans });
  }

  if (path === '/api/loansDoc/available-slots') {
    const loanType = q.get('loanType');
    const fileCategory = q.get('fileCategory');
    if (!loanType || !fileCategory) return out(400, { error: 'loanType and fileCategory are required' });
    const used = new Set(data.loanDocs.filter((d) => d.loanType === loanType && d.fileCategory === fileCategory).map((d) => Number(d.index)));
    const availableSlots: number[] = [];
    for (let i = 1; i <= 90; i++) if (!used.has(i)) availableSlots.push(i);
    return out(200, { availableSlots, totalSlots: 90, occupiedCount: used.size, availableCount: availableSlots.length });
  }

  if (path === '/api/notes') {
    const date = q.get('date');
    const category = q.get('category');
    const loanType = q.get('loanType');
    const notes = data.notes.filter(
      (n) => (!date || dayOf(n.date) === dayOf(date)) && (!category || n.category === category) && (!loanType || n.loanType === loanType)
    );
    return out(200, { notes });
  }

  if (path === '/api/extra-cash') {
    const date = q.get('date');
    const loanType = q.get('loanType');
    const category = q.get('category');
    if (!date || !DAY_RE.test(date) || !loanType) return out(400, { error: 'date (YYYY-MM-DD) and loanType are required' });
    const entries = data.extraCash.filter((e) => e.date === date && e.loanType === loanType && (!category || e.category === category));
    return out(200, { entries });
  }

  if (path === '/api/loans') {
    if (q.get('totalAmount') === 'true') {
      return out(200, { totalLoanAmount: data.loans.reduce((t, l) => t + (Number(l.amount) || 0), 0) });
    }
    if (q.get('allAccounts') === 'true') return out(200, data.loans);
    const fromDate = q.get('fromDate')!;
    const toDate = q.get('toDate')!;
    const start = new Date(fromDate);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(toDate);
    end.setUTCHours(23, 59, 59, 999);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return out(400, { message: 'Invalid date format' });
    const ist = (v: string) => (DAY_RE.test(v) ? new Date(`${v}T00:00:00+05:30`) : new Date(v));
    const aStart = ist(fromDate);
    const aEnd = new Date(ist(toDate).getTime() + 24 * 60 * 60 * 1000 - 1);
    const within = (v: unknown, a: Date, b: Date) => {
      const t = v ? new Date(v as string).getTime() : NaN;
      return !isNaN(t) && t >= a.getTime() && t <= b.getTime();
    };
    const result = data.loans
      .filter((l) => within(l.date, start, end) || within(l.createdAt, aStart, aEnd) || within(l.updatedAt, aStart, aEnd))
      .map((l) => {
        if (within(l.date, start, end)) return { ...l, listedFor: 'loanDate' };
        if (within(l.createdAt, aStart, aEnd)) return { ...l, listedFor: 'created', activityAt: l.createdAt };
        return { ...l, listedFor: 'updated', activityAt: l.updatedAt };
      });
    if (!result.length) return out(404, { message: 'No loans found for the given date range' });
    return out(200, result);
  }
  return null;
}
