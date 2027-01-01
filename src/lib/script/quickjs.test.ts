/**
 * The sandbox's promises, as promises rather than as intentions: a deadline a
 * runaway loop cannot outlast, a global scope with nothing in it to reach for,
 * and a clock and a randomness that give the same answer twice. The last one
 * matters because a script's result becomes a column that gets filtered,
 * styled and exported, and a column that changes on every Run is worse than
 * no column at all.
 */
import { expect, test, vi } from "vitest";
import { runScript } from "./quickjs";

test("the clock is pinned, constructor and all", async () => {
  const result = await runScript<Record<string, unknown>>(
    `return {
       now: Date.now(),
       constructed: new Date().getTime(),
       explicit: new Date(2020, 0, 2).getFullYear(),
     };`,
    {},
  );
  expect(result.now).toBe(0);
  // Pinning only Date.now would leave this as a way back to the real clock.
  expect(result.constructed).toBe(0);
  // A date the script asked for by value is still the date it asked for.
  expect(result.explicit).toBe(2020);
});

test("the same script twice gives the same answer", async () => {
  const code = `return { t: new Date().getTime(), r: Math.random(), s: Math.random() };`;
  expect(await runScript(code, {})).toEqual(await runScript(code, {}));
});

test("randomness is still random-looking, just not new each run", async () => {
  const values = await runScript<number[]>(
    `return Array.from({ length: 50 }, () => Math.random());`,
    {},
  );
  expect(values).toHaveLength(50);
  expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  expect(new Set(values).size).toBeGreaterThan(40);
});

test("the graph goes in and the answer comes back", async () => {
  const result = await runScript(`return graph.nodes.map((n) => n.id).sort();`, {
    nodes: [{ id: "b" }, { id: "a" }],
  });
  expect(result).toEqual(["a", "b"]);
});

test("a runaway loop is stopped at the deadline", async () => {
  await expect(runScript(`while (true) {}`, {}, { deadlineMs: 300 })).rejects.toThrow(
    /stopped after 0\.3 seconds/,
  );
});

test("there is nothing in scope to reach the outside with", async () => {
  const missing = await runScript<string[]>(
    `return ["fetch", "XMLHttpRequest", "localStorage", "document", "WebSocket"]
       .filter((name) => typeof globalThis[name] === "undefined");`,
    {},
  );
  expect(missing).toEqual(["fetch", "XMLHttpRequest", "localStorage", "document", "WebSocket"]);
});

test("a script can't make more code out of text", async () => {
  // What it was given would otherwise run, and nobody was shown that.
  const text = "return graph.nodes.length";
  const ways = [
    "eval('1')",
    "(0, eval)('1')",
    "globalThis.eval('1')",
    "Function(graph.text)()",
    "new Function(graph.text)()",
    "(() => 1).constructor(graph.text)()",
    "(class {}).constructor(graph.text)()",
    "Date.constructor(graph.text)()",
    "Math.max.bind(null).constructor(graph.text)()",
    "(async () => 1).constructor(graph.text)()",
    "(function* () {}).constructor(graph.text)()",
    "(async function* () {}).constructor(graph.text)()",
    "Object.getPrototypeOf((function* () {}).constructor)(graph.text)()",
    "Reflect.construct((() => 1).constructor, [graph.text])()",
  ];
  for (const way of ways) {
    await expect(runScript(`return ${way};`, { nodes: [], text }), way).rejects.toThrow(/threw/);
  }
  // Nor by leaving the function that it is the body of, to get in first.
  const early = `return 1; })()); function Object() {} var eval, Function;
JSON.stringify((function (graph) {
  return typeof eval + typeof Function + typeof (() => 1).constructor;`;
  expect(await runScript(early, {})).toBe("undefinedundefinedundefined");
});

test("no way to any of them is left on what a script can reach", async () => {
  const found = await runScript<string[]>(
    `const makers = ["eval", "Function", "AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"];
     const seen = new Set();
     const found = [];
     const look = (value, path) => {
       if ((typeof value !== "object" && typeof value !== "function") || value === null) return;
       if (seen.has(value)) return;
       seen.add(value);
       if (typeof value === "function" && makers.includes(value.name)) found.push(path);
       look(Object.getPrototypeOf(value), path + ".__proto__");
       for (const key of Reflect.ownKeys(value)) {
         const held = Object.getOwnPropertyDescriptor(value, key);
         for (const part of ["value", "get", "set"]) look(held[part], path + "." + String(key));
       }
     };
     look(globalThis, "globalThis");
     look([() => 1, async () => 1, function* () {}, async function* () {}, class {}], "made");
     look([function* () {}(), async function* () {}(), [].values(), new Map().keys()], "going");
     return [...found, seen.size > 300];`,
    {},
  );
  expect(found).toEqual([true]);
});

test("a script that throws says what it threw", async () => {
  await expect(runScript(`throw new Error("nope");`, {})).rejects.toThrow(/threw/);
  const said = (code: string) => runScript(code, {}).catch((e) => [e.message, e.detail]);
  for (const [thrown, detail] of [
    [`new TypeError("nope")`, "TypeError: nope"],
    ["new Error()", "Error"],
    ["{ a: 1 }", `{"a":1}`],
    [`[1, "two"]`, `[1,"two"]`],
    [`{ message: "no", code: 4 }`, "Error: no"],
    ["{ message: { a: 1 }, name: 5 }", `{"message":{"a":1},"name":5}`],
    [`"nope"`, "nope"],
    ["5", "5"],
    ["null", "null"],
    ["undefined", "undefined"],
  ]) {
    expect(await said(`throw ${thrown};`)).toEqual(["The script threw.", detail]);
  }
  // Only the start of something long, whichever way it was thrown.
  for (const long of ["Array(9000).fill(7)", "'x'.repeat(9000)", "Error('x'.repeat(9000))"]) {
    const [, detail] = (await said(`throw ${long};`)) as string[];
    expect(detail).toMatch(/^.{300}…$/);
  }
});

test("a script that calls itself for ever is told so, and the next one runs", async () => {
  const console = vi.spyOn(globalThis.console, "error").mockImplementation(() => {});
  const nested = "let a = [];\nfor (let i = 0; i < 100000; i++) a = [a];\n";
  const endless = [
    "const f = () => f();\nreturn f();",
    "const f = (a) => a.map(() => f(a));\nreturn f([1]);",
    "class A { constructor() { new A(); } }\nreturn new A();",
    // One that would get away with it goes no further either.
    "const f = () => f();\ntry { f(); } catch { return f(); }",
    `${nested}return a;`,
    `${nested}throw a;`,
  ];
  for (const code of endless) {
    await expect(runScript(code, {}), code).rejects.toThrow(/^The script called itself too deeply/);
    expect(await runScript("return graph.n + 1;", { n: 1 })).toBe(2);
  }
  expect(console).not.toHaveBeenCalled();
  console.mockRestore();
  // A long way down is still allowed.
  const down = "const f = (n) => (n === 0 ? 0 : 1 + f(n - 1));\nreturn f(1000);";
  expect(await runScript(down, {})).toBe(1000);
});

test("a script that takes all of its memory is told that, and the next one runs", async () => {
  const greedy = "const a = [];\nfor (;;) a.push(new Array(1000).fill(7));";
  await expect(runScript(greedy, {})).rejects.toMatchObject({ detail: /out of memory/ });
  expect(await runScript("return 2;", {})).toBe(2);
});
