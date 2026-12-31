import { useEffect, useRef, useState } from "react";
import type { Progress } from "./lib/metrics";
import type { RunWatch } from "./lib/metrics/runner";

/** One long run at a time, with how far it is and a way to stop it. */
export function useRun() {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);
  const current = useRef<AbortController | null>(null);

  const stop = () => current.current?.abort();
  // Nobody is left to see what comes of it.
  useEffect(() => () => current.current?.abort(), []);

  /** What came of the work, or null when it was stopped. */
  const start = async <T>(work: (watch: RunWatch) => Promise<T>): Promise<T | null> => {
    const mine = new AbortController();
    current.current?.abort();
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
      if (mine.signal.aborted) return null;
      throw e;
    } finally {
      if (current.current === mine) setRunning(false);
    }
  };

  return { running, progress, start, stop };
}
