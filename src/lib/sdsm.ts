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
 * The probability of a link between each class of one side and each of the other,
 * as `[row * columns + column]`: x y / (1 + x y), with an x for each row and a y
 * for each column such that every node has its degree on average.
 *
 * Some degrees leave no choice for some links. A node linked to everything there
 * is has a probability of 1 throughout, and no x is large enough for that. So
 * those links are settled first, and what is left falls into parts that have
 * nothing to do with each other.
 */
export function linkChances(rows: DegreeClass[], columns: DegreeClass[]): Float64Array {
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
      fit(top, across, (row, column, chance) => {
        chances[row * columns.length + column] = chance;
      });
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

/** Each step brings the degrees closer, and in a few dozen they are right. */
const MOST_STEPS = 5000;
const CLOSE = 1e-11;

function fit(
  rows: Side[],
  columns: Side[],
  write: (row: number, column: number, chance: number) => void,
): void {
  const links = rows.reduce((sum, { left, nodes }) => sum + left * nodes, 0);
  let x = rows.map(({ left }) => left / Math.sqrt(links));
  let y = columns.map(({ left }) => left / Math.sqrt(links));
  const expected = (value: number, others: Side[], values: number[]): number => {
    let sum = 0;
    for (let i = 0; i < others.length; i++) {
      sum += (others[i].nodes * value * values[i]) / (1 + value * values[i]);
    }
    return sum;
  };
  const adjust = (values: number[], side: Side[], others: Side[], theirs: number[]) =>
    values.map((value, i) => (value * side[i].left) / expected(value, others, theirs));
  for (let step = 0; step < MOST_STEPS; step++) {
    x = adjust(x, rows, columns, y);
    y = adjust(y, columns, rows, x);
    if (rows.every((r, i) => Math.abs(expected(x[i], columns, y) / r.left - 1) < CLOSE)) break;
  }
  rows.forEach((row, i) =>
    columns.forEach((column, j) => write(row.at, column.at, (x[i] * y[j]) / (1 + x[i] * y[j]))),
  );
}

/* ---- How many are shared ---- */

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
    for (let i = most; i >= 0; i--) {
      let sum = 0;
      for (let j = Math.min(i, draws); j >= 0; j--) sum += exactly[i - j] * one[j];
      exactly[i] = sum;
    }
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
 * About a second's work. The projection is made while the page waits.
 */
const MOST_WORK = 1e9;

/** The smallest number with all its digits, since no chance here is ever 0. */
const LEAST = 2.2250738585072014e-308;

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

/** The chance for each pair, or null when that is too much to work out. */
export function sharingChances(counts: SharedCounts): Float64Array | null {
  const { one, other, shared } = counts;
  const { classes: rows, of: rowOf } = classesOf(counts.degrees);
  const { classes: columns, of: columnOf } = classesOf(counts.counterparts);
  const counted = new Int32Array(columns.length);
  columnOf.forEach((column, i) => {
    if (counts.counted(i)) counted[column]++;
  });

  // The most that a pair of each two classes shares.
  const most = new Map<number, number>();
  const pairOf = (i: number): number => {
    const a = rowOf[one[i]];
    const b = rowOf[other[i]];
    return a < b ? a * rows.length + b : b * rows.length + a;
  };
  for (let i = 0; i < shared.length; i++) {
    const pair = pairOf(i);
    most.set(pair, Math.max(most.get(pair) ?? 0, shared[i]));
  }
  let work = 0;
  for (const top of most.values()) {
    for (const draws of counted) work += top * Math.min(top, draws) + 20;
  }
  if (work > MOST_WORK) return null;

  const link = linkChances(rows, columns);
  const chances = new Map<number, Float64Array>();
  for (const [pair, top] of most) {
    const a = Math.floor(pair / rows.length) * columns.length;
    const b = (pair % rows.length) * columns.length;
    const groups = Array.from(counted, (draws, c) => ({
      draws,
      chance: link[a + c] * link[b + c],
    }));
    chances.set(pair, atLeast(groups, top));
  }
  return Float64Array.from({ length: shared.length }, (_, i) => {
    const from = chances.get(pairOf(i)) as Float64Array;
    return Math.min(1, Math.max(LEAST, from[shared[i]]));
  });
}
