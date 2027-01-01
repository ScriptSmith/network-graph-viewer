import { useEffect, useRef, useState } from "react";
import type { Corner, Overlay, Panel } from "../types";
import { THEME_PREFERENCES, type ThemePreference } from "../lib/hostTheme";
import { MOTION_PREFERENCES, type MotionPreference } from "../useReducedMotion";
import { RENDERERS, type RendererId } from "../render";
import { isNarrow } from "../narrow";
import { listen, useRootNode } from "../RootContext";

const THEME_LABELS: Record<ThemePreference, string> = {
  auto: "System",
  light: "Light",
  dark: "Dark",
};

const MOTION_LABELS: Record<MotionPreference, string> = {
  auto: "System",
  full: "Full",
  reduced: "Reduced",
};

const MOTION_HINTS: Partial<Record<MotionPreference, string>> = { reduced: "No animation" };

const OVERLAY_ITEMS: { key: Overlay; name: string }[] = [
  { key: "legend", name: "Legend" },
  { key: "toolbar", name: "Toolbar" },
  { key: "timeline", name: "Timeline" },
];

const PANEL_NAMES: Record<Panel, string> = {
  sidebar: "Settings",
  table: "Table",
  stats: "Details",
};

type Props = {
  /** The panels that there are, which in a kiosk may not be all of them. */
  panels: readonly Panel[];
  /** Whether the last two have a key each, to be named beside them. */
  hasKeys: boolean;
  hidden: ReadonlySet<Overlay>;
  collapsed: ReadonlySet<Panel>;
  /** False when the current styling produces nothing to put in a legend. */
  legendAvailable: boolean;
  /** False when no column reads as a time axis, so there is nothing to strip. */
  timelineAvailable: boolean;
  /** It is only there once asked for, or once a filter goes by time. */
  timelineShown: boolean;
  /** Where the controls are parked, so the menu opens into the stage, not out of it. */
  corner: Corner;
  theme: ThemePreference;
  onThemeChange: (next: ThemePreference) => void;
  motion: MotionPreference;
  onMotionChange: (next: MotionPreference) => void;
  renderer: RendererId;
  onRendererChange: (next: RendererId) => void;
  /** False where WebGL2 does not exist, which greys the option rather than hiding it. */
  webglAvailable: boolean;
  onSetOverlayVisible: (key: Overlay, visible: boolean) => void;
  onSetPanelOpen: (key: Panel, open: boolean) => void;
  onHideAll: () => void;
  onShowAll: () => void;
  onHidePanels: () => void;
  onShowPanels: () => void;
};

/**
 * One control for the whole window: what the stage draws over the graph, and
 * which panels are taking room around it. The two switches at the bottom, and
 * the keys they name, clear the lot at once and put it back, which is how the
 * graph gets a screen to itself. Hiding the controls closes the menu with them,
 * which is why the faint restore button exists.
 */
export function ViewMenu({
  panels,
  hasKeys,
  hidden,
  collapsed,
  legendAvailable,
  timelineAvailable,
  timelineShown,
  corner,
  theme,
  onThemeChange,
  motion,
  onMotionChange,
  renderer,
  onRendererChange,
  webglAvailable,
  onSetOverlayVisible,
  onSetPanelOpen,
  onHideAll,
  onShowAll,
  onHidePanels,
  onShowPanels,
}: Props) {
  const [open, setOpen] = useState(false);
  const root = useRootNode();
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // At that width a panel is a sheet over the graph, and there's no having them all.
  const narrow = isNarrow();
  const anyHidden = hidden.size > 0 || (!narrow && panels.some((panel) => collapsed.has(panel)));
  const panelsHidden = panels.every((panel) => collapsed.has(panel));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrapRef.current?.contains(e.target)) setOpen(false);
    };
    return listen(root, "pointerdown", onPointerDown);
  }, [open, root]);

  return (
    <div
      className="view-menu-wrap"
      ref={wrapRef}
      onKeyDown={(e) => {
        // Escape closes the menu rather than reaching the stage's own handler,
        // so one press does one thing.
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={open ? "tool-btn active" : "tool-btn"}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? "view-menu" : undefined}
      >
        View
      </button>

      {open && (
        <div className={`view-menu from-${corner}`} id="view-menu" data-no-drag="">
          <p className="view-menu-title">Canvas</p>
          {OVERLAY_ITEMS.map((item) => {
            const unavailable =
              (item.key === "legend" && !legendAvailable) ||
              (item.key === "timeline" && !timelineAvailable);
            const why =
              item.key === "legend"
                ? "Nothing is coloured by a column"
                : "Needs a date or number column";
            return (
              <label key={item.key} className="check-item" title={unavailable ? why : undefined}>
                <input
                  type="checkbox"
                  checked={item.key === "timeline" ? timelineShown : !hidden.has(item.key)}
                  disabled={unavailable}
                  onChange={(e) => onSetOverlayVisible(item.key, e.target.checked)}
                />
                <span className="check-name">{item.name}</span>
              </label>
            );
          })}

          <p className="view-menu-title">Panels</p>
          {panels.map((key) => (
            <label key={key} className="check-item">
              <input
                type="checkbox"
                checked={!collapsed.has(key)}
                onChange={(e) => onSetPanelOpen(key, e.target.checked)}
              />
              <span className="check-name">{PANEL_NAMES[key]}</span>
            </label>
          ))}

          <p className="view-menu-title">Theme</p>
          <div className="view-menu-choice" role="group" aria-label="Theme">
            {THEME_PREFERENCES.map((option) => (
              <button
                key={option}
                type="button"
                className={option === theme ? "choice-btn active" : "choice-btn"}
                aria-pressed={option === theme}
                onClick={() => onThemeChange(option)}
              >
                {THEME_LABELS[option]}
              </button>
            ))}
          </div>

          <p className="view-menu-title">Motion</p>
          <div className="view-menu-choice" role="group" aria-label="Motion">
            {MOTION_PREFERENCES.map((option) => (
              <button
                key={option}
                type="button"
                className={option === motion ? "choice-btn active" : "choice-btn"}
                aria-pressed={option === motion}
                onClick={() => onMotionChange(option)}
                title={MOTION_HINTS[option]}
              >
                {MOTION_LABELS[option]}
              </button>
            ))}
          </div>

          <p className="view-menu-title">Renderer</p>
          <div className="view-menu-choice" role="group" aria-label="Renderer">
            {RENDERERS.map((option) => {
              const unavailable = option.id === "webgl" && !webglAvailable;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={option.id === renderer ? "choice-btn active" : "choice-btn"}
                  aria-pressed={option.id === renderer}
                  disabled={unavailable}
                  onClick={() => onRendererChange(option.id)}
                  title={unavailable ? "This browser has no WebGL2" : option.hint}
                >
                  {option.name}
                </button>
              );
            })}
          </div>

          <div className="view-menu-rule" />
          <button
            type="button"
            className="view-menu-all"
            onClick={() => (anyHidden ? onShowAll() : onHideAll())}
          >
            <span>{anyHidden ? "Show interface" : "Hide interface"}</span>
            {hasKeys && <span className="view-menu-key">H</span>}
          </button>
          {!narrow && (
            <button
              type="button"
              className="view-menu-all"
              onClick={() => (panelsHidden ? onShowPanels() : onHidePanels())}
            >
              <span>{panelsHidden ? "Show panels" : "Hide panels"}</span>
              {hasKeys && <span className="view-menu-key">P</span>}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
