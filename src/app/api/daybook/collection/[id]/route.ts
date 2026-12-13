import { daybookRoute } from '@/lib/daybook/http';
import { removeCollectionPayment } from '@/lib/daybook/collection';
import { requireObjectId } from '@/lib/daybook/validate';

export const dynamic = 'force-dynamic';

type Params = { id: string };

// DELETE /api/daybook/collection/:id
// Takes one collection payment out of the Day Book only (e.g. test data). The Collection
// Book and Deposit Ledger keep it.
export const DELETE = daybookRoute<Params>(async (_req, user, { id }) => {
  await removeCollectionPayment(requireObjectId(id), user);
  return { ok: true };
});
