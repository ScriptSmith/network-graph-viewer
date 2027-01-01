/**
 * @vitest-environment jsdom
 *
 * The source lifecycle protocol, against a fake engine: every document
 * arrival releases, cancel mid-start disposes on arrival, load promotes
 * exactly one engine, and a detached recipe reattaches only to its own file.
 */
import { expect, onTestFinished, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildDoc } from "./lib/doc";
import type { DataSource, MaterializeResult, SourceSchema } from "./lib/source";
import {
  useSource,
  checkSourceUrl,
  isWholeUrl,
  type EngineFactory,
  type SourceApi,
} from "./useSource";

const SCHEMA: SourceSchema = {
  tables: [
    {
      name: "Edges",
      columns: [
        { name: "src", type: "text" },
        { name: "dst", type: "text" },
      ],
      rowCount: 3,
    },
  ],
};

interface Fake {
  source: DataSource;
  disposed: () => boolean;
}

function fakeSource(options: { rows?: Record<string, string>[] } = {}): Fake {
  let disposed = false;
  const rows = options.rows ?? [{ src: "a", dst: "b" }];
  const source: DataSource = {
    async schema() {
      return SCHEMA;
    },
    async distinct() {
      return [];
    },
    async nodeCount() {
      return { value: 2, approximate: false };
    },
    async searchNodes() {
      return [];
    },
    async lookupIds() {
      return [];
    },
    async neighborhood() {
      return { hops: [], nodes: 0, edges: 0, truncated: false };
    },
    async materialize(selection): Promise<MaterializeResult> {
      const doc = buildDoc(
        "fake",
        { name: "Edges", columns: SCHEMA.tables[0].columns, rows: [...rows] },
        { mapping: { source: selection.source, target: selection.target, attrs: [] } },
      );
      return { doc };
    },
    dispose() {
      disposed = true;
    },
  };
  return { source, disposed: () => disposed };
}

/** For an opening that nothing asked for later has overtaken. */
const wanted = () => true;

/** Rows enough to blow the working-set limit when extrapolated. */
function hugeCsv(name = "big.csv"): File {
  return new File(["a,b\n".repeat(250_000)], name);
}

function mount(engineFor: EngineFactory): { api: () => SourceApi; root: Root } {
  const holder: { current: SourceApi | null } = { current: null };
  function Probe() {
    holder.current = useSource({ engineFor });
    return null;
  }
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(<Probe />);
  });
  return { api: () => holder.current!, root };
}

test("a file under the limit is declined without starting an engine", async () => {
  let asked = 0;
  const { api, root } = mount(async () => {
    asked++;
    return fakeSource().source;
  });
  const small = new File(["a,b\n".repeat(10)], "small.csv");
  await act(async () => {
    expect(await api().open(small, wanted)).toBe(small);
  });
  expect(asked).toBe(0);
  expect(api().pending).toBeNull();
  act(() => root.unmount());
});

test("an over-limit file opens pending, endpoints defaulted off the schema", async () => {
  const fake = fakeSource();
  const { api, root } = mount(async () => fake.source);
  let opened: unknown;
  await act(async () => {
    opened = await api().open(hugeCsv(), wanted);
  });
  expect(opened).toBe(api().pending);
  expect(api().opening).toBe(false);
  expect(api().pending?.name).toBe("big.csv");
  expect(api().pending?.selection.source).toBe("src");
  expect(api().pending?.selection.target).toBe("dst");
  expect(api().pending?.selection.depth).toBe(1);

  // Cancel backs out and lets the engine go.
  act(() => api().cancel());
  expect(api().pending).toBeNull();
  expect(fake.disposed()).toBe(true);
  act(() => root.unmount());
});

test("load promotes the pending engine to live and hands back the working set", async () => {
  const fake = fakeSource();
  const { api, root } = mount(async () => fake.source);
  await act(async () => {
    await api().open(hugeCsv(), wanted);
  });
  const out: { result: MaterializeResult | null } = { result: null };
  await act(async () => {
    out.result = await api().load();
  });
  expect(out.result?.doc.edges.rows).toHaveLength(1);
  expect(api().pending).toBeNull();
  expect(api().live?.source).toBe(fake.source);
  expect(api().liveRef.current?.source).toBe(fake.source);
  expect(fake.disposed()).toBe(false);

  // Release is what every later arrival calls; the engine goes with it.
  act(() => api().release());
  expect(api().live).toBeNull();
  expect(api().liveRef.current).toBeNull();
  expect(fake.disposed()).toBe(true);
  act(() => root.unmount());
});

test("an empty selection reports instead of promoting", async () => {
  const fake = fakeSource({ rows: [] });
  const { api, root } = mount(async () => fake.source);
  await act(async () => {
    await api().open(hugeCsv(), wanted);
  });
  let result: MaterializeResult | null = null;
  await act(async () => {
    result = await api().load();
  });
  expect(result).toBeNull();
  expect(api().pendingError).toContain("empty");
  // The pending source survives so the reader can widen and try again.
  expect(api().pending).not.toBeNull();
  expect(api().live).toBeNull();
  expect(fake.disposed()).toBe(false);
  act(() => root.unmount());
});

test("an opening given up while its engine starts disposes the engine when it arrives", async () => {
  const fake = fakeSource();
  let releaseEngine: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    releaseEngine = resolve;
  });
  const { api, root } = mount(async () => {
    await gate;
    return fake.source;
  });

  let opened: Promise<unknown> | null = null;
  await act(async () => {
    opened = api().open(hugeCsv(), wanted);
    // The probe resolves before the engine; give it a beat, then give up
    // while the start is still in flight.
    await Promise.resolve();
  });
  await beat();
  act(() => api().stopOpening());
  expect(api().opening).toBe(false);
  await act(async () => {
    releaseEngine?.();
    expect(await opened).toBeNull();
  });
  expect(api().pending).toBeNull();
  expect(fake.disposed()).toBe(true);
  act(() => root.unmount());
});

/** Whose question about its file is only answered with an error, once it is let go. */
function silentSource(): Fake {
  const fake = fakeSource();
  let close = (_: Error) => {};
  const closed = new Promise<never>((_, reject) => (close = reject));
  closed.catch(() => {});
  const dispose = () => {
    fake.source.dispose();
    close(new Error("This source was closed."));
  };
  const source = { ...fake.source, whole: () => closed, schema: () => closed, dispose };
  return { ...fake, source };
}

test("an opening given up ends its engine, and leaves what was there before it", async () => {
  const first = fakeSource();
  const second = fakeSource();
  const silent = [silentSource(), silentSource(), silentSource()];
  const engines = [first, silent[0], second, silent[1], silent[2]];
  const { api, root } = mount(async () => engines.shift()!.source);
  const link = "https://example.com/far.csv";
  /** Open a link, and give it up while nothing comes. */
  const giveUp = async ({ disposed }: Fake) => {
    const opened = api().openUrl(link, wanted);
    await beat();
    expect(api().opening).toBe(true);
    act(() => api().stopOpening());
    expect(api().opening).toBe(false);
    expect(disposed()).toBe(true);
    await act(async () => expect(await opened).toBeNull());
  };

  await act(async () => void (await api().open(hugeCsv("one.csv"), wanted)));
  const card = api().pending;
  await giveUp(silent[0]);
  expect(api().pending).toBe(card);
  await act(async () => void (await api().load()));

  await act(async () => void (await api().open(hugeCsv("two.csv"), wanted)));
  await giveUp(silent[1]);
  expect(api().live?.source).toBe(first.source);
  expect(api().pending?.name).toBe("two.csv");
  // Nor does backing out of the card end what is on its way.
  const opened = api().openUrl(link, wanted);
  await beat();
  act(() => api().cancel());
  expect(api()).toMatchObject({ pending: null, opening: true });
  expect([second.disposed(), silent[2].disposed()]).toEqual([true, false]);
  act(() => api().stopOpening());
  await act(async () => expect(await opened).toBeNull());
  expect(first.disposed()).toBe(false);
  act(() => root.unmount());
});

test("a file that is read whole has its download ended as well", async () => {
  const { api, root } = mount(async () => {
    throw new Error("There is no need of an engine.");
  });
  const answers = [Response.json([{ a: 1, b: 2 }])];
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    const answer = answers.shift();
    if (answer) return Promise.resolve(answer);
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  const link = "https://example.com/far.json?sig=s3cret";
  await act(async () => {
    const file = await api().openUrl(link, wanted);
    expect(file).toMatchObject({ name: "far.json" });
  });
  const opened = api().openUrl(link, wanted);
  await beat();
  expect(api().opening).toBe(true);
  act(() => api().stopOpening());
  expect(api().opening).toBe(false);
  expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
  await act(async () => expect(await opened).toBeNull());
  act(() => root.unmount());
});

/** Engines that start only when told to, by the name of the file they are for. */
function startedByHand() {
  const starts = new Map<string, () => void>();
  const engines = new Map<string, Fake>();
  const engineFor: EngineFactory = async (input) => {
    const name = input instanceof File ? input.name : input.url;
    await new Promise<void>((done) => starts.set(name, done));
    const engine = fakeSource();
    engines.set(name, engine);
    return engine.source;
  };
  return { engineFor, starts, engines };
}

/** A file whose size can be told only once it is said to. */
function slowToMeasure(name: string) {
  const file = hugeCsv(name);
  const slice = file.slice.bind(file);
  let measure = () => {};
  const gate = new Promise<void>((done) => (measure = done));
  file.slice = (...range) => {
    const part = slice(...range);
    const read = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => {
      await gate;
      return read();
    };
    return part;
  };
  return { file, measure: () => measure() };
}

const beat = () => act(async () => new Promise((done) => setTimeout(done, 10)));

test("a large file overtaken while it was being measured starts no engine", async () => {
  const { engineFor, starts } = startedByHand();
  const { api, root } = mount(engineFor);
  const { file, measure } = slowToMeasure("one.csv");
  let late = false;
  void api().open(file, () => !late);
  await beat();
  late = true;
  act(() => api().release());
  measure();
  await beat();
  expect(starts.size).toBe(0);
  expect(api().opening).toBe(false);
  expect(api().pending).toBeNull();
  act(() => root.unmount());
});

test("of two large files the one asked for last keeps the card, however long the first takes to measure", async () => {
  const { engineFor, starts, engines } = startedByHand();
  const { api, root } = mount(engineFor);
  const { file, measure } = slowToMeasure("one.csv");
  void api().open(file, wanted);
  void api().open(hugeCsv("two.csv"), wanted);
  await beat();
  measure();
  await beat();
  expect([...starts.keys()]).toEqual(["two.csv"]);
  starts.get("two.csv")!();
  await beat();
  expect(api().pending?.name).toBe("two.csv");
  expect(engines.get("two.csv")!.disposed()).toBe(false);
  act(() => root.unmount());
});

test("an engine is let go for what was asked for after it, and not for what was asked for before", async () => {
  const { engineFor, starts, engines } = startedByHand();
  const { api, root } = mount(engineFor);
  const link = "https://example.com/three.csv";
  const openings = [
    ["one.csv", (w: () => boolean) => api().open(hugeCsv("one.csv"), w)],
    [link, (w: () => boolean) => api().openUrl(link, w)],
  ] as const;
  for (const [name, open] of openings) {
    for (const overtaken of [false, true]) {
      let late = false;
      void open(() => !late);
      await beat();
      expect(api().opening).toBe(true);
      late = overtaken;
      act(() => api().release());
      expect(api().opening).toBe(!overtaken);
      starts.get(name)!();
      await beat();
      expect(api().pending?.name ?? null).toBe(overtaken ? null : name);
      expect(engines.get(name)!.disposed()).toBe(overtaken);
      expect(api().opening).toBe(false);
      act(() => api().cancel());
    }
  }
  act(() => root.unmount());
});

test("loading a second source disposes the live engine it replaces", async () => {
  const first = fakeSource();
  const second = fakeSource();
  const engines = [first, second];
  const { api, root } = mount(async () => engines.shift()!.source);

  await act(async () => {
    await api().open(hugeCsv("one.csv"), wanted);
    await api().load();
  });
  expect(api().live?.source).toBe(first.source);

  await act(async () => {
    await api().open(hugeCsv("two.csv"), wanted);
  });
  // Opening alone must not touch the live engine; the reader may cancel.
  expect(first.disposed()).toBe(false);
  await act(async () => {
    await api().load();
  });
  expect(api().live?.source).toBe(second.source);
  expect(first.disposed()).toBe(true);
  expect(second.disposed()).toBe(false);
  act(() => root.unmount());
});

test("the ends are guessed from the column names, as they are for a small file", async () => {
  const ends = async (...names: string[]) => {
    const fake = fakeSource();
    const columns = names.map((name) => ({ name, type: "text" as const }));
    fake.source.schema = async () => ({ tables: [{ name: "Edges", columns, rowCount: 3 }] });
    const { api, root } = mount(async () => fake.source);
    await act(async () => {
      await api().open(hugeCsv(), wanted);
    });
    const { source, target } = api().pending!.selection;
    act(() => root.unmount());
    return [source, target];
  };
  expect(await ends("date", "src", "dst")).toEqual(["src", "dst"]);
  expect(await ends("Column A", "person", "friend")).toEqual(["person", "friend"]);
  expect(await ends("a", "b", "c")).toEqual(["a", "b"]);
});

test("reload updates the live selection and keeps the engine on failure", async () => {
  const fake = fakeSource();
  fake.source.materialize = async (selection) => {
    if (selection.seeds.includes("missing")) throw new Error("no such node");
    const doc = buildDoc(
      "fake",
      {
        name: "Edges",
        columns: SCHEMA.tables[0].columns,
        rows: [{ src: "a", dst: "b" }],
      },
      { mapping: { source: selection.source, target: selection.target, attrs: [] } },
    );
    return { doc };
  };
  const { api, root } = mount(async () => fake.source);
  await act(async () => {
    await api().open(hugeCsv(), wanted);
    await api().load();
  });

  const wider = { ...api().live!.selection, seeds: ["a"] };
  await act(async () => {
    await api().reload(wider);
  });
  expect(api().live?.selection.seeds).toEqual(["a"]);

  const broken = { ...api().live!.selection, seeds: ["missing"] };
  await act(async () => {
    await api().reload(broken);
  });
  expect(api().liveError).toContain("no such node");
  expect(api().live?.selection.seeds).toEqual(["a"]);
  expect(fake.disposed()).toBe(false);
  act(() => root.unmount());
});

test("a detached recipe reattaches only to its own file", async () => {
  const fake = fakeSource();
  const { api, root } = mount(async () => fake.source);
  const file = new File(["x"], "saved.csv");
  const saved = {
    ref: { kind: "file" as const, name: "saved.csv", size: file.size },
    selection: {
      table: "Edges",
      source: "src",
      target: "dst",
      seeds: ["a"],
      depth: 2,
      direction: "any" as const,
      edgeLimit: 1000,
    },
  };
  act(() => api().restore(saved));
  expect(api().detached).toEqual(saved);
  expect(api().liveRef.current).toBeNull();

  await act(async () => {
    await api().reattach(new File(["yy"], "other.csv"));
  });
  expect(api().live).toBeNull();
  expect(api().liveError).toContain("saved.csv");

  await act(async () => {
    await api().reattach(file);
  });
  expect(api().live?.selection).toEqual(saved.selection);
  expect(api().detached).toBeNull();

  // Release clears a detached recipe too: it described the old document.
  act(() => api().restore(saved));
  act(() => api().release());
  expect(api().detached).toBeNull();
  act(() => root.unmount());
});

test("a reconnect that was overtaken or given up ends its engine, and says nothing elsewhere", async () => {
  const link = "https://example.com/far.csv";
  const saved = {
    ref: { kind: "url" as const, url: link },
    selection: {
      table: "Edges",
      source: "src",
      target: "dst",
      seeds: ["a"],
      depth: 2,
      direction: "any" as const,
      edgeLimit: 1000,
    },
  };
  const engines: Fake[] = [];
  const { api, root } = mount(async () => engines.at(-1)!.source);
  /** Take this workspace's source up again, from a server that doesn't answer. */
  const reconnect = async () => {
    const engine = silentSource();
    engines.push(engine);
    act(() => api().restore(saved));
    await act(async () => void api().reattachUrl(link));
    expect(api()).toMatchObject({ liveBusy: true, detached: saved });
    return engine;
  };
  /** The engine has gone, and nobody hears of it. */
  const isOver = async ({ disposed }: Fake) => {
    expect(disposed()).toBe(true);
    await beat();
    expect(api()).toMatchObject({ liveBusy: false, liveError: null });
  };

  const given = await reconnect();
  act(() => api().stopReattach());
  await isOver(given);
  expect(api().detached).toBe(saved);

  const released = await reconnect();
  act(() => api().release());
  await isOver(released);

  const updated = await reconnect();
  act(() => api().restore(null));
  await isOver(updated);

  const changed = await reconnect();
  const other = { ...saved, ref: { kind: "url" as const, url: "https://example.com/b.csv" } };
  act(() => api().restore(other));
  await isOver(changed);
  expect(api().detached).toBe(other);
  act(() => api().release());

  // Another card's own rows are still coming when the engine is let go.
  const replaced = await reconnect();
  const second = fakeSource();
  engines.push(second);
  await act(async () => void (await api().open(hugeCsv("second.csv"), wanted)));
  expect(replaced.disposed()).toBe(false);
  await act(async () => void (await api().load()));
  expect(replaced.disposed()).toBe(true);
  second.source.materialize = () => new Promise(() => {});
  await act(async () => void api().reload(api().live!.selection));
  await beat();
  expect(api()).toMatchObject({ liveBusy: true, liveError: null });
  expect(api().live?.source).toBe(second.source);
  act(() => root.unmount());
});

test("a reconnect goes on under a card that is backed out of, and takes the recipe of an undo", async () => {
  const link = "https://example.com/far.csv";
  const [far, card] = [fakeSource(), fakeSource()];
  const engines = [far.source, card.source];
  let answer = () => {};
  const answered = new Promise<void>((done) => (answer = done));
  far.source.schema = async () => {
    await answered;
    return SCHEMA;
  };
  const { api, root } = mount(async () => engines.shift()!);
  const ref = { kind: "url" as const, url: link };
  const selection = {
    table: "Edges",
    source: "src",
    target: "dst",
    seeds: ["a"],
    depth: 2,
    direction: "any" as const,
    edgeLimit: 1000,
  };
  act(() => api().restore({ ref, selection }));
  await act(async () => void api().reattachUrl(link));
  await act(async () => void (await api().open(hugeCsv(), wanted)));
  act(() => api().cancel());
  expect(api()).toMatchObject({ pending: null, liveBusy: true });

  const before = { ...selection, depth: 1 };
  act(() => api().restore({ ref, selection: before }));
  expect(api().liveBusy).toBe(true);
  await act(async () => answer());
  expect(api().live).toMatchObject({ source: far.source, selection: before });
  expect(api()).toMatchObject({ liveBusy: false, liveError: null, detached: null });
  expect([far.disposed(), card.disposed()]).toEqual([false, true]);
  act(() => root.unmount());
});

test("a link to a small file gives the file back, and leaves no engine behind", async () => {
  const fake = fakeSource();
  const small = new File(["a,b"], "small.csv");
  let arrive = () => {};
  const arrived = new Promise<void>((done) => (arrive = done));
  const whole = async () => {
    await arrived;
    return small;
  };
  const { api, root } = mount(async () => ({ ...fake.source, whole }));
  const opened = api().openUrl("https://example.com/small.csv", wanted);
  await act(async () => {});
  expect(api().opening).toBe(true);
  await act(async () => {
    arrive();
    expect(await opened).toBe(small);
  });
  expect(fake.disposed()).toBe(true);
  expect(api()).toMatchObject({ opening: false, pending: null, live: null });
  act(() => root.unmount());
});

test("a signed link reaches the engine and nothing else", async () => {
  const signed = "https://example.com/data/edges.parquet?sig=s3cret#s3cret";
  const plain = "https://example.com/data/edges.parquet";
  const asked: unknown[] = [];
  const { api, root } = mount(async (input) => {
    asked.push(input);
    return fakeSource().source;
  });
  await act(async () => {
    await api().openUrl(signed, wanted);
  });
  expect(asked).toEqual([{ url: signed }]);
  expect(JSON.stringify([api().pending!.name, api().pending!.ref])).not.toContain("s3cret");
  await act(async () => {
    await api().load();
  });
  expect(api().live?.ref).toEqual({ kind: "url", url: plain });

  // Reopened, the recipe has only the plain address, so the link is asked for.
  const saved = { ref: api().live!.ref, selection: api().live!.selection };
  act(() => {
    api().release();
    api().restore(saved);
  });
  await act(async () => {
    await api().reattachUrl("https://example.com/data/other.parquet?sig=s3cret");
  });
  expect(api().live).toBeNull();
  expect(api().liveError).toContain(plain);
  expect(api().liveError).not.toContain("s3cret");
  await act(async () => {
    await api().reattachUrl("https://user:pw@example.com/data/edges.parquet");
  });
  expect(api().liveError).toMatch(/user name or password/);

  await act(async () => {
    await api().reattachUrl("https://example.com/data/edges.parquet?sig=another");
  });
  expect(asked.at(-1)).toEqual({ url: "https://example.com/data/edges.parquet?sig=another" });
  expect(api().live?.ref).toEqual({ kind: "url", url: plain });
  expect(api().detached).toBeNull();
  act(() => root.unmount());
});

test("openUrl refuses credentials and bad schemes, and passes on what the engine says", async () => {
  const { api, root } = mount(async () => {
    throw new Error("There is no file at that link");
  });
  await expect(api().openUrl("ftp://example.com/x.csv", wanted)).rejects.toThrow(/http/);
  await expect(api().openUrl("https://user:pw@example.com/x.csv", wanted)).rejects.toThrow(
    /user name or password/,
  );
  await act(async () => {
    await expect(api().openUrl("https://example.com/edges.parquet", wanted)).rejects.toThrow(
      "There is no file at that link",
    );
  });
  expect(api().pending).toBeNull();
  act(() => root.unmount());
});

test("checkSourceUrl mirrors the workspace validator's rules", () => {
  expect(checkSourceUrl("https://example.com/a.parquet")).toBeNull();
  expect(checkSourceUrl("http://example.com/a.csv")).toBeNull();
  expect(checkSourceUrl("not a url")).not.toBeNull();
  expect(checkSourceUrl("file:///etc/passwd")).not.toBeNull();
  expect(checkSourceUrl("https://a:b@example.com/x")).not.toBeNull();
  // The app opens these itself, and whole.
  expect(checkSourceUrl("https://example.com/graph.json?v=2")).toMatch(/opened whole/);
  expect(checkSourceUrl("https://example.com/graph.gexf")).toMatch(/opened whole/);
});

test("a file the app reads whole is told by the path of its link alone", () => {
  for (const name of ["a.json?format=csv", "a.NDJSON", "a.gexf", "a.dot", "a.net", "a.xlsx"]) {
    expect([name, isWholeUrl(`https://example.com/${name}`)]).toEqual([name, true]);
  }
  for (const name of ["a.csv?from=b.json#c.json", "a.parquet", "a.txt", "a.csv.gz", "export", ""]) {
    expect([name, isWholeUrl(`https://example.com/${name}`)]).toEqual([name, false]);
  }
  expect(isWholeUrl("not a link.json")).toBe(false);
});

/** A source whose rows never come, until it is stopped or let go of. */
function stalledSource() {
  const fake = fakeSource();
  let stalls = true;
  let fail = () => {};
  const giveUp = () => {
    stalls = false;
    fail();
  };
  const source: DataSource = {
    ...fake.source,
    materialize: (selection) =>
      stalls
        ? new Promise((_, reject) => (fail = () => reject(new Error("This source was closed."))))
        : fake.source.materialize(selection),
    stop: giveUp,
    dispose: () => {
      giveUp();
      fake.source.dispose();
    },
  };
  return { source, stall: () => (stalls = true), disposed: fake.disposed };
}

test("a load can be stopped, which leaves the card as it was", async () => {
  const fake = stalledSource();
  const { api, root } = mount(async () => fake.source);
  await act(async () => void (await api().open(hugeCsv(), wanted)));
  const chosen = { ...api().pending!.selection, seeds: ["a"], depth: 2 };
  act(() => api().setPendingSelection(chosen));

  let loaded: Promise<MaterializeResult | null> = Promise.resolve(null);
  await act(async () => void (loaded = api().load()));
  expect(api().pendingBusy).toBe(true);
  await act(async () => api().stop());
  expect(await loaded).toBeNull();
  expect(api()).toMatchObject({ pendingBusy: false, pendingError: null, live: null });
  expect(api().pending?.selection).toBe(chosen);
  expect(fake.disposed()).toBe(false);

  // It loads when it is asked again, and going back for more can be stopped too.
  await act(async () => void (loaded = api().load()));
  expect(await loaded).not.toBeNull();
  fake.stall();
  await act(async () => void (loaded = api().reload({ ...chosen, depth: 3 })));
  expect(api().liveBusy).toBe(true);
  await act(async () => api().stop());
  expect(await loaded).toBeNull();
  expect(api()).toMatchObject({ liveBusy: false, liveError: null });
  expect(api().live?.selection).toBe(chosen);
  act(() => root.unmount());
});

test("a load that another file has replaced says nothing on the new card", async () => {
  const [first, second] = [stalledSource(), fakeSource()];
  const engines = [first.source, second.source];
  const { api, root } = mount(async () => engines.shift()!);
  await act(async () => void (await api().open(hugeCsv("first.csv"), wanted)));
  await act(async () => void api().load());
  await act(async () => void (await api().open(hugeCsv("second.csv"), wanted)));
  expect(first.disposed()).toBe(true);
  expect(api().pending?.name).toBe("second.csv");
  expect(api()).toMatchObject({ pendingBusy: false, pendingError: null });

  // Nor does one that was going back for more when a document took its place, or
  // an undo went back to rows of no source.
  await act(async () => void (await api().load()));
  act(() => api().release());
  expect(api()).toMatchObject({ live: null, liveBusy: false, liveError: null });
  const third = stalledSource();
  engines.push(third.source);
  await act(async () => void (await api().open(hugeCsv("third.csv"), wanted)));
  await act(async () => third.source.stop?.());
  await act(async () => void (await api().load()));
  third.stall();
  await act(async () => void api().reload(api().live!.selection));
  expect(api().liveBusy).toBe(true);
  await act(async () => api().restore(null));
  expect(third.disposed()).toBe(true);
  expect(api()).toMatchObject({ live: null, liveBusy: false, liveError: null });
  act(() => root.unmount());
});
