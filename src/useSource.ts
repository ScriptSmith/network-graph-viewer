import { useCallback, useRef, useState } from "react";
import {
  checkUrl,
  fetchFile,
  plainUrl,
  probeFile,
  SOURCE_EXTENSIONS,
  sourceRefMatches,
  sourceRefOf,
  urlFileName,
  WORKING_SET_LIMIT,
} from "./lib/source";
import type {
  DataSource,
  EdgeSelection,
  MaterializeResult,
  SourceRef,
  SourceSchema,
} from "./lib/source";
import { TEXT_EXTENSIONS, type SavedSource } from "./lib/io";
import { ACCEPTED_EXTENSIONS, guessMapping } from "./lib/parse";

/**
 * The one owner of a source engine's lifetime.
 *
 * The protocol used to be spread over App's callbacks, each knowing a slice
 * of it, which is exactly how loading a sample over a live source left the
 * old engine attached and double-click re-materializing the old file over the
 * new graph. Here the whole of it lives in one place: a source is `pending`
 * (opened, waiting for a selection), `live` (behind the working set on
 * stage), or `detached` (named by a reopened workspace or by rows an undo
 * brought back, its recipe known but its engine gone), and every document
 * arrival calls `release`, which lets all of it go. The only arrival that must
 * not release is the one that promotes the pending source itself, which is
 * `load`'s own act. An update is no arrival, since the graph stays open: it
 * calls `restore` with null, and a source still pending is left on its card.
 */

/** A source opened and waiting for the reader to say what to take from it. */
export interface PendingSource {
  /** Tells this opening from any other, of the same file too. */
  id: number;
  name: string;
  ref: SourceRef;
  source: DataSource;
  schema: SourceSchema;
  selection: EdgeSelection;
}

/**
 * The source the working set on stage was carved from, kept live.
 *
 * Held rather than closed because the working set is a view of something
 * larger, and the questions that follow are asked of the source rather than
 * of the view: expanding from a node at the edge of a neighbourhood has to go
 * back to the file, since the rows it wants were never brought in.
 */
export interface LiveSource {
  /** The one it had while it was pending. */
  id: number;
  ref: SourceRef;
  source: DataSource;
  schema: SourceSchema;
  selection: EdgeSelection;
}

/** How an engine is obtained, injectable so the tests hand in a fake. */
export type EngineFactory = (input: File | { url: string }) => Promise<DataSource>;

const defaultEngine: EngineFactory = async (input) => {
  // `#duckdb` is aliased per vite config: the page build gets the engine, the
  // widget, standalone and kiosk builds a stub that throws. The first two would
  // fold the wasm into a bundle that must stay small, and a kiosk opens no files.
  const { duckdbSource } = await import("#duckdb");
  return duckdbSource(input);
};

/** A file or link on its way in. */
interface Opening {
  /** Its place in the order they were asked for. */
  turn: number;
  wanted: () => boolean;
  /** Ends its requests and its engine. */
  end: AbortController;
}

/**
 * What came of opening one: a card, or the file itself where it is to be read
 * whole. Null when it was given up, or something else was opened in its place.
 */
type Opened = PendingSource | File | null;

export interface SourceApi {
  /** A file too large to open whole, waiting for the reader's selection. */
  pending: PendingSource | null;
  /** True from a link or a large file being taken up until it is here, or its card is. */
  opening: boolean;
  /** The open card's Load in flight. */
  pendingBusy: boolean;
  pendingError: string | null;
  live: LiveSource | null;
  /** The live card's Reload (or a re-attach) in flight. */
  liveBusy: boolean;
  liveError: string | null;
  /** A workspace's saved recipe with no engine behind it yet. */
  detached: SavedSource | null;
  /** Mirror of `live` for handlers installed once; always current. */
  liveRef: { readonly current: LiveSource | null };
  /**
   * Open a file as a source if it is over the limit, and give it back if not.
   * `wanted` says whether nothing asked for later has arrived in its place.
   */
  open: (file: File, wanted: () => boolean) => Promise<Opened>;
  /**
   * Open a remote URL as a source if it is a table over the limit, and otherwise
   * give back its file, downloaded. Throws on failure.
   */
  openUrl: (url: string, wanted: () => boolean) => Promise<Opened>;
  /** Give up what is on its way in, and leave everything as it was before it. */
  stopOpening: () => void;
  /** The same if what has just arrived was asked for after it. */
  stopOvertaken: () => void;
  setPendingSelection: (next: EdgeSelection) => void;
  setLiveSelection: (next: EdgeSelection) => void;
  /** Materialize the pending selection and promote it to live. */
  load: () => Promise<MaterializeResult | null>;
  /** Materialize a new selection against the live source. */
  reload: (selection: EdgeSelection) => Promise<MaterializeResult | null>;
  /**
   * Stand behind the rows on stage as they stand in the history or in a
   * reopened workspace. An engine that is still attached stays, and otherwise
   * the recipe is detached. Null lets go of both, for rows from no source.
   */
  restore: (saved: SavedSource | null) => void;
  /** Re-attach a detached file recipe by offering the file again. */
  reattach: (file: File) => Promise<void>;
  /**
   * Re-attach a detached URL recipe. The link is asked for again because only
   * the part before its query was saved.
   */
  reattachUrl: (url: string) => Promise<void>;
  /** Give up the load or the reload in flight, and keep its card as it was. */
  stop: () => void;
  /** The same for a re-attach, which ends its engine too. */
  stopReattach: () => void;
  /** Back out of the pending source. */
  cancel: () => void;
  /**
   * Let everything go but an opening that is still wanted, since that was asked
   * for after what has arrived. Called from every document-arrival path but the
   * one of `load`, which calls `stopOvertaken`.
   */
  release: () => void;
}

/**
 * Whether a link is to a file that the app reads whole itself, as it does a
 * dropped one: the graph formats and Excel's. One whose name doesn't say what it
 * is goes to the engine, as text.
 */
export function isWholeUrl(url: string): boolean {
  const name = urlFileName(url).toLowerCase();
  const isNamed = (extensions: string[]) => extensions.some((ext) => name.endsWith(ext));
  return (isNamed(TEXT_EXTENSIONS) || isNamed(ACCEPTED_EXTENSIONS)) && !isNamed(SOURCE_EXTENSIONS);
}

/**
 * http(s) only, and never credentials: the same rule `validSource` holds. Nor a
 * file that is read whole, which a workspace saved by an older version may name.
 */
export function checkSourceUrl(url: string): string | null {
  const reason = checkUrl(url);
  if (reason === null && isWholeUrl(url)) {
    return "A file of that kind is opened whole, so there is no more of it to bring in. Open the link as a file of its own.";
  }
  return reason;
}

export function useSource(options: { engineFor?: EngineFactory } = {}): SourceApi {
  const engineFor = options.engineFor ?? defaultEngine;
  const [pending, setPending] = useState<PendingSource | null>(null);
  const [opening, setOpening] = useState(false);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [live, setLive] = useState<LiveSource | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [detached, setDetached] = useState<SavedSource | null>(null);

  // Refs mirror the states that async work and once-installed handlers read,
  // written through the setters below so they can never drift.
  const pendingRef = useRef<PendingSource | null>(null);
  const liveRef = useRef<LiveSource | null>(null);
  const detachedRef = useRef<SavedSource | null>(null);

  const putPending = useCallback((next: PendingSource | null) => {
    pendingRef.current = next;
    setPending(next);
  }, []);
  const putLive = useCallback((next: LiveSource | null) => {
    liveRef.current = next;
    setLive(next);
  }, []);
  const putDetached = useCallback((next: SavedSource | null) => {
    detachedRef.current = next;
    setDetached(next);
  }, []);

  const openingRef = useRef<Opening | null>(null);
  const turns = useRef(0);
  const opened = useRef(0);

  /** The load and the reload in flight, for one that is given up to find out. */
  const loadingRef = useRef<symbol | null>(null);
  const reloadingRef = useRef<symbol | null>(null);
  /** Ends the requests and the engine of the re-attach in flight. */
  const attachingRef = useRef<AbortController | null>(null);

  const endLoad = useCallback(() => {
    loadingRef.current = null;
    setPendingBusy(false);
  }, []);
  const endReload = useCallback(() => {
    reloadingRef.current = null;
    setLiveBusy(false);
  }, []);

  const stopReattach = useCallback(() => {
    if (attachingRef.current === null) return;
    attachingRef.current.abort();
    attachingRef.current = null;
    setLiveBusy(false);
  }, []);
  /** End what the live or the detached card was waiting for, since that card goes. */
  const leaveCard = useCallback(() => {
    endReload();
    stopReattach();
  }, [endReload, stopReattach]);

  const putOpening = useCallback((next: Opening | null) => {
    openingRef.current = next;
    setOpening(next !== null);
  }, []);

  const dropPending = useCallback(() => {
    endLoad();
    pendingRef.current?.source.dispose();
    putPending(null);
    setPendingError(null);
  }, [endLoad, putPending]);

  const stop = useCallback(() => {
    if (loadingRef.current !== null) {
      endLoad();
      pendingRef.current?.source.stop?.();
    }
    if (reloadingRef.current !== null) {
      endReload();
      liveRef.current?.source.stop?.();
    }
  }, [endLoad, endReload]);

  const stopOpening = useCallback(() => {
    openingRef.current?.end.abort();
    putOpening(null);
  }, [putOpening]);

  const stopOvertaken = useCallback(() => {
    if (openingRef.current?.wanted() === false) stopOpening();
  }, [stopOpening]);

  const release = useCallback(() => {
    dropPending();
    stopOvertaken();
    leaveCard();
    liveRef.current?.source.dispose();
    putLive(null);
    setLiveError(null);
    putDetached(null);
  }, [dropPending, stopOvertaken, leaveCard, putLive, putDetached]);

  /** Start an engine over a file or URL and read its schema, unless the URL's file is small. */
  const openSource = useCallback(
    async (
      input: File | { url: string },
      name: string,
      ref: SourceRef,
      signal: AbortSignal,
    ): Promise<PendingSource | File> => {
      const source = await engineFor(input);
      signal.addEventListener("abort", () => source.dispose());
      try {
        signal.throwIfAborted();
        const whole = await source.whole?.();
        if (whole) {
          source.dispose();
          return whole;
        }
        const schema = await source.schema();
        const table = schema.tables[0];
        if (!table || table.columns.length < 2) {
          throw new Error(`"${name}" needs at least two columns to be an edge list.`);
        }
        const ends = guessMapping({ ...table, rows: [] });
        return {
          id: ++opened.current,
          name,
          ref,
          source,
          schema,
          selection: {
            table: table.name,
            source: ends.source,
            target: ends.target,
            seeds: [],
            depth: 1,
            direction: "any",
            edgeLimit: WORKING_SET_LIMIT,
          },
        };
      } catch (e) {
        source.dispose();
        throw e;
      }
    },
    [engineFor],
  );

  /**
   * See a file or link in, in place of any other on its way. The card there is
   * stays until there is another to take its place.
   */
  const bring = useCallback(
    async (
      { turn, wanted }: Pick<Opening, "turn" | "wanted">,
      start: (signal: AbortSignal) => Promise<PendingSource | File>,
    ): Promise<Opened> => {
      stopOpening();
      const mine = { turn, wanted, end: new AbortController() };
      const { signal } = mine.end;
      putOpening(mine);
      try {
        const next = await start(signal);
        if (signal.aborted) return null;
        if (!(next instanceof File)) {
          dropPending();
          putPending(next);
        }
        return next;
      } catch (e) {
        if (signal.aborted) return null;
        throw e;
      } finally {
        if (openingRef.current === mine) putOpening(null);
      }
    },
    [dropPending, putOpening, putPending, stopOpening],
  );

  const open = useCallback(
    async (file: File, wanted: () => boolean): Promise<Opened> => {
      const turn = ++turns.current;
      const probe = await probeFile(file);
      if (!probe.overLimit) return file;
      // The file was claimed the moment the probe said it was too large, so
      // failures from here on are this path's own to report. Something asked
      // for while it was being measured may be here, or on its way in.
      const later = openingRef.current !== null && openingRef.current.turn > turn;
      if (!wanted() || later) return null;
      return bring({ turn, wanted }, (signal) =>
        openSource(file, file.name, sourceRefOf(file), signal),
      );
    },
    [bring, openSource],
  );

  const openUrl = useCallback(
    async (url: string, wanted: () => boolean): Promise<Opened> => {
      const reason = checkUrl(url);
      if (reason !== null) throw new Error(reason);
      const plain = plainUrl(url);
      return bring({ turn: ++turns.current, wanted }, (signal) =>
        isWholeUrl(url)
          ? fetchFile(url, signal)
          : openSource(
              { url: new URL(url).toString() },
              plain,
              { kind: "url", url: plain },
              signal,
            ),
      );
    },
    [bring, openSource],
  );

  const setPendingSelection = useCallback(
    (next: EdgeSelection) => {
      const current = pendingRef.current;
      if (current !== null) putPending({ ...current, selection: next });
    },
    [putPending],
  );

  const setLiveSelection = useCallback(
    (next: EdgeSelection) => {
      const current = liveRef.current;
      if (current !== null) putLive({ ...current, selection: next });
    },
    [putLive],
  );

  const load = useCallback(async (): Promise<MaterializeResult | null> => {
    const current = pendingRef.current;
    if (current === null) return null;
    const mine = (loadingRef.current = Symbol());
    setPendingBusy(true);
    setPendingError(null);
    try {
      const result = await current.source.materialize(current.selection);
      // Stopped, cancelled or replaced while materializing.
      if (loadingRef.current !== mine) return null;
      if (result.doc.edges.rows.length === 0) {
        setPendingError("That selection is empty. Try another node, or a greater depth.");
        return null;
      }
      // Promote: the pending engine becomes the live one. Whatever was live
      // belonged to the document this load replaces, and a reopened
      // workspace's detached recipe is likewise superseded.
      leaveCard();
      liveRef.current?.source.dispose();
      putLive({
        id: current.id,
        ref: current.ref,
        source: current.source,
        schema: current.schema,
        selection: current.selection,
      });
      setLiveError(null);
      putDetached(null);
      putPending(null);
      return result;
    } catch (e) {
      if (loadingRef.current !== mine) return null;
      setPendingError(e instanceof Error ? e.message : "The engine could not read that.");
      return null;
    } finally {
      if (loadingRef.current === mine) endLoad();
    }
  }, [endLoad, leaveCard, putLive, putDetached, putPending]);

  const reload = useCallback(
    async (selection: EdgeSelection): Promise<MaterializeResult | null> => {
      const current = liveRef.current;
      if (current === null) return null;
      const mine = (reloadingRef.current = Symbol());
      setLiveBusy(true);
      setLiveError(null);
      try {
        const result = await current.source.materialize(selection);
        if (reloadingRef.current !== mine) return null;
        if (result.doc.edges.rows.length === 0) {
          setLiveError("That selection is empty; the view is unchanged.");
          return null;
        }
        putLive({ ...current, selection });
        return result;
      } catch (e) {
        if (reloadingRef.current !== mine) return null;
        setLiveError(e instanceof Error ? e.message : "The engine could not read that.");
        return null;
      } finally {
        if (reloadingRef.current === mine) endReload();
      }
    },
    [endReload, putLive],
  );

  const restore = useCallback(
    (saved: SavedSource | null) => {
      const current = liveRef.current;
      if (current !== null && saved !== null) {
        if (current.selection !== saved.selection) {
          putLive({ ...current, selection: saved.selection });
        }
        return;
      }
      const held = detachedRef.current;
      if (current === null && held === saved) return;
      // An undo can change the recipe while the engine for it is starting.
      if (saved === null || saved.ref !== held?.ref) leaveCard();
      current?.source.dispose();
      putLive(null);
      putDetached(saved);
      setLiveError(null);
    },
    [leaveCard, putLive, putDetached],
  );

  /** Turn a detached recipe live again around a freshly offered engine. */
  const attach = useCallback(
    async (saved: SavedSource, input: File | { url: string }) => {
      leaveCard();
      const mine = (attachingRef.current = new AbortController());
      const { signal } = mine;
      setLiveBusy(true);
      setLiveError(null);
      try {
        const source = await engineFor(input);
        signal.addEventListener("abort", () => source.dispose());
        try {
          signal.throwIfAborted();
          const schema = await source.schema();
          signal.throwIfAborted();
          const { ref, selection } = detachedRef.current ?? saved;
          putLive({ id: ++opened.current, ref, source, schema, selection });
          putDetached(null);
        } catch (e) {
          source.dispose();
          throw e;
        }
      } catch (e) {
        if (signal.aborted) return;
        setLiveError(e instanceof Error ? e.message : "The engine could not open that.");
      } finally {
        if (attachingRef.current === mine) {
          attachingRef.current = null;
          setLiveBusy(false);
        }
      }
    },
    [engineFor, leaveCard, putLive, putDetached],
  );

  const reattach = useCallback(
    async (offered: File | { url: string }) => {
      const saved = detachedRef.current;
      if (saved === null) return;
      if (!sourceRefMatches(saved.ref, offered)) {
        const expected =
          saved.ref.kind === "file"
            ? `"${saved.ref.name}" (${saved.ref.size} bytes)`
            : saved.ref.url;
        setLiveError(`That is not the saved source. This workspace came out of ${expected}.`);
        return;
      }
      await attach(saved, offered);
    },
    [attach],
  );

  const reattachUrl = useCallback(
    async (url: string) => {
      const reason = checkSourceUrl(url);
      if (reason !== null) {
        setLiveError(reason);
        return;
      }
      await reattach({ url: new URL(url).toString() });
    },
    [reattach],
  );

  return {
    pending,
    opening,
    pendingBusy,
    pendingError,
    live,
    liveBusy,
    liveError,
    detached,
    liveRef,
    open,
    openUrl,
    setPendingSelection,
    setLiveSelection,
    load,
    reload,
    restore,
    reattach,
    reattachUrl,
    stop,
    stopReattach,
    stopOpening,
    stopOvertaken,
    cancel: dropPending,
    release,
  };
}
