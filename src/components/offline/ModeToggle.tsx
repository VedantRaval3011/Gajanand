"use client";
import { Wifi, WifiOff, RefreshCw } from "lucide-react";
import { patchState, useOffline } from "@/lib/offline/mode";
import { prepareForOffline, syncNow } from "@/lib/offline/layer";

// Navbar button: Online (normal) <-> Offline (data kept on this computer, changes queued).
export default function ModeToggle() {
  const s = useOffline();
  const offline = s.mode === "offline";
  const busy = s.syncing || s.preparing;

  const goOffline = async () => {
    const saved = await prepareForOffline();
    patchState({
      mode: "offline",
      notice: saved
        ? { text: "Offline mode is on. Data is saved on this computer; changes wait for Sync.", tone: "ok" }
        : { text: "Offline mode is on, but there was no network to save fresh data. Only data you opened before is available.", tone: "warn" },
    });
  };

  const goOnline = async () => {
    if (s.pending > 0) {
      const outcome = await syncNow();
      if (outcome === "no-network" || outcome === "auth" || outcome === "server") return; // stay offline: nothing is lost
    }
    patchState({ mode: "online", notice: { text: "Online mode. The app is using the server again.", tone: "ok" } });
  };

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={offline ? goOnline : goOffline}
        disabled={busy}
        title={offline ? "Offline mode: data is kept on this computer. Click to go back online." : "Online mode (normal). Click to work offline."}
        className={`px-3 lg:px-4 py-2 text-base lg:text-xl text-white transition-colors rounded-xl inline-flex items-center gap-2 disabled:opacity-60 ${
          offline ? "bg-gray-700 hover:bg-gray-800" : "bg-green-600 hover:bg-green-700"
        }`}
      >
        {offline ? <WifiOff size={20} /> : <Wifi size={20} />}
        {s.preparing ? "Saving…" : offline ? "Offline" : "Online"}
      </button>
      {offline && (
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
