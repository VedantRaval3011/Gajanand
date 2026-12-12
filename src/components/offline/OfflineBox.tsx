"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CloudOff, Minus, RefreshCw, Save } from "lucide-react";

// The small Offline mode box. It can be shrunk to a tiny circle, and the circle (or the box,
// by its icon) can be dragged anywhere on the screen. Where it is and whether it is shrunk are
// remembered in this browser.

const POS_KEY = "gajanand.offlineBox.pos";
const MIN_KEY = "gajanand.offlineBox.min";
type Pos = { x: number; y: number }; // distance from the left and top of the window

interface Props {
  pending: number;
  failed: number;
  syncing: boolean;
  busy: boolean;
  savedAt: string | null;
  onSync: () => void;
  onUpdate: () => void;
  onRefused: () => void;
}

const read = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked: just not remembered */
  }
};

export default function OfflineBox({ pending, failed, syncing, busy, savedAt, onSync, onUpdate, onRefused }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [min, setMin] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null); // null = bottom-left corner
  const drag = useRef<{ dx: number; dy: number; sx: number; sy: number; moved: boolean } | null>(null);

  useEffect(() => {
    setMin(read(MIN_KEY, false));
    setPos(read<Pos | null>(POS_KEY, null));
  }, []);

  // Keep it fully on screen (after shrinking/expanding, or when the window gets smaller).
  const clamp = useCallback((p: Pos): Pos => {
    const el = ref.current;
    const w = el?.offsetWidth ?? 40;
    const h = el?.offsetHeight ?? 40;
    return {
      x: Math.min(Math.max(4, p.x), Math.max(4, window.innerWidth - w - 4)),
      y: Math.min(Math.max(4, p.y), Math.max(4, window.innerHeight - h - 4)),
    };
  }, []);
  useEffect(() => {
    if (!pos) return;
    const fit = () => setPos((p) => (p ? clamp(p) : p));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, clamp]);

  const onPointerDown = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return; // a tap, not a drag
    d.moved = true;
    setPos(clamp({ x: e.clientX - d.dx, y: e.clientY - d.dy }));
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      setPos((p) => {
        if (p) write(POS_KEY, p);
        return p;
      });
    } else if (min) {
      setMin(false); // tapping the circle opens the box again
      write(MIN_KEY, false);
    }
  };
  const shrink = () => {
    setMin(true);
    write(MIN_KEY, true);
  };

  const place: React.CSSProperties = pos ? { left: pos.x, top: pos.y } : { left: 12, bottom: 12 };
  const grab = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp };

  if (min) {
    return (
      <div
        ref={ref}
        {...grab}
        style={place}
        title={`Offline mode${pending ? ` · ${pending} to sync` : ""} — tap to open, drag to move`}
        className="fixed z-[100] print:hidden h-9 w-9 rounded-full bg-orange-500 text-white shadow-lg flex items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none"
      >
        <CloudOff size={16} className={syncing ? "animate-pulse" : ""} />
        {(pending > 0 || failed > 0) && (
          <span className={`absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full text-[10px] leading-4 text-center font-bold ${failed > 0 ? "bg-red-600" : "bg-gray-900"} text-white`}>
            {pending + failed}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      style={place}
      className="fixed z-[100] print:hidden rounded-full border border-orange-300 bg-white dark:bg-gray-800 dark:text-white shadow-md pl-1 pr-1 py-1 text-xs flex items-center gap-1 select-none"
    >
      <span {...grab} title="Drag to move" className="h-6 w-6 rounded-full bg-orange-100 dark:bg-orange-900/40 flex items-center justify-center cursor-grab active:cursor-grabbing touch-none">
        <CloudOff size={13} className="text-orange-600" />
      </span>
      <span className="font-semibold">Offline</span>
      <span className="text-gray-500 dark:text-gray-300">{pending > 0 ? `· ${pending} to sync` : "· saved"}</span>
      <button
        onClick={onSync}
        disabled={busy}
        title="Sync changes to the server"
        className="inline-flex items-center gap-1 px-2 h-6 rounded-full bg-orange-500 text-white font-semibold hover:bg-orange-600 disabled:opacity-60"
      >
        <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
        {syncing ? "Syncing" : "Sync"}
      </button>
      <button
        onClick={onUpdate}
        disabled={busy}
        title={savedAt ? `Update saved data (last saved ${new Date(savedAt).toLocaleString()})` : "Save all data now"}
        aria-label="Update saved data"
        className="h-6 w-6 rounded-full border border-gray-300 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-60 flex items-center justify-center"
      >
        <Save size={12} />
      </button>
      {failed > 0 && (
        <button onClick={onRefused} className="text-red-600 underline px-1">
          {failed} refused
        </button>
      )}
      <button onClick={shrink} title="Shrink to a small circle" aria-label="Minimize" className="h-6 w-6 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-center">
        <Minus size={13} />
      </button>
    </div>
  );
}
