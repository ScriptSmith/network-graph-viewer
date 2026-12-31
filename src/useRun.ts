import { useEffect, useRef, useState } from "react";
import type { Progress } from "./lib/metrics";
import type { RunWatch } from "./lib/metrics/runner";

/** What a panel says of a result that came too late to be of use. */
export const GRAPH_CHANGED =
  "The graph changed while this was running, so the result was left out. Run it again.";

const STOPPED = Symbol();

/**
 * One long run at a time, with how far it is and a way to stop it. `tables` stands
 * for the rows it is about: when others take their place it ends, and fails with
 * the word that the graph changed.
 */
export function useRun(tables?: symbol) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);
  const current = useRef<AbortController | null>(null);

  const stop = () => current.current?.abort(STOPPED);
  // Also when the panel goes, and nobody is left to see what comes of it.
  useEffect(() => () => current.current?.abort(new Error(GRAPH_CHANGED)), [tables]);

  /** What came of the work, or null when it was stopped. */
  const start = async <T>(work: (watch: RunWatch) => Promise<T>): Promise<T | null> => {
    const mine = new AbortController();
    stop();
    current.current = mine;
    setProgress(null);
    setRunning(true);
    try {
      return await work({
        signal: mine.signal,
        onProgress: (next) => {
          if (current.current === mine) setProgress(next);
        },
      });
    } catch (e) {
      if (mine.signal.reason === STOPPED) return null;
      throw e;
    } finally {
      if (current.current === mine) setRunning(false);
    }
  };

  return { running, progress, start, stop };
}
