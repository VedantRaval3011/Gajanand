"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { formatDayLabel } from "@/lib/daybook/istDate";
import { formatINR } from "@/lib/daybook/money";
import type { CollectionResponse } from "@/lib/daybook/types";
import Modal, { primaryBtn, secondaryBtn } from "./Modal";

interface Props {
  collection: CollectionResponse;
  onClose: () => void;
  onOpenCollectionBook: () => void;
  /** Takes the payment out of the Day Book only. */
  onDelete?: (id: string) => Promise<void>;
}

export default function CollectionModal({ collection, onClose, onOpenCollectionBook, onDelete }: Props) {
  const payments = collection.payments ?? [];
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: string) => {
    if (!onDelete) return;
    setBusy(id);
    setError(null);
    try {
      await onDelete(id);
      setAsking(null);
    } catch (e) {
      setError((e as Error)?.message || "Could not delete. Please try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      title={`Collection Book · ${formatDayLabel(collection.from)}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button className={secondaryBtn} onClick={onOpenCollectionBook}>Open Collection Book</button>
          <button className={primaryBtn} onClick={onClose} data-autofocus>Close</button>
        </>
      }
    >
      {onDelete && payments.length > 0 && (
        <p className="mb-2 text-xs text-gray-500">
          Delete here takes a payment out of the Day Book only (for example test data). The Collection Book and Deposit Ledger are not changed.
        </p>
      )}
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      {payments.length === 0 ? (
        <p className="text-center py-6 text-gray-500">No collection on this day.</p>
      ) : (
        <div className="overflow-x-auto border border-gray-200 dark:border-gray-700 rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-700/60 text-gray-600 dark:text-gray-300">
              <tr className="text-left">
                <th className="px-3 py-2 w-10">#</th>
                <th className="px-3 py-2 w-28">A/C No</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2 w-24">Time</th>
                <th className="px-3 py-2 w-36 text-right">Amount</th>
                {onDelete && <th className="px-2 py-2 w-24" aria-label="Delete" />}
              </tr>
            </thead>
            <tbody>
              {payments.map((p, i) => (
                <tr key={p._id} className="border-b border-gray-100 dark:border-gray-700">
                  <td className="px-3 py-1.5 text-gray-400 tabular-nums">{i + 1}</td>
                  <td className="px-3 py-1.5 font-semibold">{p.accountNo}</td>
                  <td className="px-3 py-1.5">{p.name || <span className="text-gray-400">—</span>}</td>
                  <td className="px-3 py-1.5 text-gray-500 tabular-nums">{p.time ? p.time.slice(0, 5) : ""}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-green-700 dark:text-green-400 font-semibold">
                    {formatINR(p.amount)}
                  </td>
                  {onDelete && (
                    <td className="px-2 py-1.5 text-right whitespace-nowrap">
                      {asking === p._id ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            onClick={() => remove(p._id)}
                            disabled={busy === p._id}
                            className="px-2 py-0.5 rounded bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-60"
                          >
                            {busy === p._id ? "…" : "Delete"}
                          </button>
                          <button
                            onClick={() => setAsking(null)}
                            disabled={busy === p._id}
                            className="px-2 py-0.5 rounded border border-gray-300 text-xs hover:bg-gray-50 dark:hover:bg-gray-700"
                          >
                            No
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setAsking(p._id)}
                          title={`Delete ${p.accountNo} from the Day Book`}
                          aria-label={`Delete payment of account ${p.accountNo} from the Day Book`}
                          className="p-1.5 rounded text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-gray-50 dark:bg-gray-700/60 font-semibold">
              <tr>
                <td colSpan={4} className="px-3 py-2">
                  Total ({payments.length} {payments.length === 1 ? "payment" : "payments"})
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-green-700 dark:text-green-400">{formatINR(collection.total)}</td>
                {onDelete && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Modal>
  );
}
