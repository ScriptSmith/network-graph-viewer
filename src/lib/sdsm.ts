/**
 * The chance that two nodes of a two-mode graph would share as many
 * counterparts as they do, or more, by luck: the stochastic degree sequence
 * model (Neal, Domagalski and Sagan 2021, Scientific Reports 11, 23929), for
 * which the R package `backbone` is the reference.
 *
 * Its random graphs give every node on either side as many links as it has here,
 * on average. Which links those are is otherwise left to chance: a node and a
 * counterpart are linked with a probability of their own, from the bipartite
 * configuration model, whatever the other pairs do. How many counterparts two
 * nodes share is then a sum of independent yes-or-no draws, one for each
 * counterpart, which has a Poisson binomial distribution. `backbone` takes an
 * approximation of that by default, and this adds it up.
 *
 * Nodes with the same number of links have the same probabilities. So all of it
 * goes by the different numbers there are, which are few.
 */

/** So many nodes that have the same number of links. */
interface DegreeClass {
  degree: number;
  nodes: number;
}

/**
 * The classes that a list of degrees falls into, the largest degree first, and
 * the class each node is in.
 */
function classesOf(degrees: ArrayLike<number>): { classes: DegreeClass[]; of: Int32Array } {
  const nodes = new Map<number, number>();
  for (let i = 0; i < degrees.length; i++) {
    nodes.set(degrees[i], (nodes.get(degrees[i]) ?? 0) + 1);
  }
  const classes = [...nodes]
    .map(([degree, count]) => ({ degree, nodes: count }))
    .sort((a, b) => b.degree - a.degree);
  const index = new Map(classes.map(({ degree }, i) => [degree, i]));
  return { classes, of: Int32Array.from(degrees, (degree) => index.get(degree) as number) };
}

/* ---- The bipartite configuration model ---- */

/** A class with what is still to be explained of its degree. */
interface Side {
  at: number;
  left: number;
  nodes: number;
}

/**
 * Why there are no chances: they are too much to work out, or the solver ended
 * with nodes that don't have their degree on average, and then they are wrong.
 */
export type NoChances = "large" | "unsettled";

/** What may still be spent, in steps of about a nanosecond. */
interface Budget {
  left: number;
}

function spend(budget: Budget, work: number): boolean {
  budget.left -= work;
  return budget.left >= 0;
}

/**
 * The probability of a link between each class of one side and each of the other,
 * as `[row * columns + column]`: x y / (1 + x y), with an x for each row and a y
 * for each column such that every node has its degree on average.
 *
 * Some degrees leave no choice for some links. A node linked to everything there
 * is has a probability of 1 throughout, and no x is large enough for that. So
 * those links are settled first, and what is left falls into parts that have
 * nothing to do with each other.
 */
export function linkChances(
  rows: DegreeClass[],
  columns: DegreeClass[],
  budget: Budget = { left: Infinity },
  steps = MOST_STEPS,
): Float64Array | NoChances {
  const chances = new Float64Array(rows.length * columns.length);
  const sideOf = (classes: DegreeClass[]): Side[] =>
    classes.map(({ degree, nodes }, at) => ({ at, left: degree, nodes }));
  const parts = [{ rows: sideOf(rows), columns: sideOf(columns) }];
  for (const part of parts) {
    const some = ({ left }: Side) => left > 0;
    const top = part.rows.filter(some);
    const across = part.columns.filter(some);
    if (top.length === 0) continue;

    const cut = settledRows(top, across);
    if (cut === null) {
      // The solver goes by the shorter side.
      const turned = top.length > across.length;
      const failed = fit(turned ? across : top, turned ? top : across, budget, steps, (a, b, p) => {
        chances[turned ? b * columns.length + a : a * columns.length + b] = p;
      });
      if (failed !== null) return failed;
      continue;
    }
    // The first rows have every link to the full columns, and the other rows
    // have none to the rest of the columns.
    const first = top.slice(0, cut.rows);
    const full = across.filter(({ left }) => left >= cut.nodes);
    const width = full.reduce((sum, { nodes }) => sum + nodes, 0);
    for (const row of first) {
      for (const column of full) chances[row.at * columns.length + column.at] = 1;
    }
    parts.push(
      {
        rows: first.map((row) => ({ ...row, left: row.left - width })),
        columns: across.filter(({ left }) => left < cut.nodes),
      },
      {
        rows: top.slice(cut.rows),
        columns: full.map((column) => ({ ...column, left: column.left - cut.nodes })),
      },
    );
  }
  return chances;
}

/**
 * The first rows, by class and by node, if they have as many links as so many
 * rows can have given what the columns have (Gale and Ryser). Null when there are
 * none for which that settles anything.
 */
function settledRows(rows: Side[], columns: Side[]): { rows: number; nodes: number } | null {
  let nodes = 0;
  let links = 0;
  for (let at = 0; at < rows.length; at++) {
    nodes += rows[at].nodes;
    links += rows[at].nodes * rows[at].left;
    let most = 0;
    for (const column of columns) most += column.nodes * Math.min(column.left, nodes);
    // All the rows together always have as many, and what that settles is the
    // columns that are linked to every one of them.
    const isAll = at === rows.length - 1 && columns.every(({ left }) => left < nodes);
    if (links === most && !isAll) return { rows: at + 1, nodes };
  }
  return null;
}

/** Most graphs are settled in five or six steps, and nearly nested ones in a dozen. */
const MOST_STEPS = 100;
/** How far off a degree may be, as a share of it. */
const CLOSE = 1e-9;

const largest = (values: Float64Array): number =>
  values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

/**
 * Finds the logarithms of the x and the y, in which the likelihood of the
 * degrees is concave, by Newton's method. A step that would make it less likely
 * is halved until it doesn't. The usual way, correcting x and y in turn, takes
 * thousands of steps where the nodes of one side are nearly nested in each
 * other's links.
 */
function fit(
  rows: Side[],
  columns: Side[],
  budget: Budget,
  steps: number,
  write: (row: number, column: number, chance: number) => void,
): NoChances | null {
  const height = rows.length;
  const width = columns.length;
  const links = rows.reduce((sum, { left, nodes }) => sum + left * nodes, 0);
  const start = ({ left }: Side) => Math.log(left / Math.sqrt(links));
  let x = Float64Array.from(rows, start);
  let y = Float64Array.from(columns, start);
  const chances = new Float64Array(height * width);
  const missing = { rows: new Float64Array(height), columns: new Float64Array(width) };
  // How much a chance changes with x or y, times the nodes of the row, and one
  // column after another.
  const slope = new Float64Array(height * width);
  const slopes = new Float64Array(width);
  const between = new Float64Array(height * height);

  /** Less where the degrees are more likely, but for what they add up to. */
  const unlikely = (atX: Float64Array, atY: Float64Array): number => {
    let sum = 0;
    for (let i = 0; i < height; i++) {
      let row = -rows[i].left * atX[i];
      for (let j = 0; j < width; j++) {
        const z = atX[i] + atY[j];
        row += columns[j].nodes * (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)));
      }
      sum += rows[i].nodes * row;
    }
    for (let j = 0; j < width; j++) sum -= columns[j].nodes * columns[j].left * atY[j];
    return sum;
  };

  /** Fill in the chances, and say by how much of itself a degree is off at most. */
  const measure = (): number => {
    for (let j = 0; j < width; j++) missing.columns[j] = columns[j].left;
    slopes.fill(0);
    let off = 0;
    for (let i = 0; i < height; i++) {
      const { nodes, left } = rows[i];
      let rest = left;
      for (let j = 0; j < width; j++) {
        const odds = Math.exp(x[i] + y[j]);
        const chance = odds === Infinity ? 1 : odds / (1 + odds);
        chances[i * width + j] = chance;
        slope[j * height + i] = (nodes * chance) / (1 + odds);
        slopes[j] += slope[j * height + i];
        rest -= columns[j].nodes * chance;
        missing.columns[j] -= nodes * chance;
      }
      missing.rows[i] = rest;
      off = Math.max(off, Math.abs(rest) / left);
    }
    for (let j = 0; j < width; j++) {
      off = Math.max(off, Math.abs(missing.columns[j]) / columns[j].left);
    }
    return off;
  };

  /**
   * The step for x with that for y taken out. What is left ties the rows to each
   * other like springs, so a row can be let go by tying those that it was tied to.
   * That only ever adds, which keeps all the digits of the weakest ones. The first
   * row stays put, as one x can be chosen freely.
   */
  const step = (): { x: Float64Array; y: Float64Array } => {
    const byX = new Float64Array(height);
    between.fill(0);
    for (let i = 0; i < height; i++) byX[i] = rows[i].nodes * missing.rows[i];
    for (let j = 0; j < width; j++) {
      const share = columns[j].nodes / slopes[j];
      for (let i = 0; i < height; i++) {
        const mine = slope[j * height + i] * share;
        byX[i] -= mine * missing.columns[j];
        for (let k = 0; k < i; k++) between[i * height + k] += mine * slope[j * height + k];
      }
    }
    const ties = new Float64Array(height);
    for (let i = height - 1; i > 0; i--) {
      const own = i * height;
      for (let k = 0; k < i; k++) ties[i] += between[own + k];
      for (let k = 0; k < i; k++) {
        const passed = between[own + k] / ties[i];
        byX[k] += passed * byX[i];
        for (let l = 0; l < k; l++) between[k * height + l] += passed * between[own + l];
      }
    }
    const stepX = new Float64Array(height);
    for (let i = 1; i < height; i++) {
      let sum = byX[i];
      for (let k = 0; k < i; k++) sum += between[i * height + k] * stepX[k];
      stepX[i] = sum / ties[i];
    }
    const stepY = Float64Array.from(missing.columns);
    for (let i = 0; i < height; i++) {
      for (let j = 0; j < width; j++) stepY[j] -= slope[j * height + i] * stepX[i];
    }
    for (let j = 0; j < width; j++) stepY[j] /= slopes[j];
    return { x: stepX, y: stepY };
  };

  const cells = height * width;
  let off = measure();
  let now = unlikely(x, y);
  for (let taken = 0; taken < steps; taken++) {
    if (!spend(budget, 60 * cells + cells * height + height ** 3 / 3)) return "large";
    const full = step();
    const furthest = largest(full.x) + largest(full.y);
    let size = 1;
    for (; ; size /= 2) {
      const nextX = x.map((value, i) => value + size * full.x[i]);
      const nextY = y.map((value, j) => value + size * full.y[j]);
      const next = unlikely(nextX, nextY);
      if (!spend(budget, 30 * cells)) return "large";
      // A step this short is always one the right way, as no curvature changes by
      // more than a factor of e to the power of it. The sum is too coarse to show it.
      if (!(size * furthest > 0.5) || next <= now) {
        x = nextX;
        y = nextY;
        now = next;
        break;
      }
    }
    off = measure();
    // The error after a step goes by the square of the step.
    if (Number.isNaN(off) || (off < CLOSE && furthest < 1e-5)) break;
  }
  if (!(off < CLOSE)) return "unsettled";
  rows.forEach((row, i) =>
    columns.forEach((column, j) => write(row.at, column.at, chances[i * width + j])),
  );
  return null;
}

/* ---- How many are shared ---- */

/** The smallest number with all its digits. No chance here is ever 0. */
const LEAST = 2.2250738585072014e-308;

/** So many draws that each come out yes with the same chance. */
interface Draws {
  draws: number;
  chance: number;
}

/**
 * The chance of at least 0, 1, 2 and so on up to `most` of the draws coming out
 * yes. Everything is added and nothing taken away, so that a very small chance
 * is as exact as a large one.
 */
export function atLeast(groups: Draws[], most: number): Float64Array {
  const exactly = new Float64Array(most + 1);
  exactly[0] = 1;
  let reach = 0;
  let over = 0;
  const one = new Float64Array(most + 1);
  const oneFrom = new Float64Array(most + 2);

  const add = (draws: number, chance: number) => {
    // The same for these draws alone, each number from the one before it.
    const odds = chance / (1 - chance);
    let value = chance === 1 ? 0 : Math.exp(draws * Math.log1p(-chance));
    let more = chance === 1 && draws > most ? 1 : 0;
    one.fill(0);
    if (chance === 1) {
      if (draws <= most) one[draws] = 1;
    } else {
      for (let i = 0; i <= draws; i++) {
        if (i <= most) one[i] = value;
        else more += value;
        value *= ((draws - i) / (i + 1)) * odds;
        if (i > most && i > draws * chance && value < more / 1e17) break;
      }
    }
    oneFrom[most + 1] = more;
    for (let i = most; i >= 0; i--) oneFrom[i] = oneFrom[i + 1] + one[i];

    for (let i = 0; i <= most; i++) over += exactly[i] * oneFrom[most + 1 - i];
    // Numbers too small to have all their digits take many times as long to
    // multiply, and add nothing.
    let furthest = Math.min(most, draws);
    while (furthest > 0 && one[furthest] < LEAST) furthest--;
    const reached = Math.min(most, reach + furthest);
    for (let i = reached; i >= 0; i--) {
      let sum = 0;
      for (let j = Math.max(0, i - reach); j <= i && j <= furthest; j++) {
        sum += exactly[i - j] * one[j];
      }
      exactly[i] = sum;
    }
    reach = reached;
    while (reach > 0 && exactly[reach] < LEAST) exactly[reach--] = 0;
  };

  for (const { draws, chance } of groups) {
    if (chance === 0) continue;
    // The chance that none of them come out yes has to be a number above 0 for
    // the others to follow from it.
    const together = chance === 1 ? draws : Math.max(1, Math.floor(-600 / Math.log1p(-chance)));
    for (let left = draws; left > 0; left -= together) add(Math.min(left, together), chance);
  }

  const from = new Float64Array(most + 1);
  let sum = over;
  for (let i = most; i >= 0; i--) from[i] = sum += exactly[i];
  return from;
}

/**
 * About a second and a half, the solver's part included. The projection is made
 * while the page waits.
 */
const MOST_WORK = 1.5e9;

/** What a chance has to be under or at to be called low. */
export const LOW_CHANCE = 0.05;

export interface SharedCounts {
  /** How many counterparts each node has. */
  degrees: ArrayLike<number>;
  /** How many nodes each counterpart has. */
  counterparts: ArrayLike<number>;
  /** Which counterparts were counted. The chance is of sharing so many of those. */
  counted: (counterpart: number) => boolean;
  /** The pairs, as the nodes at either end and what they share. */
  one: ArrayLike<number>;
  other: ArrayLike<number>;
  shared: ArrayLike<number>;
}

export interface SharingChances {
  /** The chance for each pair. */
  of: Float64Array;
  /**
   * How many of all pairs of nodes get a low chance in the model's own random
   * graphs, on average. Null when that is too much to work out.
   */
  low: number | null;
}

/** What `atLeast` takes. */
function workFor(draws: number[], most: number): number {
  let work = 0;
  let before = 0;
  for (const count of draws) {
    work += 1.5 * Math.min(most, count) * Math.min(most, before) + 12 * most + 300;
    before += count;
  }
  return work;
}

export function sharingChances(
  counts: SharedCounts,
  budget: Budget = { left: MOST_WORK },
): SharingChances | NoChances {
  const { one, other, shared } = counts;
  const { classes: rows, of: rowOf } = classesOf(counts.degrees);
  const { classes: columns, of: columnOf } = classesOf(counts.counterparts);
  const countedOf = new Int32Array(columns.length);
  columnOf.forEach((column, i) => {
    if (counts.counted(i)) countedOf[column]++;
  });
  const used = [...columns.keys()].filter((column) => countedOf[column] > 0);
  const counted = used.map((column) => countedOf[column]);

  // The most that a pair of each two classes shares.
  const most = new Map<number, number>();
  const pairOf = (a: number, b: number): number =>
    a < b ? a * rows.length + b : b * rows.length + a;
  const pairAt = (i: number): number => pairOf(rowOf[one[i]], rowOf[other[i]]);
  for (let i = 0; i < shared.length; i++) {
    const pair = pairAt(i);
    most.set(pair, Math.max(most.get(pair) ?? 0, shared[i]));
  }
  for (const top of most.values()) if (!spend(budget, workFor(counted, top))) return "large";

  const link = linkChances(rows, columns, budget);
  if (typeof link === "string") return link;
  const drawsFor = (a: number, b: number): Draws[] =>
    used.map((column, i) => ({
      draws: counted[i],
      chance: link[a * columns.length + column] * link[b * columns.length + column],
    }));
  const chances = new Map<number, Float64Array>();
  for (const [pair, top] of most) {
    const a = Math.floor(pair / rows.length);
    chances.set(pair, atLeast(drawsFor(a, pair % rows.length), top));
  }

  const all = counted.reduce((sum, count) => sum + count, 0);
  /**
   * So many that the chance of sharing them is low: for most pairs two standard
   * deviations over the mean, and for all of them what Cantelli's inequality says.
   */
  const enoughFor = (a: number, b: number, forAll: boolean): number => {
    let mean = 0;
    let variance = 0;
    for (const { draws, chance } of drawsFor(a, b)) {
      mean += draws * chance;
      variance += draws * chance * (1 - chance);
    }
    const deviations = forAll ? Math.sqrt(1 / LOW_CHANCE - 1) : 2;
    return Math.min(all, Math.ceil(mean + deviations * Math.sqrt(variance)) + 1);
  };
  const isLow = (chance: number): boolean => chance <= LOW_CHANCE;
  const lowOnAverage = (): number | null => {
    const waiting: { a: number; b: number; pairs: number; top: number }[] = [];
    let low = 0;
    for (let a = 0; a < rows.length; a++) {
      for (let b = a; b < rows.length; b++) {
        const pairs =
          a === b ? (rows[a].nodes * (rows[a].nodes - 1)) / 2 : rows[a].nodes * rows[b].nodes;
        const known = chances.get(pairOf(a, b))?.find(isLow);
        if (known !== undefined) low += pairs * known;
        else if (pairs > 0) {
          const top = enoughFor(a, b, false);
          if (!spend(budget, workFor(counted, top))) return null;
          waiting.push({ a, b, pairs, top });
        }
      }
    }
    for (const { a, b, pairs, top } of waiting) {
      const draws = drawsFor(a, b);
      const chance =
        atLeast(draws, top).find(isLow) ?? atLeast(draws, enoughFor(a, b, true)).find(isLow);
      low += pairs * (chance ?? 0);
    }
    return low;
  };

  return {
    of: Float64Array.from({ length: shared.length }, (_, i) => {
      const from = chances.get(pairAt(i)) as Float64Array;
      return Math.min(1, Math.max(LEAST, from[shared[i]]));
    }),
    low: lowOnAverage(),
  };
}
