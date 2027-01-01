interface HistoryButtonProps {
  way: "Undo" | "Redo";
  /** What it would take back or make again, or null for nothing. */
  label: string | null;
  onClick: () => void;
}

export function HistoryButton({ way, label, onClick }: HistoryButtonProps) {
  const said = label === null ? `Nothing to ${way.toLowerCase()}` : `${way} ${label}`;
  return (
    <button
      type="button"
      className="tool-btn tool-icon"
      disabled={label === null}
      onClick={onClick}
      title={said}
      aria-label={said}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path
          d="M6 3 2.5 6.5 6 10M2.5 6.5H10a3.5 3.5 0 0 1 0 7H7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          transform={way === "Redo" ? "matrix(-1 0 0 1 16 0)" : undefined}
        />
      </svg>
    </button>
  );
}
