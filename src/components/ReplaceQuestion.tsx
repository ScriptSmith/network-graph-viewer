import type { GraphDoc } from "../types";
import { useSeen } from "../useSeen";
import { Dialog } from "./Dialog";
import { TheirName } from "./Message";

interface AnswerProps {
  /** The graph that it is asked about. */
  doc: GraphDoc;
  onReplace: () => void;
  onKeep: () => void;
}

interface ReplaceQuestionProps extends AnswerProps {
  /** The name of the file that would take its place, or null for what was pasted. */
  file: string | null;
}

/** Asked before what was pasted or dropped replaces a graph that can't be had back. */
export function ReplaceQuestion({ file, onKeep, ...answers }: ReplaceQuestionProps) {
  return (
    <Dialog title="Replace this graph?" onClose={onKeep}>
      <p className="dialog-text">
        {file === null ? "The pasted data" : <TheirName name={`"${file}"`} />} will open in its
        place, and any changes you have made will be lost.
      </p>
      <Answers onKeep={onKeep} {...answers} />
    </Dialog>
  );
}

/**
 * The answer that keeps the graph comes first, which gives it the focus: whoever
 * pasted by accident may go on typing. These are a component of their own because
 * the dialog can wait to be shown, and no click counts from before that.
 */
function Answers({ doc, onReplace, onKeep }: AnswerProps) {
  const seen = useSeen(doc);
  return (
    <div className="btn-row dialog-actions">
      <button type="button" className="btn" onClick={(e) => seen(e) && onKeep()}>
        Keep this graph
      </button>
      <button type="button" className="btn" onClick={(e) => seen(e) && onReplace()}>
        Replace the graph
      </button>
    </div>
  );
}
