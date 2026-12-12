"use client";
import { useEffect, useState } from "react";
import { CloudOff, RefreshCw, X } from "lucide-react";
import { installOfflineLayer, syncNow, discardFailed, listFailed, refreshCounts } from "@/lib/offline/layer";
import { patchState, useOffline } from "@/lib/offline/mode";
import type { OutboxItem } from "@/lib/offline/db";

// Mounted once in the root layout. Installs the offline layer, registers the service
// worker, and shows a small status box on every page while in Offline mode.
export default function OfflineProvider() {
  const s = useOffline();
  const [details, setDetails] = useState<OutboxItem[] | null>(null);

  useEffect(() => {
    installOfflineLayer();
    refreshCounts();
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (!s.notice) return;
    const t = setTimeout(() => patchState({ notice: null }), 9000);
    return () => clearTimeout(t);
  }, [s.notice]);

  if (s.mode !== "offline" && !s.notice) return null;

  const tone = s.notice?.tone === "ok" ? "bg-green-50 border-green-300 text-green-800" : s.notice?.tone === "warn" ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-blue-50 border-blue-300 text-blue-900";

  return (
    <div className="fixed bottom-3 left-3 z-[100] max-w-sm space-y-2 print:hidden">
      {s.notice && (
        <div className={`rounded-lg border px-3 py-2 text-sm shadow-md flex items-start gap-2 ${tone}`}>
          <span className="flex-1">{s.notice.text}</span>
          <button onClick={() => patchState({ notice: null })} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {s.mode === "offline" && (
        <div className="rounded-lg border border-orange-300 bg-white dark:bg-gray-800 dark:text-white shadow-md px-3 py-2 text-sm flex items-center gap-2">
          <CloudOff size={16} className="text-orange-600" />
          <span className="font-semibold">Offline mode</span>
          <span className="text-gray-500 dark:text-gray-300">
            {s.pending > 0 ? `${s.pending} change${s.pending === 1 ? "" : "s"} to sync` : "all saved"}
          </span>
          <button
            onClick={() => syncNow()}
            disabled={s.syncing || s.preparing}
            className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-orange-500 text-white font-semibold hover:bg-orange-600 disabled:opacity-60"
          >
            <RefreshCw size={14} className={s.syncing ? "animate-spin" : ""} />
            {s.syncing ? "Syncing…" : "Sync"}
          </button>
          {s.failed > 0 && (
            <button onClick={async () => setDetails(await listFailed())} className="text-red-600 underline">
              {s.failed} refused
            </button>
          )}
        </div>
      )}
      {details && (
        <div className="rounded-lg border border-red-300 bg-white shadow-md p-3 text-sm max-h-60 overflow-auto">
          <div className="font-semibold mb-1">The server refused these changes</div>
          {details.length === 0 && <div className="text-gray-500">Nothing left.</div>}
          {details.map((d) => (
            <div key={d.id} className="border-t py-1">
              <span className="font-mono text-xs">{d.method} {d.url}</span>
              <div className="text-red-700">{d.error}</div>
            </div>
          ))}
          <div className="flex gap-2 mt-2">
            <button onClick={async () => { await discardFailed(); setDetails(null); }} className="px-2 py-1 rounded bg-red-600 text-white">Discard them</button>
            <button onClick={() => setDetails(null)} className="px-2 py-1 rounded border">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
