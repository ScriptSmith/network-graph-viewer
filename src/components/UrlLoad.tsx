import { useState } from "react";

interface UrlLoadProps {
  onOpen: (url: string) => void;
  /** What the field starts with. */
  from?: string;
  action?: string;
  busy?: boolean;
}

/**
 * A file by its link, which opens the way a dropped one does. All of it is
 * downloaded, unless it is parquet too large to open whole on a server that can
 * send parts of it.
 * Whether the read works at all is the far server's call: it has to allow
 * cross-origin requests, and the error says so when it does not.
 */
export function UrlLoad({ onOpen, from = "", action = "Open", busy = false }: UrlLoadProps) {
  const [url, setUrl] = useState(from);

  return (
    <div className="gist-load">
      <input
        className="control"
        type="text"
        value={url}
        placeholder="https://…/edges.parquet"
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && url.trim() && !busy) onOpen(url.trim());
        }}
        aria-label="Link to a file"
      />
      <button
        type="button"
        className="btn"
        disabled={busy || url.trim() === ""}
        onClick={() => onOpen(url.trim())}
      >
        {action}
      </button>
    </div>
  );
}
