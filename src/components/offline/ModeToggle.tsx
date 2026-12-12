"use client";
import { Wifi, WifiOff, RefreshCw } from "lucide-react";
import { useOffline } from "@/lib/offline/mode";
import { syncNow } from "@/lib/offline/layer";
import { requestOffline, requestOnline } from "@/lib/offline/actions";

// Navbar button: Online (normal) <-> Offline (data kept on this computer, changes queued).
export default function ModeToggle() {
  const s = useOffline();
  const offline = s.mode === "offline";
  const busy = s.syncing || s.preparing || s.dialog !== null;

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={offline ? requestOnline : requestOffline}
        disabled={busy}
        title={offline ? "Offline mode: data is kept on this computer. Click to go back online." : "Online mode (normal). Click to work offline."}
        className={`px-3 lg:px-4 py-2 text-base lg:text-xl text-white transition-colors rounded-xl inline-flex items-center gap-2 disabled:opacity-60 ${
          offline ? "bg-gray-700 hover:bg-gray-800" : "bg-green-600 hover:bg-green-700"
        }`}
      >
        {offline ? <WifiOff size={20} /> : <Wifi size={20} />}
        {s.preparing ? "Saving…" : offline ? "Offline" : "Online"}
      </button>
      {(offline || s.pending > 0) && (
        <button
          onClick={() => syncNow()}
          disabled={busy}
          className="px-3 lg:px-4 py-2 text-base lg:text-xl bg-orange-500 hover:bg-orange-600 text-white transition-colors rounded-xl inline-flex items-center gap-2 disabled:opacity-60"
        >
          <RefreshCw size={20} className={s.syncing ? "animate-spin" : ""} />
          Sync{s.pending > 0 ? ` (${s.pending})` : ""}
        </button>
      )}
    </div>
  );
}
