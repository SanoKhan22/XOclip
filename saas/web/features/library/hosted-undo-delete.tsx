"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useUndoDelete } from "./undo-delete";

type HostedUndo = {
  hidden: ReadonlySet<string>;
  begin: (key: string, label: string, commit: () => Promise<void>) => void;
};

const Context = createContext<HostedUndo | null>(null);

export function HostedUndoDeleteProvider({ children }: { children: ReactNode }) {
  const { begin: schedule, shown, undo } = useUndoDelete(false);
  const keys = useRef(new Set<string>());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState("");

  const begin = useCallback<HostedUndo["begin"]>((key, label, commit) => {
    if (keys.current.has(key)) return;
    keys.current.add(key);
    setHidden(new Set(keys.current));
    setError("");
    function restore() {
      keys.current.delete(key);
      setHidden(new Set(keys.current));
    }
    schedule(label, async () => {
      try {
        await commit();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Couldn’t delete this item. Try again.");
      } finally {
        restore();
      }
    }, restore);
  }, [schedule]);

  return <Context.Provider value={{ hidden, begin }}>
    {children}
    {shown && <div className="undo-toast" role="status">
      <span>{String(shown.label)} deleted</span>
      <Button type="button" variant="secondary" className="px-2" onClick={undo}>Undo</Button>
    </div>}
    {!shown && error && <div className="undo-toast" role="alert">
      <span>{error}</span>
      <Button type="button" variant="secondary" className="px-2" onClick={() => setError("")}>Dismiss</Button>
    </div>}
  </Context.Provider>;
}

export function useHostedUndoDelete() {
  const context = useContext(Context);
  if (!context) throw new Error("Hosted undo requires the dashboard provider.");
  return context;
}
