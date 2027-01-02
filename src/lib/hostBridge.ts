/**
 * Talking to the page around a kiosk.
 *
 * Messages are plain objects tagged `{ ngv: 1, type, … }`, sent with
 * `postMessage` between this window and its parent. Only the parent window is
 * listened to, and only in kiosk mode. The commands carry data the app already
 * opens from a link (a workspace or a `#data=` payload) or pick between things
 * it already shows, so a message can do no more than a link could.
 *
 * `docs/kiosk.md` describes the same messages to whoever writes the page around
 * it, so a change to one of them goes in both.
 *
 * To the app:
 *   { type: "load", workspace }  a `.ngv.json` text or the object it parses to
 *   { type: "link", payload }    the payload of a `#data=` link
 *   { type: "sample", id }       one of the shipped networks
 *   { type: "select", id, center? }  a node id, or null to clear
 *   { type: "fit" } { type: "reheat" } { type: "layout", id } { type: "theme", theme }
 *   { type: "ping" }             answered with `ready`
 *
 * From the app:
 *   { type: "ready", samples }   once, and again on `ping`
 *   { type: "loaded", nodes, edges }  for each graph that opens, and when a filter or an edit
 *                                changes the counts
 *   { type: "select", id, label, degree, neighbors }  id null when cleared
 *   { type: "activity" }         a pointer is down or moving here, at most four a second, so
 *                                a host can tell the page is in use (its own listeners cannot
 *                                see into this window)
 *   { type: "error", message }   once for each `load`, `link`, `sample`, `select`, `layout` or
 *                                `theme` that could not be carried out, and for a graph in the
 *                                address that would not open. Also when drawing the graph
 *                                fails, which may be some time after its `loaded`. Nothing is
 *                                on screen then, and the next `load`, `link` or `sample` opens
 *                                as usual
 *
 * A message that is not one of the commands above is ignored, without an error:
 * a host that sent one back would otherwise be answered forever.
 */
import { SAMPLES } from "../samples";
import { isThemePreference, type ThemePreference } from "./hostTheme";
import type { LayoutId } from "./layouts";

export const BRIDGE_VERSION = 1;

/** Layouts that need nothing but the graph; "script" and "geo" need more. */
export const BRIDGE_LAYOUTS: readonly LayoutId[] = [
  "force",
  "forceatlas2",
  "gpu",
  "hierarchy",
  "radial",
  "circle",
  "grid",
  "circlepack",
];

/** Generous next to any real workspace; keeps a message from being a bomb. */
export const MAX_WORKSPACE_CHARS = 32 * 1024 * 1024;

export type HostCommand =
  | { type: "load"; workspace: string }
  | { type: "link"; payload: string }
  | { type: "sample"; id: string }
  | { type: "select"; id: string | null; center: boolean }
  | { type: "fit" }
  | { type: "reheat" }
  | { type: "layout"; id: LayoutId }
  | { type: "theme"; theme: ThemePreference }
  | { type: "ping" };

export type AppMessage =
  | { type: "ready"; samples: string[] }
  | { type: "loaded"; nodes: number; edges: number }
  | { type: "select"; id: string | null; label: string; degree: number; neighbors: string[] }
  | { type: "activity" }
  | { type: "error"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A workspace as text. What crosses `postMessage` can hold what JSON cannot, a
 * BigInt or a cycle, and those are refused here with the reason.
 */
function workspaceText(workspace: unknown): string {
  if (typeof workspace === "string") return workspace;
  if (!isRecord(workspace)) {
    throw new Error("A load message needs a workspace, as text or as an object.");
  }
  try {
    return JSON.stringify(workspace);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`That workspace cannot be written as JSON: ${reason}`);
  }
}

function withinLimit(text: string): string {
  if (text.length > MAX_WORKSPACE_CHARS) throw new Error("That graph is too large to send.");
  return text;
}

/**
 * A command from the host, or null for anything that is not one. One that is
 * named and cannot be used throws, with the message to send back.
 */
export function parseHostCommand(data: unknown): HostCommand | null {
  if (!isRecord(data) || data.ngv !== BRIDGE_VERSION) return null;
  switch (data.type) {
    case "load":
      return { type: "load", workspace: withinLimit(workspaceText(data.workspace)) };
    case "link":
      if (typeof data.payload !== "string") {
        throw new Error("A link message needs a payload, the part of a link after #data=.");
      }
      return { type: "link", payload: withinLimit(data.payload) };
    case "sample":
      if (typeof data.id !== "string") throw new Error("A sample message needs an id.");
      return { type: "sample", id: data.id };
    case "select":
      if (data.id !== null && typeof data.id !== "string") {
        throw new Error("A select message needs a node id as text, or null.");
      }
      return { type: "select", id: data.id, center: data.center !== false };
    case "fit":
    case "reheat":
    case "ping":
      return { type: data.type };
    case "layout":
      if (!(BRIDGE_LAYOUTS as readonly unknown[]).includes(data.id)) {
        throw new Error(`The layout has to be one of ${BRIDGE_LAYOUTS.join(", ")}.`);
      }
      return { type: "layout", id: data.id as LayoutId };
    case "theme":
      if (!isThemePreference(data.theme)) {
        throw new Error("The theme has to be auto, light or dark.");
      }
      return { type: "theme", theme: data.theme };
    default:
      return null;
  }
}

/**
 * Send to the parent window. The target origin is "*" because the host is
 * origin-agnostic by design; nothing sent here is more than what the host
 * could read off the graph it supplied.
 */
export function sendToHost(message: AppMessage): void {
  if (typeof window === "undefined" || window.parent === window) return;
  window.parent.postMessage({ ngv: BRIDGE_VERSION, ...message }, "*");
}

/** Say that commands are heard here, and which samples there are to ask for. */
export const sendReady = (): void =>
  sendToHost({ type: "ready", samples: SAMPLES.map((n) => n.id) });
