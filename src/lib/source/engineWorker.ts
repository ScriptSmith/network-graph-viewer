import { readInParts } from "./parts";

/**
 * The engine's worker: its own script, whose address is this worker's name, with
 * parts.ts in place before it makes a request. What the page sends before the
 * script has loaded is kept for it.
 */
readInParts();

// The site has the engine's wasm gzipped (see vite.gzip.ts). It is compiled as it
// is unpacked, which takes a response that says it is wasm.
const request = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const response = await request(input, init);
  if (!response.ok || response.body === null || !response.url.endsWith(".gzip")) return response;
  const wasm = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(wasm, { headers: { "Content-Type": "application/wasm" } });
};

const early: MessageEvent[] = [];
self.onmessage = (event) => void early.push(event);
void import(/* @vite-ignore */ self.name).then(() => {
  for (const event of early) self.onmessage?.(event);
});
