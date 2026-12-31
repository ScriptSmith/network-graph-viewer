import { useEffect, useReducer, useState } from "react";
import type { BaseGraph } from "./types";
import { answerTo, ask, type Answer, type Question } from "./lib/metrics/answers";

/**
 * One ranking of a graph, or its network figures: null while it is being
 * worked out, and "failed" if it can't be. A null question asks nothing.
 */
export function useAnswer<Q extends Question>(
  base: BaseGraph | null,
  question: Q | null,
): Answer<Q> | "failed" | null {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const answer = base === null || question === null ? undefined : answerTo(base, question);

  useEffect(() => {
    if (base === null || question === null) return;
    // It can have come in between the render and here.
    if (answerTo(base, question) === undefined) return ask(base, question, refresh);
    if (answer === undefined) refresh();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [base, question]);

  return answer ?? null;
}

/** Whether something has been going on for long enough to be worth saying. */
export function useSlow(going: boolean, ms = 400): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!going) return;
    const timer = window.setTimeout(() => setSlow(true), ms);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [going, ms]);
  return going && slow;
}
