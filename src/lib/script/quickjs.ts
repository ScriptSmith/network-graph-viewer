import type { QuickJSWASMModule } from "quickjs-emscripten-core";
import { DEFAULT_DEADLINE_MS, DEFAULT_MEMORY_BYTES, ranTooLong } from "./limits";

/**
 * User scripts run inside QuickJS compiled to WebAssembly, not in this realm.
 *
 * That buys three things `new Function` cannot: an interrupt handler, so an
 * infinite loop unwinds at a deadline instead of wedging the thread (one endless
 * call to a built-in never gets that far, and is the page's to end); a memory
 * ceiling, so a runaway allocation throws instead of taking the tab with it;
 * and a global scope that starts empty, so there is no `fetch`, no DOM and no
 * storage to reach for rather than a list of globals to remember to delete.
 *
 * It stops accidents, and it stops a script from sending anything itself. It
 * can't stop what a script returns, which goes into a column, from holding all
 * that the script read. The app keeps that in by asking again, once a script
 * has run, before it fetches any picture (`imagesAllowed` in
 * `useDocHistory.ts`), and by never making a link of an address that one wrote
 * (`NodeDetails.tsx`). Whatever comes to act on what a cell says has to do the
 * same.
 *
 * Nor can a script make code out of text. A script that came with a file is
 * shown before it is run, and one that ran what it found in a cell would run
 * what nobody was shown.
 */

const MAX_STACK_BYTES = 1024 * 1024;

let modulePromise: Promise<QuickJSWASMModule> | null = null;

/**
 * The engine is ~500 KB of WebAssembly, so it is fetched the first time a
 * script actually runs and never for anyone who does not write one.
 *
 * A failed fetch clears the cache rather than keeping the rejection: the usual
 * reason to be here twice is that the first attempt lost the network, and a
 * remembered rejection would make that permanent for the rest of the session.
 */
async function engine(): Promise<QuickJSWASMModule> {
  modulePromise ??= (async () => {
    const [core, variant] = await Promise.all([
      import("quickjs-emscripten-core"),
      import("@jitl/quickjs-wasmfile-release-sync"),
    ]);
    return core.newQuickJSWASMModuleFromVariant(variant.default);
  })().catch((e: unknown) => {
    modulePromise = null;
    throw e;
  });
  return modulePromise;
}

export interface ScriptOptions {
  deadlineMs?: number;
  memoryBytes?: number;
  /** Called when the engine is loaded and the deadline starts to count. */
  onStart?: () => void;
}

/**
 * Math.random and the clock are replaced with fixed, seeded versions. A metric
 * or layout that changes every time you press Run is worse than useless when
 * the result becomes a column you filter and style by.
 */
const PRELUDE = `
globalThis.Math.random = (() => {
  let seed = 0x2545f491;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
})();
globalThis.Date.now = () => 0;
// The constructor reads the same clock, so pinning only \`now\` would leave
// \`new Date()\` as a way back to a value that changes between runs.
globalThis.Date = new Proxy(globalThis.Date, {
  construct: (target, args) => new target(...(args.length === 0 ? [0] : args)),
});
// What makes a function out of text is on the prototype of every kind of
// function as well, whether or not the global is there.
delete globalThis.eval;
delete globalThis.Function;
for (const made of [() => {}, async () => {}, function* () {}, async function* () {}]) {
  Object.defineProperty(Object.getPrototypeOf(made), "constructor", { value: undefined });
}
`;

const TOO_DEEP =
  "The script called itself too deeply, or made something that is nested too deeply, and was stopped.";

/** How much is said of what a script threw. */
const MOST_THROWN = 300;

/** A script can throw anything: an error goes by its name, the rest by what it holds. */
function thrownWords(thrown: unknown): string {
  const { name, message } = (typeof thrown === "object" && thrown ? thrown : {}) as Partial<Error>;
  const text =
    typeof message === "string"
      ? [typeof name === "string" ? name : "Error", message].filter(Boolean).join(": ")
      : typeof thrown === "object"
        ? JSON.stringify(thrown)
        : String(thrown);
  return text.length > MOST_THROWN ? `${text.slice(0, MOST_THROWN)}…` : text;
}

export class ScriptError extends Error {
  detail?: string;

  constructor(message: string, detail?: string) {
    super(message);
    this.name = "ScriptError";
    this.detail = detail;
  }
}

/**
 * Run `code` as the body of a function taking `graph` and returning a value.
 * The graph goes in as one JSON string and the result comes back as another:
 * crossing the WebAssembly boundary per node would be slow and would leak
 * handles the moment a dispose was missed.
 */
export async function runScript<T = unknown>(
  code: string,
  payload: unknown,
  options: ScriptOptions = {},
): Promise<T> {
  const QuickJS = await engine();
  options.onStart?.();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(options.memoryBytes ?? DEFAULT_MEMORY_BYTES);
  runtime.setMaxStackSize(MAX_STACK_BYTES);

  // `performance.now`, not `Date.now`: the wall clock moves when the system
  // corrects it, and a correction backwards would extend a deadline whose whole
  // job is to be the thing a runaway script cannot outlast.
  const deadline = performance.now() + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  let interrupted = false;
  runtime.setInterruptHandler(() => {
    if (performance.now() <= deadline) return false;
    interrupted = true;
    return true;
  });

  const context = runtime.newContext();
  let spoiled = false;
  try {
    const json = context.newString(JSON.stringify(payload));
    context.setProp(context.global, "__GRAPH__", json);
    json.dispose();

    // On its own and first, since the script could declare something over what
    // it uses, and declarations are made before any of the code around them runs.
    context.unwrapResult(context.evalCode(PRELUDE)).dispose();
    const source = `
JSON.stringify((function (graph) {
${code}
})(JSON.parse(__GRAPH__)) ?? null)`;

    const result = context.evalCode(source);
    if (result.error) {
      const dumped = context.dump(result.error) as unknown;
      result.error.dispose();
      if (interrupted) {
        throw new ScriptError(ranTooLong(options.deadlineMs ?? DEFAULT_DEADLINE_MS));
      }
      const detail = thrownWords(dumped);
      // The second is from `JSON.parse`.
      if (/^(Internal|Syntax)Error: stack overflow$/.test(detail)) throw new ScriptError(TOO_DEEP);
      throw new ScriptError("The script threw.", detail);
    }

    const text = context.getString(result.value);
    result.value.dispose();
    return JSON.parse(text) as T;
  } catch (e) {
    if (e instanceof ScriptError) throw e;
    // The engine's calls take room on the browser's stack as well, and that can
    // run out before the engine's own limit is reached. This leaves the engine
    // in the middle of a call, where tidying up would abort. So it is let go of
    // as it is, and the next script gets another.
    spoiled = true;
    modulePromise = null;
    // Firefox has a name of its own for it.
    const ranOut = e instanceof Error && ["RangeError", "InternalError"].includes(e.name);
    throw ranOut ? new ScriptError(TOO_DEEP) : e;
  } finally {
    if (!spoiled) {
      context.dispose();
      runtime.dispose();
    }
  }
}
