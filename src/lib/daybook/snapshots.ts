import type { AnyBulkWriteOperation } from 'mongodb';
import { Types, type Model } from 'mongoose';
import { createHash } from 'crypto';
import { Payment } from '@/models/Payment';
import Loan from '@/models/LoanSchema';
import LoanDoc from '@/models/Loan';
import DaybookPaymentSnapshot from '@/models/DaybookPaymentSnapshot';
import DaybookLoanSnapshot from '@/models/DaybookLoanSnapshot';

// Day boundaries are built exactly like GET /api/payments?date=... (the Collection Book).
export function dayBounds(day: string) {
  const d = new Date(day);
  const start = new Date(d.setHours(0, 0, 0, 0));
  const end = new Date(d.setHours(23, 59, 59, 999));
  return { start, end };
}

const CHUNK = 500;

/** The calendar day in India of a stored date. */
const istDay = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** The same id for the same loan and loan date every time, so two screens never add it twice. */
const eventId = (loanId: string, day: string) =>
  new Types.ObjectId(createHash('md5').update(`${loanId}|${day}`).digest('hex').slice(0, 24));

interface SavedLoan {
  _id: { toString(): string };
  loanId?: { toString(): string };
  accountNo: string;
  holderName?: string;
  amount: number;
  date: Date;
}
const isDuplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000 || /E11000/.test(String((e as Error)?.message));

type Op = AnyBulkWriteOperation<Record<string, unknown>>;

async function bulk(model: Model<Record<string, unknown>>, ops: Op[]) {
  for (let i = 0; i < ops.length; i += CHUNK) {
    try {
      await model.bulkWrite(ops.slice(i, i + CHUNK) as never, { ordered: false });
    } catch (e) {
      if (!isDuplicateKey(e)) throw e; // two Day Book screens syncing at once: the other one won
    }
  }
}

interface LivePayment {
  _id: { toString(): string };
  accountNo: string;
  amountPaid: number;
  paymentDate: Date;
  paymentTime?: string;
}

/**
 * Copies Collection Book payments into the Day Book's own record: every payment added since
 * the last copy, plus every payment dated inside from..to (so edits to an amount carry over).
 * Never deletes anything: a payment removed from the Deposit Ledger stays in the Day Book.
 */
export async function syncPaymentSnapshots(from: string, to: string): Promise<void> {
  try {
    const last = await DaybookPaymentSnapshot.findOne({}, { _id: 1 }).sort({ _id: -1 }).lean<{ _id: unknown } | null>();
    const inRange = { paymentDate: { $gte: dayBounds(from).start, $lte: dayBounds(to).end } };
    const filter = last ? { $or: [{ _id: { $gt: last._id } }, inRange] } : {};
    const live = await Payment.find(filter, { accountNo: 1, amountPaid: 1, paymentDate: 1, paymentTime: 1 }).lean<LivePayment[]>();
    if (live.length === 0) return;

    // Account holder names, kept with the copy so they survive the loan being deleted too.
    const accountNos = [...new Set(live.map((p) => p.accountNo))];
    const [loans, docs] = await Promise.all([
      Loan.find({ accountNo: { $in: accountNos } }, { accountNo: 1, holderName: 1 }).lean<{ accountNo: string; holderName?: string }[]>(),
      LoanDoc.find({ accountNo: { $in: accountNos } }, { accountNo: 1, nameEnglish: 1, nameGujarati: 1 }).lean<
        { accountNo: string; nameEnglish?: string; nameGujarati?: string }[]
      >(),
    ]);
    const names = new Map<string, string>();
    for (const d of docs) names.set(d.accountNo, d.nameEnglish || d.nameGujarati || '');
    for (const l of loans) if (l.holderName) names.set(l.accountNo, l.holderName);

    await bulk(
      DaybookPaymentSnapshot,
      live.map((p) => {
        const name = names.get(p.accountNo) ?? '';
        return {
          updateOne: {
            filter: { _id: p._id },
            update: {
              $set: {
                accountNo: p.accountNo,
                amountPaid: p.amountPaid,
                paymentDate: p.paymentDate,
                paymentTime: p.paymentTime ?? '',
                ...(name ? { name } : {}),
              },
            },
            upsert: true,
          },
        };
      })
    );
  } catch (e) {
    console.error('Day Book: could not copy payments (showing what is already saved)', e);
  }
}

interface LiveLoan {
  _id: { toString(): string };
  accountNo: string;
  holderName?: string;
  amount?: number;
  date: Date;
}

/**
 * Copies loans into the Day Book's own record. A loan is copied once, with its date frozen;
 * its amount and holder name follow later edits while the loan still exists. Never deletes.
 */
export async function syncLoanSnapshots(): Promise<void> {
  try {
    const [live, saved] = await Promise.all([
      Loan.find({}, { accountNo: 1, holderName: 1, amount: 1, date: 1 }).lean<LiveLoan[]>(),
      DaybookLoanSnapshot.find({}, { loanId: 1, accountNo: 1, holderName: 1, amount: 1, date: 1 }).lean<SavedLoan[]>(),
    ]);
    // Every Day Book row of each loan, one per loan date it has had.
    const byLoan = new Map<string, SavedLoan[]>();
    for (const s of saved) {
      const key = (s.loanId ?? s._id).toString();
      const list = byLoan.get(key) ?? [];
      list.push(s);
      byLoan.set(key, list);
    }

    const ops: Op[] = [];
    for (const l of live) {
      if (!l.date || typeof l.amount !== 'number') continue;
      const id = l._id.toString();
      const rows = byLoan.get(id) ?? [];
      const day = istDay(l.date);
      const same = rows.find((s) => istDay(s.date) === day);
      if (!same) {
        // A loan date the Day Book has not seen for this loan: a new loan given (a new loan,
        // or the same account given again / renewed). The earlier rows stay as they were.
        const _id = rows.length === 0 ? l._id : eventId(id, day);
        ops.push({
          updateOne: {
            filter: { _id },
            update: { $setOnInsert: { loanId: l._id, accountNo: l.accountNo, holderName: l.holderName ?? '', amount: l.amount, date: l.date } },
            upsert: true,
          },
        });
      } else if (same.amount !== l.amount || same.accountNo !== l.accountNo || (l.holderName && same.holderName !== l.holderName)) {
        // Edited on the same loan date: that row follows the edit.
        ops.push({
          updateOne: {
            filter: { _id: same._id },
            update: { $set: { accountNo: l.accountNo, amount: l.amount, ...(l.holderName ? { holderName: l.holderName } : {}) } },
          },
        });
      }
    }
    await bulk(DaybookLoanSnapshot, ops);
  } catch (e) {
    console.error('Day Book: could not copy loans (showing what is already saved)', e);
  }
}
