import type { Undirected } from "./model";

/**
 * Burt's structural holes: how far a node's contacts are tied to each other
 * already, which is what leaves it nothing to broker between them.
 *
 * Both measures go by how a node divides itself among its contacts. The share
 * that i gives to j is what flows between the two, both directions added, as a
 * part of all that flows between i and anyone. That is Burt's own definition,
 * and networkx's, so an unweighted pair joined both ways counts twice as much
 * as one joined one way.
 *
 * A tie of weight 0 is no contact. networkx agrees when asked about a whole
 * graph and not when asked about some of its nodes. A node that others only
 * point at has contacts like any other. networkx 3.7 says so too of a whole
 * graph, and gives no answer when asked about that node.
 */
export interface StructuralHoles {
  /**
   * For each contact, the share given to it directly and by way of the other
   * contacts, squared, and those added up. 1 for a node with one contact, and
   * lower the more it has that don't know each other. It can pass 1 in a small
   * tight group.
   */
  constraint: Float64Array;
  /** How many contacts there are, less how far each is tied to the others. */
  effectiveSize: Float64Array;
}

/**
 * NaN for a node with no contacts. Both add up over the triangles that a node
 * is in, and those are found from their least connected corner, so that the
 * cost doesn't grow with the square of a hub's contacts.
 */
export function structuralHoles({ n, neighbors, weights }: Undirected): StructuralHoles {
  // Every tie from both of its ends, by node, with a node's contacts in order.
  const first = new Int32Array(n + 1);
  for (let v = 0; v < n; v++) {
    for (const w of weights[v]) if (w > 0) first[v + 1]++;
  }
  for (let v = 0; v < n; v++) first[v + 1] += first[v];
  const ties = first[n];
  const contact = new Int32Array(ties);
  const strength = new Float64Array(ties);
  let next = first.slice();
  for (let v = 0; v < n; v++) {
    for (let i = 0; i < neighbors[v].length; i++) {
      if (!(weights[v][i] > 0)) continue;
      const at = next[neighbors[v][i]]++;
      contact[at] = v;
      strength[at] = weights[v][i];
    }
  }

  /** The same tie from its other end. */
  const back = new Int32Array(ties);
  /** A tie's weight as a share of all its node has, and of the node's strongest. */
  const share = new Float64Array(ties);
  const ofStrongest = new Float64Array(ties);
  next = first.slice();
  for (let v = 0; v < n; v++) {
    let total = 0;
    let strongest = 0;
    for (let t = first[v]; t < first[v + 1]; t++) {
      back[t] = next[contact[t]]++;
      total += strength[t];
      strongest = Math.max(strongest, strength[t]);
    }
    for (let t = first[v]; t < first[v + 1]; t++) {
      share[t] = strength[t] / total;
      ofStrongest[t] = strength[t] / strongest;
    }
  }

  const reach = share.slice();
  const effectiveSize = new Float64Array(n);
  /** What the triangle of i, j and q takes from i's side of it. */
  const corner = (i: number, ij: number, iq: number, jq: number, qj: number) => {
    reach[ij] += share[iq] * share[qj];
    reach[iq] += share[ij] * share[jq];
    effectiveSize[i] -= share[iq] * ofStrongest[jq] + share[ij] * ofStrongest[qj];
  };

  const size = (v: number) => first[v + 1] - first[v];
  // The ties from each node to those with more contacts. No node has many of
  // them, a hub least of all, and each triangle has one corner with two.
  const up = new Int32Array(ties / 2);
  const firstUp = new Int32Array(n + 1);
  for (let v = 0, at = 0; v < n; v++) {
    for (let t = first[v]; t < first[v + 1]; t++) {
      const more = size(contact[t]) - size(v);
      if (more > 0 || (more === 0 && contact[t] > v)) up[at++] = t;
    }
    firstUp[v + 1] = at;
  }

  const tieTo = new Int32Array(n).fill(-1);
  for (let a = 0; a < n; a++) {
    for (let i = firstUp[a]; i < firstUp[a + 1]; i++) tieTo[contact[up[i]]] = up[i];
    for (let i = firstUp[a]; i < firstUp[a + 1]; i++) {
      const ab = up[i];
      const b = contact[ab];
      for (let j = firstUp[b]; j < firstUp[b + 1]; j++) {
        const bc = up[j];
        const c = contact[bc];
        const ac = tieTo[c];
        if (ac === -1) continue;
        corner(a, ab, ac, bc, back[bc]);
        corner(b, back[ab], bc, ac, back[ac]);
        corner(c, back[ac], back[bc], ab, back[ab]);
      }
    }
    for (let i = firstUp[a]; i < firstUp[a + 1]; i++) tieTo[contact[up[i]]] = -1;
  }

  const constraint = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    for (let t = first[v]; t < first[v + 1]; t++) constraint[v] += reach[t] ** 2;
    effectiveSize[v] += size(v);
    if (size(v) === 0) constraint[v] = effectiveSize[v] = NaN;
  }
  return { constraint, effectiveSize };
}
