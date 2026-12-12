import { NextRequest, NextResponse } from 'next/server';
import type { Model } from 'mongoose';
import dbConnect from '@/lib/dbConnect';
import LoanSchema from '@/models/LoanSchema';
import Loan from '@/models/Loan';
import LoanPayment from '@/models/PaymentDoc';
import { Payment } from '@/models/Payment';
import Note from '@/models/Note';
import ExtraCash from '@/models/ExtraCash';

export const dynamic = 'force-dynamic';

// GET /api/offline/raw?part=<name>&page=<n>
// Every record the screens are built from, a page at a time (answers stay well under the
// hosting size limit), so Offline mode can work out any page (any account range, any date,
// any file) on this computer without asking the server. Read-only: nothing is changed.
const PAGE = 2000;
const PARTS: Record<string, { model: () => Model<unknown>; fields?: Record<string, 1> }> = {
  loans: { model: () => LoanSchema as Model<unknown> },
  loanDocs: { model: () => Loan as Model<unknown> },
  loanPayments: { model: () => LoanPayment as Model<unknown> },
  payments: { model: () => Payment as Model<unknown>, fields: { accountNo: 1, amountPaid: 1, paymentDate: 1, paymentTime: 1, lateAmount: 1, loanId: 1 } },
  notes: { model: () => Note as Model<unknown> },
  extraCash: { model: () => ExtraCash as Model<unknown> },
};

export async function GET(request: NextRequest) {
  const part = request.nextUrl.searchParams.get('part') ?? '';
  const page = Math.max(0, Number(request.nextUrl.searchParams.get('page')) || 0);
  const def = PARTS[part];
  if (!def) return NextResponse.json({ parts: Object.keys(PARTS) });
  try {
    await dbConnect();
    const rows = await def.model()
      .find({}, def.fields ?? {})
      .sort({ _id: 1 })
      .skip(page * PAGE)
      .limit(PAGE + 1)
      .lean();
    return NextResponse.json({ items: rows.slice(0, PAGE), more: rows.length > PAGE });
  } catch (error) {
    console.error('Error building offline data:', error);
    return NextResponse.json({ error: 'Failed to build offline data' }, { status: 500 });
  }
}
