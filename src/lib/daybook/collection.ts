import DaybookPaymentSnapshot from '@/models/DaybookPaymentSnapshot';
import { dayBounds, syncPaymentSnapshots } from './snapshots';
import DaybookSetting from '@/models/DaybookSetting';
import { fromPaise } from './money';
import { DaybookError } from './errors';
import type { UserRef } from './types';
import type { CollectionDay, CollectionPayment, CollectionPaymentRow, CollectionResponse } from './types';

// The Day Book reads its own copy of the payments (see snapshots.ts), so deleting a
// person's payments in the Deposit Ledger does not change what the Day Book collected.
const Payment = DaybookPaymentSnapshot;

// The calendar day a payment falls on, in the same timezone dayBounds uses.
const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// Payments taken out of the Day Book by hand are left out everywhere.
const shown = { removed: { $ne: true } };

async function totalPaiseBetween(fromDay: string, toDayExclusive: string): Promise<number> {
  if (fromDay >= toDayExclusive) return 0;
  const [row] = await Payment.aggregate<{ total: number }>([
    { $match: { ...shown, paymentDate: { $gte: dayBounds(fromDay).start, $lt: dayBounds(toDayExclusive).start } } },
    { $group: { _id: null, total: { $sum: { $round: [{ $multiply: ['$amountPaid', 100] }, 0] } } } },
  ]);
  return row?.total ?? 0;
}

export async function getCollection(from: string, to: string): Promise<CollectionResponse> {
  await syncPaymentSnapshots(from, to);
  const match = { ...shown, paymentDate: { $gte: dayBounds(from).start, $lte: dayBounds(to).end } };

  const [dayRows, setting] = await Promise.all([
    Payment.aggregate<{ _id: string; total: number; count: number }>([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$paymentDate', timezone: serverTimeZone() } },
          total: { $sum: { $round: [{ $multiply: ['$amountPaid', 100] }, 0] } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    DaybookSetting.findOne({ key: 'default' }).lean<{ asOfDate: string } | null>(),
  ]);

  const days: CollectionDay[] = dayRows.map((r) => ({ date: r._id, total: fromPaise(r.total), count: r.count }));
  const totalPaise = dayRows.reduce((s, r) => s + r.total, 0);

  // The account-wise list is only sent for a single day; a range sends day totals.
  let payments: CollectionPayment[] | null = null;
  if (from === to) {
    const rows = await Payment.aggregate<{
      _id: { toString(): string };
      accountNo: string;
      amountPaid: number;
      paymentTime?: string;
      name?: string;
    }>([
      { $match: match },
      { $sort: { paymentDate: 1, _id: 1 } },
      { $project: { accountNo: 1, amountPaid: 1, paymentTime: 1, name: { $ifNull: ['$name', ''] } } },
    ]);
    payments = rows.map((r) => ({
      _id: r._id.toString(),
      accountNo: r.accountNo,
      name: r.name ?? '',
      amount: r.amountPaid,
      time: r.paymentTime ?? '',
    }));
  }

  // Collection received between the opening-balance date and `from`, so the
  // opening and closing balances can include collection too.
  const beforePaise = setting && from >= setting.asOfDate ? await totalPaiseBetween(setting.asOfDate, from) : 0;

  return {
    from,
    to,
    total: fromPaise(totalPaise),
    count: dayRows.reduce((s, r) => s + r.count, 0),
    days,
    payments,
    beforeFrom: fromPaise(beforePaise),
  };
}

/** Every collection payment (from the Day Book's own copy), for offline use. */
export async function exportPayments(): Promise<CollectionPaymentRow[]> {
  await syncPaymentSnapshots('1970-01-01', '1970-01-01'); // copies anything new
  const rows = await Payment.aggregate<{
    _id: { toString(): string };
    accountNo: string;
    amountPaid: number;
    paymentTime?: string;
    name?: string;
    day: string;
  }>([
    { $match: shown },
    { $sort: { paymentDate: 1, _id: 1 } },
    {
      $project: {
        accountNo: 1,
        amountPaid: 1,
        paymentTime: 1,
        name: { $ifNull: ['$name', ''] },
        day: { $dateToString: { format: '%Y-%m-%d', date: '$paymentDate', timezone: serverTimeZone() } },
      },
    },
  ]);
  return rows.map((r) => ({
    _id: r._id.toString(),
    accountNo: r.accountNo,
    name: r.name ?? '',
    amount: r.amountPaid,
    time: r.paymentTime ?? '',
    date: r.day,
  }));
}

/**
 * Takes one payment out of the Day Book only (for example test data). The Collection Book,
 * Deposit Ledger and the payment itself are not touched.
 */
export async function removeCollectionPayment(id: string, user: UserRef): Promise<void> {
  const res = await Payment.updateOne(
    { _id: id, removed: { $ne: true } },
    { $set: { removed: true, removedAt: new Date(), removedBy: user.username } }
  );
  if (res.matchedCount === 0) {
    const exists = await Payment.exists({ _id: id });
    if (!exists) throw new DaybookError(404, 'This payment is not in the Day Book', { code: 'NOT_FOUND' });
  }
}
