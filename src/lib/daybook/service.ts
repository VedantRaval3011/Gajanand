import type { Model } from 'mongoose';
import DaybookEntry from '@/models/DaybookEntry';
import DaybookSetting from '@/models/DaybookSetting';
import Loan from '@/models/DaybookLoanSnapshot';
import ExtraCash from '@/models/ExtraCash';
import { syncLoanSnapshots } from './snapshots';
import { EXTRA_CASH_CATEGORY, LOAN_CATEGORY } from '@/lib/constants';
import { notFound } from './errors';
import { istToday } from './istDate';
import { fromPaise, toPaise } from './money';
import type {
  DayTotal,
  DaybookEntryView,
  DaybookListResponse,
  DaybookSettingView,
  EntryInput,
  Totals,
  UserRef,
} from './types';

interface EntryDoc extends EntryInput {
  _id: { toString(): string };
  createdBy: UserRef;
  updatedBy: UserRef;
  createdAt: Date;
  updatedAt: Date;
}

interface SettingDoc {
  openingBalance: number;
  asOfDate: string;
  updatedBy: UserRef;
  updatedAt: Date;
}

const toEntryView = (e: EntryDoc): DaybookEntryView => ({
  _id: e._id.toString(),
  date: e.date,
  type: e.type,
  category: e.category,
  description: e.description,
  amount: e.amount,
  createdBy: e.createdBy?.username ?? '',
  createdAt: new Date(e.createdAt).toISOString(),
  updatedBy: e.updatedBy?.username ?? '',
  updatedAt: new Date(e.updatedAt).toISOString(),
});

const toSettingView = (s: SettingDoc): DaybookSettingView => ({
  openingBalance: s.openingBalance,
  asOfDate: s.asOfDate,
  updatedBy: s.updatedBy?.username ?? '',
  updatedAt: new Date(s.updatedAt).toISOString(),
});

// Every loan given out is an expense on the day it was created.
const IST_ZONE = 'Asia/Kolkata';
const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`);

interface LoanExpenseDoc {
  _id: { toString(): string };
  accountNo: string;
  holderName?: string;
  amount: number;
  day: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Loans created from fromDay up to and including toDay (IST calendar days). */
async function loanExpenses(fromDay: string, toDay: string): Promise<DaybookEntryView[]> {
  await syncLoanSnapshots();
  const docs = await Loan.aggregate<LoanExpenseDoc>([
    { $match: { removed: { $ne: true }, date: { $gte: istStart(fromDay), $lt: new Date(istStart(toDay).getTime() + 86_400_000) }, amount: { $gt: 0 } } },
    { $addFields: { day: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: IST_ZONE } } } },
    { $sort: { date: 1, createdAt: 1, _id: 1 } },
  ]);
  return docs.map((l) => ({
    _id: `loan-${l._id.toString()}`,
    date: l.day,
    type: 'expense' as const,
    category: LOAN_CATEGORY,
    description: `Loan given · A/C ${l.accountNo}${l.holderName ? ` · ${l.holderName}` : ''}`,
    amount: l.amount,
    createdBy: '',
    createdAt: new Date(l.createdAt).toISOString(),
    updatedBy: '',
    updatedAt: new Date(l.createdAt).toISOString(),
    readOnly: true,
  }));
}

interface ExtraCashDoc {
  _id: { toString(): string };
  date: string;
  loanType: string;
  category: string;
  name: string;
  amount: number;
  createdAt: Date;
  updatedAt: Date;
}

const LOAN_TYPE_LABEL: Record<string, string> = { daily: 'Daily', monthly: 'Monthly', pending: 'Pending' };

/** Extra cash received in the files (Admin A/C), fromDay..toDay inclusive: Day Book income. */
async function extraCashIncome(fromDay: string, toDay: string): Promise<DaybookEntryView[]> {
  const docs = await ExtraCash.find({ date: { $gte: fromDay, $lte: toDay }, amount: { $gt: 0 } })
    .sort({ date: 1, createdAt: 1, _id: 1 })
    .lean<ExtraCashDoc[]>();
  return docs.map((x) => ({
    _id: `extra-${x._id.toString()}`,
    date: x.date,
    type: 'income' as const,
    category: EXTRA_CASH_CATEGORY,
    description: `Extra cash · ${LOAN_TYPE_LABEL[x.loanType] ?? x.loanType} ${x.category} · ${x.name}`,
    amount: x.amount,
    createdBy: '',
    createdAt: new Date(x.createdAt).toISOString(),
    updatedBy: '',
    updatedAt: new Date(x.createdAt).toISOString(),
    readOnly: true,
  }));
}

/**
 * Takes one "L loan" row out of the Day Book only (for example a test loan). The loan in
 * Loans, the Collection Book and the Deposit Ledger are not touched.
 */
export async function removeLoanRow(id: string, user: UserRef): Promise<void> {
  // A loan made offline may reach here before the Day Book has copied it: copy first.
  if (!(await Loan.exists({ _id: id }))) await syncLoanSnapshots();
  const res = await Loan.updateOne(
    { _id: id, removed: { $ne: true } },
    { $set: { removed: true, removedAt: new Date(), removedBy: user.username } }
  );
  if (res.matchedCount === 0 && !(await Loan.exists({ _id: id }))) throw notFound('This loan is not in the Day Book');
}

/** Sums in integer paise so repeated additions cannot drift. */
function totalsOf(entries: Pick<EntryInput, 'type' | 'amount'>[]): Totals {
  let income = 0;
  let expense = 0;
  for (const e of entries) {
    if (e.type === 'income') income += toPaise(e.amount);
    else expense += toPaise(e.amount);
  }
  return { income: fromPaise(income), expense: fromPaise(expense), net: fromPaise(income - expense), count: entries.length };
}

/**
 * The Day Book logic, bound to one pair of collections.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeDaybookService(DaybookEntry: Model<any>, DaybookSetting: Model<any>, opts: { includeLoans?: boolean } = {}) {
  /**
   * Income, expense and loan expense, in paise, for entries with fromDay <= date < toDay.
   * Loans (typed 'L loan' entries and the ones generated from the Loans screen) are kept
   * apart from expense so the Day Book can leave them out when "Hide loan" is on.
   */
  async function partsBetween(fromDay: string, toDay: string): Promise<{ income: number; expense: number; loan: number }> {
    const parts = { income: 0, expense: 0, loan: 0 };
    if (fromDay >= toDay) return parts;
    const rows = await DaybookEntry.aggregate<{ _id: { type: string; loan: boolean }; total: number }>([
      { $match: { date: { $gte: fromDay, $lt: toDay } } },
      {
        $group: {
          _id: { type: '$type', loan: { $eq: ['$category', LOAN_CATEGORY] } },
          total: { $sum: { $round: [{ $multiply: ['$amount', 100] }, 0] } },
        },
      },
    ]);
    for (const r of rows) {
      if (r._id.type === 'income') parts.income += r.total;
      else if (r._id.loan) parts.loan += r.total;
      else parts.expense += r.total;
    }
    if (opts.includeLoans) {
      // Loans created in this window were paid out (read from the Day Book's own copy).
      const [loanRow] = await Loan.aggregate<{ total: number }>([
        { $match: { removed: { $ne: true }, date: { $gte: istStart(fromDay), $lt: istStart(toDay) }, amount: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: { $round: [{ $multiply: ['$amount', 100] }, 0] } } } },
      ]);
      parts.loan += loanRow?.total ?? 0;
      // Extra cash received in the files is income.
      const [extraRow] = await ExtraCash.aggregate<{ total: number }>([
        { $match: { date: { $gte: fromDay, $lt: toDay }, amount: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: { $round: [{ $multiply: ['$amount', 100] }, 0] } } } },
      ]);
      parts.income += extraRow?.total ?? 0;
    }
    return parts;
  }

  async function loadSetting(): Promise<SettingDoc | null> {
    return DaybookSetting.findOne({ key: 'default' }).lean<SettingDoc | null>();
  }

  async function listEntries(from: string, to: string): Promise<DaybookListResponse> {
    const [docs, setting, categories, loanRows, extraRows] = await Promise.all([
      DaybookEntry.find({ date: { $gte: from, $lte: to } })
        .sort({ date: 1, createdAt: 1, _id: 1 })
        .lean<EntryDoc[]>(),
      loadSetting(),
      DaybookEntry.distinct('category') as Promise<string[]>,
      opts.includeLoans ? loanExpenses(from, to) : Promise.resolve([] as DaybookEntryView[]),
      opts.includeLoans ? extraCashIncome(from, to) : Promise.resolve([] as DaybookEntryView[]),
    ]);

    // Typed entries, extra cash and loan expenses, in date order (loans after typed entries of the same day).
    const entries = [...docs.map(toEntryView), ...extraRows, ...loanRows].sort((a, b) => a.date.localeCompare(b.date));
    const totals = totalsOf(entries);

    const byDay = new Map<string, DaybookEntryView[]>();
    for (const e of entries) {
      const list = byDay.get(e.date);
      if (list) list.push(e);
      else byDay.set(e.date, [e]);
    }
    const days: DayTotal[] = [...byDay].map(([date, list]) => ({ date, ...totalsOf(list) }));

    let balance: DaybookListResponse['balance'] = null;
    if (setting && from >= setting.asOfDate) {
      const before = await partsBetween(setting.asOfDate, from);
      const opening = toPaise(setting.openingBalance) + before.income - before.expense - before.loan;
      balance = {
        opening: fromPaise(opening),
        closing: fromPaise(opening + toPaise(totals.net)),
        before: { income: fromPaise(before.income), expense: fromPaise(before.expense), loan: fromPaise(before.loan) },
      };
    }

    return {
      from,
      to,
      today: istToday(),
      entries,
      totals,
      days,
      balance,
      setting: setting ? toSettingView(setting) : null,
      categories: [...new Set([...categories, ...(loanRows.length ? [LOAN_CATEGORY] : []), ...(extraRows.length ? [EXTRA_CASH_CATEGORY] : [])])].filter(Boolean).sort((a, b) => a.localeCompare(b)),
    };
  }

  async function getEntry(id: string): Promise<DaybookEntryView> {
    const doc = await DaybookEntry.findById(id).lean<EntryDoc | null>();
    if (!doc) throw notFound('This entry no longer exists. It may have been deleted.');
    return toEntryView(doc);
  }

  async function createEntry(input: EntryInput, user: UserRef): Promise<DaybookEntryView> {
    const doc = await DaybookEntry.create({ ...input, createdBy: user, updatedBy: user });
    return toEntryView(doc.toObject() as EntryDoc);
  }

  async function updateEntry(id: string, input: EntryInput, user: UserRef): Promise<DaybookEntryView> {
    const doc = await DaybookEntry.findByIdAndUpdate(
      id,
      { $set: { ...input, updatedBy: user } },
      { new: true, runValidators: true }
    ).lean<EntryDoc | null>();
    if (!doc) throw notFound('This entry no longer exists. It may have been deleted.');
    return toEntryView(doc);
  }

  async function deleteEntry(id: string): Promise<void> {
    const res = await DaybookEntry.deleteOne({ _id: id });
    if (res.deletedCount === 0) throw notFound('This entry no longer exists. It may have been deleted.');
  }

  async function getSetting(): Promise<DaybookSettingView | null> {
    const s = await loadSetting();
    return s ? toSettingView(s) : null;
  }

  async function saveSetting(
    input: { openingBalance: number; asOfDate: string },
    user: UserRef
  ): Promise<DaybookSettingView> {
    const doc = await DaybookSetting.findOneAndUpdate(
      { key: 'default' },
      { $set: { ...input, updatedBy: user } },
      { new: true, upsert: true, runValidators: true }
    ).lean<SettingDoc | null>();
    if (!doc) throw new Error('Opening balance upsert returned no document');
    return toSettingView(doc);
  }

  async function clearSetting(): Promise<void> {
    await DaybookSetting.deleteOne({ key: 'default' });
  }

  /** Every entry, loan row and the opening balance, so the browser can answer any date offline. */
  async function exportAll() {
    const [docs, setting, loanRows, extraRows] = await Promise.all([
      DaybookEntry.find().sort({ date: 1, createdAt: 1, _id: 1 }).lean<EntryDoc[]>(),
      loadSetting(),
      opts.includeLoans ? loanExpenses('1970-01-01', '2999-12-31') : Promise.resolve([] as DaybookEntryView[]),
      opts.includeLoans ? extraCashIncome('1970-01-01', '2999-12-31') : Promise.resolve([] as DaybookEntryView[]),
    ]);
    // Rows the Day Book adds by itself (loans, extra cash) travel together for offline use.
    return { entries: docs.map(toEntryView), loanRows: [...extraRows, ...loanRows], setting: setting ? toSettingView(setting) : null };
  }

  return { listEntries, getEntry, createEntry, updateEntry, deleteEntry, getSetting, saveSetting, clearSetting, exportAll };
}

export type DaybookService = ReturnType<typeof makeDaybookService>;

/** Business Day Book (daybookentries, daybooksettings). */
export const businessDaybook = makeDaybookService(DaybookEntry, DaybookSetting, { includeLoans: true });


export const { listEntries, getEntry, createEntry, updateEntry, deleteEntry, getSetting, saveSetting, clearSetting, exportAll } = businessDaybook;
