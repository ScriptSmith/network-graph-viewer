import type { Progress } from "../lib/metrics";

/** How far a long run is, and the way to stop it. */
export function RunStatus({
  what,
  progress,
  onStop,
}: {
  /** What the run is, for as long as it has not said more. */
  what: string;
  progress: Progress | null;
  onStop: () => void;
}) {
  const share = progress?.share;
  return (
    <div className="run-status">
      <span className="note">
        {progress?.on ?? what}
        {share === undefined ? "…" : `: ${Math.floor(100 * share)}%`}
      </span>
      <progress aria-label={what} value={share} />
      <button type="button" className="btn btn-quiet" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}
