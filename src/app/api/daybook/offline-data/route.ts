import { daybookRoute } from '@/lib/daybook/http';
import { exportAll } from '@/lib/daybook/service';
import { exportPayments } from '@/lib/daybook/collection';
import type { DaybookOfflineData } from '@/lib/daybook/types';

export const dynamic = 'force-dynamic';

// GET /api/daybook/offline-data
// The whole Day Book (entries, loan rows, collection payments, opening balance) in one go,
// so Offline mode can show any date without asking the server.
export const GET = daybookRoute(async (): Promise<DaybookOfflineData> => {
  const [all, payments] = await Promise.all([exportAll(), exportPayments()]);
  return { ...all, payments, savedAt: Date.now() };
});
