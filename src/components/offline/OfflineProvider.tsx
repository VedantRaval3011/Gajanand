"use client";
import { useEffect, useState } from "react";
import { CloudOff, RefreshCw, X } from "lucide-react";
import { installOfflineLayer, syncNow, discardFailed, listFailed, refreshCounts } from "@/lib/offline/layer";
import { autoRefreshSavedData, finishFirstSave, retrySaving, saveEverything, updateSavedData } from "@/lib/offline/actions";
import { getState, patchState, useOffline } from "@/lib/offline/mode";
import type { OutboxItem } from "@/lib/offline/db";

// Mounted once in the root layout. Installs the offline layer, registers the service
// worker, and shows a small status box on every page while in Offline mode.
export default function OfflineProvider() {
  const s = useOffline();
  const [details, setDetails] = useState<OutboxItem[] | null>(null);

  useEffect(() => {
    installOfflineLayer();
    refreshCounts().then(() => {
      const { pending, mode } = getState();
      if (pending > 0 && mode === "online") {
        patchState({ notice: { text: `${pending} change${pending === 1 ? "" : "s"} made offline ${pending === 1 ? "is" : "are"} not synced yet. Press Sync in the menu bar.`, tone: "warn" } });
      }
    });
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  // Auto-save: while online, quietly refresh the copy saved on this computer.
  useEffect(() => {
    const EVERY = 10 * 60 * 1000;
    let last = 0;
    const run = async () => {
      if (Date.now() - last < 60 * 1000) return; // never more than once a minute
      last = Date.now();
      await autoRefreshSavedData();
    };
    const first = setTimeout(run, 20 * 1000); // shortly after the page opens
    const timer = setInterval(run, EVERY);
    const onBack = () => {
      if (document.visibilityState === "visible" && Date.now() - last > EVERY) run();
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("online", run);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("online", run);
    };
  }, []);

  useEffect(() => {
    if (!s.notice) return;
    const t = setTimeout(() => patchState({ notice: null }), 9000);
    return () => clearTimeout(t);
  }, [s.notice]);

  if (s.mode !== "offline" && !s.notice && !s.dialog) return null;

  const tone = s.notice?.tone === "ok" ? "bg-green-50 border-green-300 text-green-800" : s.notice?.tone === "warn" ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-blue-50 border-blue-300 text-blue-900";

  const pct = s.progress && s.progress.total > 0 ? Math.round((s.progress.done / s.progress.total) * 100) : 0;
  const r = s.report;

  return (
    <>
      {s.dialog && (
        <div className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4 print:hidden">
          <div className="bg-white dark:bg-gray-800 dark:text-white rounded-xl shadow-2xl max-w-md w-full p-5 space-y-3">
            {s.dialog === "confirm" && (
              <>
                <h2 className="text-lg font-bold">Save all data on this computer?</h2>
                <p className="text-sm">
                  This is the first time Offline mode is used on this computer. Saving everything now (Day Book, collection, loans,
                  ledgers and reports) keeps all your old records available without the internet. It needs the internet and can take a
                  few minutes. Please keep this page open.
                </p>
                <div className="flex gap-2 justify-end">
                  <button onClick={() => patchState({ dialog: null })} className="px-3 py-2 rounded-md border">Not now</button>
                  <button onClick={saveEverything} className="px-3 py-2 rounded-md bg-orange-500 text-white font-semibold hover:bg-orange-600">Save all data</button>
                </div>
              </>
            )}
            {s.dialog === "saving" && (
              <>
                <h2 className="text-lg font-bold">Saving data on this computer…</h2>
                <p className="text-sm">{s.progress ? `${s.progress.label}: ${s.progress.done} of ${s.progress.total}` : "Starting…"}</p>
                <div className="h-2 rounded bg-gray-200 overflow-hidden"><div className="h-2 bg-orange-500 transition-all" style={{ width: `${pct}%` }} /></div>
                <p className="text-xs text-gray-500">Do not close this page.</p>
              </>
            )}
            {s.dialog === "no-network" && (
              <>
                <h2 className="text-lg font-bold">No internet</h2>
                <p className="text-sm">The data has to be saved while the internet is on. Connect, then try again.</p>
                <div className="flex justify-end"><button onClick={() => patchState({ dialog: null })} className="px-3 py-2 rounded-md bg-orange-500 text-white font-semibold">OK</button></div>
              </>
            )}
            {s.dialog === "done" && r && (
              <>
                <h2 className="text-lg font-bold">{r.failed.length === 0 ? "Everything is saved" : "Saved, with some missing"}</h2>
                <p className="text-sm">
                  {r.saved} of {r.total} items are saved on this computer
                  {r.failed.length === 0 ? ", and each one was checked." : `. ${r.failed.length} could not be saved:`}
                </p>
                {r.failed.length > 0 && (
                  <ul className="text-xs font-mono bg-gray-50 dark:bg-gray-700 rounded p-2 max-h-28 overflow-auto">
                    {r.failed.slice(0, 8).map((f) => <li key={f}>{f}</li>)}
                    {r.failed.length > 8 && <li>…and {r.failed.length - 8} more</li>}
                  </ul>
                )}
                <div className="flex gap-2 justify-end">
                  {r.failed.length > 0 && <button onClick={retrySaving} className="px-3 py-2 rounded-md border font-semibold">Retry missing</button>}
                  {s.mode === "offline" ? (
                    <button onClick={() => patchState({ dialog: null })} className="px-3 py-2 rounded-md bg-orange-500 text-white font-semibold">Done</button>
                  ) : (
                    <button onClick={finishFirstSave} className="px-3 py-2 rounded-md bg-orange-500 text-white font-semibold">
                      {r.failed.length ? "Go Offline anyway" : "Go Offline"}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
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
          <button
            onClick={updateSavedData}
            disabled={s.syncing || s.preparing}
            title={s.savedAt ? `All data last saved ${new Date(s.savedAt).toLocaleString()}` : "Save all data now"}
            className="px-2 py-1 rounded-md border border-gray-300 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-60"
          >
            Update saved data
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
    </>
  );
}
