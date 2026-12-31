import type { GraphDoc, GraphStyle } from "../../types";

export interface Position {
  x: number;
  y: number;
}

/** What every importer returns: a document, and positions if the file had any. */
export interface ImportedGraph {
  doc: GraphDoc;
  positions?: Map<string, Position>;
  /**
   * Appearance the file settled rather than left to be guessed, laid over
   * `guessStyle` on arrival. A format only says anything here when it states
   * something the columns cannot: which of them its nodes are called by, for one.
   */
  style?: Partial<GraphStyle>;
  /** What the user should know of the file that the document doesn't show. */
  notice?: string;
}
