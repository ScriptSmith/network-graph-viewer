import { useCallback, useEffect, useRef } from "react";

/**
 * Whether an answer was given to the question that is on the screen. A click
 * waits for as long as the page is busy, which bringing in a large file can
 * make seconds, and by then another question can be in the place of the one
 * that was read. So an answer counts from when this question could be seen, and
 * anything else that it is `about` makes it another one.
 */
export function useSeen(about: unknown): (answer: { timeStamp: number }) => boolean {
  const seen = useRef<{ about: unknown; since: number }>({ about: null, since: Infinity });
  useEffect(() => {
    let drawn: ReturnType<typeof setTimeout>;
    // The frame is drawn once this has been called, and the timer comes after.
    const frame = requestAnimationFrame(() => {
      drawn = setTimeout(() => {
        seen.current = { about, since: performance.now() };
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(drawn);
    };
  }, [about]);
  return useCallback(
    ({ timeStamp }) => seen.current.about === about && timeStamp >= seen.current.since,
    [about],
  );
}
