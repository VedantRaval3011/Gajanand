import { daybookRoute } from '@/lib/daybook/http';
import { removeLoanRow } from '@/lib/daybook/service';
import { requireObjectId } from '@/lib/daybook/validate';

export const dynamic = 'force-dynamic';

type Params = { id: string };

// DELETE /api/daybook/loans/:id   (id = the loan's id, without the "loan-" prefix)
// Takes an "L loan" row out of the Day Book only (e.g. a test loan). Loans is not touched.
export const DELETE = daybookRoute<Params>(async (_req, user, { id }) => {
  await removeLoanRow(requireObjectId(id), user);
  return { ok: true };
});
