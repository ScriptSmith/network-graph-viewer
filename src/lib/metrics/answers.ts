import type { BaseGraph } from "../../types";
import { sameStructure } from "../graphIndex";
import type { Centrality, CentralityKind, NetworkMetrics } from "./index";
import { toMetricGraph } from "./model";
import { computeCentrality, computeFigures } from "./runner";

/**
 * What the rankings and the network figures came to, kept with the graph they
 * came from.
 *
 * They take seconds on a large graph, so they are worked out in the worker,
 * once, and whoever draws or lists them waits. One is worked out at a time and
 * the rest queue here rather than in the worker, because a graph can change
 * several times in the time one takes: a question that nobody is waiting on any
 * more is dropped instead of being answered.
 */

export type Question = CentralityKind | "figures";
export type Answer<Q extends Question> = Q extends "figures" ? NetworkMetrics : Centrality;

interface Task {
  base: BaseGraph;
  question: Question;
  waiting: Set<() => void>;
}

interface Kept {
  answers: Map<Question, Answer<Question> | "failed">;
  tasks: Map<Question, Task>;
}

const kept = new WeakMap<BaseGraph, Kept>();
const queue: Task[] = [];
let running = false;

function keptFor(base: BaseGraph): Kept {
  let entry = kept.get(base);
  if (entry === undefined) {
    entry = { answers: new Map(), tasks: new Map() };
    kept.set(base, entry);
  }
  return entry;
}

/**
 * Hand a graph everything known, or being worked out, about the one it
 * replaces. All of it comes from the nodes and links alone, so it holds when
 * those are the same and only cells were edited.
 */
export function carryAnswers(from: BaseGraph, to: BaseGraph): void {
  if (from !== to && sameStructure(from, to)) kept.set(to, keptFor(from));
}

/** The answer if there is one yet, or the word that there will not be. */
export function answerTo<Q extends Question>(
  base: BaseGraph,
  question: Q,
): Answer<Q> | "failed" | undefined {
  return kept.get(base)?.answers.get(question) as Answer<Q> | "failed" | undefined;
}

/** Ask, and hear once when it is answered. Returns the way to stop waiting. */
export function ask(base: BaseGraph, question: Question, done: () => void): () => void {
  const { tasks } = keptFor(base);
  let task = tasks.get(question);
  if (task === undefined) {
    task = { base, question, waiting: new Set() };
    tasks.set(question, task);
    queue.push(task);
  }
  const asked = task;
  asked.waiting.add(done);
  next();
  return () => {
    asked.waiting.delete(done);
    const at = asked.waiting.size === 0 ? queue.indexOf(asked) : -1;
    if (at === -1) return;
    queue.splice(at, 1);
    tasks.delete(question);
  };
}

function next(): void {
  if (running) return;
  const task = queue.shift();
  if (task === undefined) return;
  running = true;
  const { answers, tasks } = keptFor(task.base);
  const graph = toMetricGraph(task.base);
  const work: Promise<Answer<Question>> =
    task.question === "figures" ? computeFigures(graph) : computeCentrality(graph, task.question);
  void work
    .then(
      (answer) => answers.set(task.question, answer),
      () => answers.set(task.question, "failed"),
    )
    .then(() => {
      tasks.delete(task.question);
      running = false;
      for (const done of task.waiting) done();
      next();
    });
}
