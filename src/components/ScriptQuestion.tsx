import { nameNow } from "../lib/doc";
import type { ScriptRecipe } from "../lib/runs";
import { useSeen } from "../useSeen";
import { TheirName } from "./Message";
import { ScriptCode } from "./ScriptCode";

interface ScriptQuestionProps {
  runs: ScriptRecipe[];
  onAnswer: (run: boolean) => void;
}

/**
 * Asked before scripts that came with a file are run on other rows. It shows
 * the code that would run, and not what the columns say of how they were made:
 * whoever wrote the file can have made those two differ.
 */
export function ScriptQuestion({ runs, onAnswer }: ScriptQuestionProps) {
  const seen = useSeen(runs);
  const one = runs.length === 1;
  return (
    <section className="script-question" aria-label="Scripts that came with this graph">
      <p role="status">
        This graph came with {one ? "a script" : `${runs.length} scripts`} that you haven't run
        here. {one ? "It writes a column" : "They write columns"} from the new rows. Run{" "}
        {one ? "it" : "them"} if you trust where the graph is from.
      </p>
      <div className="script-question-code">
        {runs.map((run, i) => (
          <div key={i}>
            <h3>
              <TheirName name={nameNow(run.renamed, run.column) ?? run.column} /> (
              {run.target === "nodes" ? "node" : "edge"} column)
            </h3>
            <ScriptCode code={run.script} />
          </div>
        ))}
      </div>
      <div className="btn-row">
        <button type="button" className="btn" onClick={(e) => seen(e) && onAnswer(true)}>
          Run {one ? "the script" : "the scripts"}
        </button>
        <button type="button" className="btn" onClick={(e) => seen(e) && onAnswer(false)}>
          Go on without {one ? "it" : "them"}
        </button>
      </div>
    </section>
  );
}
