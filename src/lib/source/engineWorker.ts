import { readInParts } from "./parts";

/**
 * The engine's worker: its own script, whose address is this worker's name, with
 * parts.ts in place before it makes a request. What the page sends before the
 * script has loaded is kept for it.
 */
readInParts();

const early: MessageEvent[] = [];
self.onmessage = (event) => void early.push(event);
void import(/* @vite-ignore */ self.name).then(() => {
  for (const event of early) self.onmessage?.(event);
});
