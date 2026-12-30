import { useLayoutEffect, useMemo, useRef } from "react";
import type { BaseGraph, GraphStyle } from "./types";
import { CENTRALITY_TOKENS, type StyleScores } from "./lib/graph";
import type { CentralityKind } from "./lib/metrics";
import { useAnswer } from "./useAnswer";

/** What the size or the colour of the nodes goes by, as the picture has it. */
interface Channel {
  token: string;
  /** Null unless the token names a ranking that the worker works out. */
  scores: Map<string, number> | null;
}

/** No node has a score, which is drawn the way any missing number is. */
const NO_SCORES = new Map<string, number>();

/**
 * One of the two, which goes on showing what it did until the scores asked for
 * have come in: the last thing asked for if that is new, and the last scores if
 * the graph is what changed. A document that opens asking for scores has
 * nothing to go on showing, so its nodes start out plain.
 */
function useChannel(base: BaseGraph | null, arrival: number, token: string) {
  const ranked = CENTRALITY_TOKENS[token];
  // Counting links takes no longer than drawing them does.
  const kind = ranked === undefined || ranked === "degree" ? null : ranked;
  const answer = useAnswer(base, kind);
  const last = useRef<{ arrival: number; channel: Channel } | null>(null);

  const channel = useMemo((): Channel => {
    if (kind === null) return { token, scores: null };
    if (answer === "failed") return { token, scores: NO_SCORES };
    if (answer !== null) return { token, scores: answer.scores };
    return last.current?.arrival === arrival ? last.current.channel : { token, scores: NO_SCORES };
  }, [arrival, token, kind, answer]);
  useLayoutEffect(() => {
    last.current = { arrival, channel };
  }, [arrival, channel]);

  const state =
    kind === null
      ? "ready"
      : answer === null
        ? "working"
        : answer === "failed"
          ? "failed"
          : answer.settled
            ? "ready"
            : "unsettled";
  return { channel, kind, state } as const;
}

export interface ShownStyle {
  /** The style as the picture has it, which can be a step behind the one asked for. */
  style: GraphStyle;
  scores: StyleScores;
  /** The rankings still being worked out. */
  working: CentralityKind[];
  /** The ones that could not be, and the ones that ran out of time to settle. */
  failed: CentralityKind[];
  unsettled: CentralityKind[];
}

export function useShownStyle(
  base: BaseGraph | null,
  arrival: number,
  style: GraphStyle,
): ShownStyle {
  const color = useChannel(base, arrival, style.nodeColor);
  const size = useChannel(base, arrival, style.nodeSize);

  const nodeColor = color.channel.token;
  const nodeSize = size.channel.token;
  const shown = useMemo(
    () =>
      nodeColor === style.nodeColor && nodeSize === style.nodeSize
        ? style
        : { ...style, nodeColor, nodeSize },
    [style, nodeColor, nodeSize],
  );
  const scores = useMemo(
    () => ({ color: color.channel.scores, size: size.channel.scores }),
    [color.channel, size.channel],
  );

  const inState = (state: typeof color.state): CentralityKind[] => {
    const kinds = new Set<CentralityKind>();
    for (const c of [color, size]) if (c.state === state && c.kind !== null) kinds.add(c.kind);
    return [...kinds];
  };
  return {
    style: shown,
    scores,
    working: inState("working"),
    failed: inState("failed"),
    unsettled: inState("unsettled"),
  };
}
