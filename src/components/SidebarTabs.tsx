import type { KeyboardEvent } from "react";
import { SIDEBAR_TABS, tabIds, type SidebarTab } from "../lib/sidebarTabs";

/** Drawn in a box of 16 by 16, as lines. */
const ICONS: Record<SidebarTab | "narrow", string> = {
  data: "M2.5 3h11v10h-11zM2.5 6.5h11M6.5 6.5V13",
  filters: "M2.5 3h11L9.5 8v5l-3-1.5V8z",
  style: "M8 2.5c2.6 2.9 4 5 4 6.9a4 4 0 0 1-8 0c0-1.9 1.4-4 4-6.9z",
  layout:
    "M8 6a1.75 1.75 0 1 0 0-3.5A1.75 1.75 0 0 0 8 6zM4.25 13.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5zM11.75 13.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5zM7.2 5.7l-2.1 4.4M8.8 5.7l2.1 4.4M6 11.75h4",
  measures: "M3 13V9.5M8 13V3M13 13V6.5",
  export: "M8 10V2.5M5 5.5l3-3 3 3M3 9.5V13h10V9.5",
  narrow: "M8 4 4 8l4 4M12.5 4l-4 4 4 4",
};

const Icon = ({ of, flipped = false }: { of: keyof typeof ICONS; flipped?: boolean }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <path
      d={ICONS[of]}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      transform={flipped ? "matrix(-1 0 0 1 16 0)" : undefined}
    />
  </svg>
);

const nameOf = (tab: SidebarTab) => tab[0].toUpperCase() + tab.slice(1);

interface SidebarTabsProps {
  /** What the ids of the tabs and their panels begin with. */
  id: string;
  shown: SidebarTab;
  onShow: (tab: SidebarTab) => void;
  /** Whether the tabs are icons alone. */
  compact: boolean;
  onCompactChange: (compact: boolean) => void;
  /** How many filters are on. */
  filters: number;
}

export function SidebarTabs({
  id,
  shown,
  onShow,
  compact,
  onCompactChange,
  filters,
}: SidebarTabsProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = SIDEBAR_TABS.length - 1;
    const at = SIDEBAR_TABS.indexOf(shown);
    const to = {
      ArrowDown: at === last ? 0 : at + 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    onShow(SIDEBAR_TABS[to]);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };

  return (
    <div className="side-rail">
      <div
        role="tablist"
        aria-label="Settings"
        aria-orientation="vertical"
        className="side-tabs"
        onKeyDown={onKeyDown}
      >
        {SIDEBAR_TABS.map((tab) => {
          const count = tab === "filters" ? filters : 0;
          const ids = tabIds(id, tab);
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              id={ids.tab}
              aria-controls={ids.panel}
              aria-selected={tab === shown}
              aria-label={count > 0 ? `${nameOf(tab)}, ${count} on` : nameOf(tab)}
              tabIndex={tab === shown ? 0 : -1}
              className="side-tab"
              title={compact ? nameOf(tab) : undefined}
              onClick={() => onShow(tab)}
            >
              <Icon of={tab} />
              {!compact && <span>{nameOf(tab)}</span>}
              {count > 0 && <span className="side-tab-count">{count}</span>}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="side-tab side-compact"
        aria-pressed={compact}
        aria-label="Compact tabs"
        title={compact ? "Show the names of the tabs" : "Show the tabs as icons"}
        onClick={() => onCompactChange(!compact)}
      >
        <Icon of="narrow" flipped={compact} />
        {!compact && <span>Compact</span>}
      </button>
    </div>
  );
}
