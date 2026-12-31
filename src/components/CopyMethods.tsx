import { useEffect, useState } from "react";
import type { GraphDoc } from "../types";
import { methodsSummary } from "../lib/methods";

const COPIED_MS = 2000;

/** Copies how every computed column was made, for the methods section of a paper. */
export function CopyMethods({ doc }: { doc: GraphDoc }) {
  const [copied, setCopied] = useState(false);
  /** The text itself, where the browser wouldn't let the page copy it. */
  const [blocked, setBlocked] = useState<string | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // What is on show is of the columns as they were.
  const [shownFor, setShownFor] = useState(doc);
  if (shownFor !== doc) {
    setShownFor(doc);
    setBlocked(null);
  }

  const copy = async () => {
    const text = methodsSummary(doc);
    setBlocked(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setBlocked(text);
    }
  };

  return (
    <>
      <div className="btn-row">
        <button
          type="button"
          className="btn"
          onClick={() => void copy()}
          title="How each computed column was made, as text for a paper"
        >
          {copied ? "Copied" : "Copy methods"}
        </button>
      </div>
      <span className="visually-hidden" role="status">
        {copied ? "The methods were copied to the clipboard." : ""}
      </span>
      {blocked !== null && (
        <>
          <p className="warn">
            This browser would not let the page reach the clipboard. Copy the text from here.
          </p>
          <textarea
            className="control"
            readOnly
            rows={8}
            value={blocked}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="How the computed columns were made"
          />
        </>
      )}
    </>
  );
}
