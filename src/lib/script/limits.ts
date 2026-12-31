/**
 * What a script may take. Kept apart from the engine, since the page needs the
 * numbers too and must not load the engine to read them.
 */
export const DEFAULT_DEADLINE_MS = 3000;
export const DEFAULT_MEMORY_BYTES = 64 * 1024 * 1024;

/**
 * How long past its deadline a script has to answer before its worker is
 * ended. The engine only looks at the clock between steps, and one call to a
 * built-in is one step, so this is what stops the call that goes on for ever.
 * It is long enough for an answer that was ready in time to be handed over.
 */
export const GRACE_MS = 2000;

export const ranTooLong = (deadlineMs: number): string =>
  `The script ran longer than ${deadlineMs / 1000}s and was stopped.`;
