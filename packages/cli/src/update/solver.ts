/**
 * Branch and bound over version choices. Each variable is one dependency and its
 * values are versions in preference order, so index 0 is the most wanted one.
 *
 * Among assignments that satisfy every constraint, the solver prefers the one
 * that advances the most variables, then the one with the lowest value for the
 * first variable, then for the second, and so on. Keeping every value is the
 * starting answer whenever that is valid.
 */
export interface SolverVariable {
  /** Which values may be chosen, before looking at other variables. */
  allowed: boolean[];
  /** Values below this index advance the dependency. */
  advancing: number;
  /** The value that changes nothing. */
  keep: number;
}

export interface SolverConstraint {
  left: number;
  right: number;
  /** `pairs[leftValue][rightValue]` tells whether both may be chosen together. */
  pairs: boolean[][];
}

export interface Solution {
  /** Null when no assignment satisfies every constraint. */
  values: number[] | null;
  /** False when the budget ran out, so a better assignment may exist. */
  complete: boolean;
}

interface Arc {
  from: number;
  to: number;
  /** For each value of `from`, the bit set of supporting values of `to`. */
  rows: Uint32Array;
}

const lowestBit = (word: number): number => 31 - Math.clz32(word & -word);

function arc(from: number, to: number, size: number, words: number, has: Has): Arc {
  const rows = new Uint32Array(size * words);
  for (let value = 0; value < size; value += 1)
    for (let other = 0; other < words * 32; other += 1)
      if (has(value, other)) rows[value * words + (other >>> 5)] |= 1 << (other & 31);
  return { from, to, rows };
}

type Has = (value: number, other: number) => boolean;

export function solve(
  variables: SolverVariable[],
  constraints: SolverConstraint[],
  budget: number,
): Solution {
  const offsets: number[] = [];
  const words: number[] = [];
  let length = 0;
  for (const variable of variables) {
    offsets.push(length);
    words.push(Math.ceil(variable.allowed.length / 32));
    length += words[words.length - 1];
  }
  const root = new Uint32Array(length);
  const advancingMask = new Uint32Array(length);
  variables.forEach((variable, index) => {
    variable.allowed.forEach((allowed, value) => {
      const word = offsets[index] + (value >>> 5);
      if (allowed) root[word] |= 1 << (value & 31);
      if (value < variable.advancing) advancingMask[word] |= 1 << (value & 31);
    });
  });
  const into: Arc[][] = variables.map(() => []);
  const edges: Arc[] = [];
  for (const { left, right, pairs } of constraints) {
    const forward = arc(
      left,
      right,
      variables[left].allowed.length,
      words[right],
      (value, other) => pairs[value][other] === true,
    );
    const backward = arc(
      right,
      left,
      variables[right].allowed.length,
      words[left],
      (value, other) => pairs[other]?.[value] === true,
    );
    into[right].push(forward);
    into[left].push(backward);
    edges.push(forward);
  }

  let work = 0;
  let stopped = false;

  const supported = (domain: Uint32Array, edge: Arc, value: number, mask?: Uint32Array) => {
    const offset = offsets[edge.to];
    const width = words[edge.to];
    for (let word = 0; word < width; word += 1) {
      const bits = domain[offset + word] & (mask ? mask[offset + word] : -1);
      if (edge.rows[value * width + word] & bits) return true;
    }
    return false;
  };

  /** Arc consistency. Returns false when some variable has no value left. */
  const propagate = (domain: Uint32Array, changed: number[]): boolean => {
    const queued = new Set(changed);
    for (const target of queued) {
      queued.delete(target);
      for (const edge of into[target]) {
        const offset = offsets[edge.from];
        let removed = false;
        let remaining = 0;
        for (let word = 0; word < words[edge.from]; word += 1) {
          let bits = domain[offset + word];
          while (bits) {
            const bit = lowestBit(bits);
            bits &= bits - 1;
            work += 1;
            if (supported(domain, edge, word * 32 + bit)) continue;
            domain[offset + word] &= ~(1 << bit);
            removed = true;
          }
          remaining |= domain[offset + word];
        }
        if (!remaining) return false;
        if (removed) queued.add(edge.from);
      }
    }
    return true;
  };

  const first = (domain: Uint32Array, index: number): number => {
    for (let word = 0; word < words[index]; word += 1) {
      const bits = domain[offsets[index] + word];
      if (bits) return word * 32 + lowestBit(bits);
    }
    return -1;
  };

  const single = (domain: Uint32Array, index: number): boolean => {
    let count = 0;
    for (let word = 0; word < words[index]; word += 1) {
      const bits = domain[offsets[index] + word];
      if (bits) count += bits & (bits - 1) ? 2 : 1;
    }
    return count === 1;
  };

  const keep = variables.map((variable) => variable.keep);
  const keepIsValid =
    variables.every((variable) => variable.allowed[variable.keep]) &&
    constraints.every(({ left, right, pairs }) => pairs[keep[left]][keep[right]]);
  let best = keep;
  // Below zero until some valid assignment is known.
  let bestAdvances = keepIsValid ? 0 : -1;

  /**
   * An optimistic count of advancing variables. Two neighbours that cannot both
   * advance count once, for as many disjoint pairs as are found.
   */
  const advanceBound = (domain: Uint32Array, minimum: number[]): number => {
    const open = minimum.map((value, index) => value < variables[index].advancing);
    let bound = open.filter(Boolean).length;
    if (bound < bestAdvances) return bound;
    const paired = new Set<number>();
    for (const edge of edges) {
      const { from, to } = edge;
      if (!open[from] || !open[to] || paired.has(from) || paired.has(to)) continue;
      let together = false;
      for (let value = 0; value < variables[from].advancing && !together; value += 1) {
        if (!(domain[offsets[from] + (value >>> 5)] & (1 << (value & 31)))) continue;
        work += 1;
        together = supported(domain, edge, value, advancingMask);
      }
      if (together) continue;
      paired.add(from).add(to);
      bound -= 1;
    }
    return bound;
  };

  /** Whether anything inside these domains could still beat the best found. */
  const promising = (domain: Uint32Array): boolean => {
    const minimum = variables.map((_, index) => first(domain, index));
    const bound = advanceBound(domain, minimum);
    if (bound !== bestAdvances) return bound > bestAdvances;
    const differs = minimum.findIndex((value, index) => value !== best[index]);
    return differs !== -1 && minimum[differs] < best[differs];
  };

  const record = (domain: Uint32Array): void => {
    best = variables.map((_, index) => first(domain, index));
    bestAdvances = best.filter((value, index) => value < variables[index].advancing).length;
  };

  const assign = (domain: Uint32Array, index: number, value: number): Uint32Array | null => {
    const next = domain.slice();
    work += length;
    next.fill(0, offsets[index], offsets[index] + words[index]);
    next[offsets[index] + (value >>> 5)] = 1 << (value & 31);
    return propagate(next, [index]) ? next : null;
  };

  const values = function* (domain: Uint32Array, index: number): Generator<number> {
    for (let word = 0; word < words[index]; word += 1) {
      let bits = domain[offsets[index] + word];
      while (bits) {
        yield word * 32 + lowestBit(bits);
        bits &= bits - 1;
      }
    }
  };

  /**
   * A first good answer, so a search that runs out of budget still advances
   * widely: let each variable advance if it can, then take the newest values.
   */
  const seed = (start: Uint32Array): void => {
    let domain = start;
    for (let index = 0; index < variables.length && work <= budget; index += 1) {
      const next = domain.slice();
      work += length;
      let remaining = 0;
      for (let word = 0; word < words[index]; word += 1) {
        next[offsets[index] + word] &= advancingMask[offsets[index] + word];
        remaining |= next[offsets[index] + word];
      }
      if (remaining && propagate(next, [index])) domain = next;
    }
    for (let index = 0; index < variables.length; index += 1) {
      let next: Uint32Array | null = null;
      for (const value of values(domain, index)) {
        if (work > budget) return;
        next = assign(domain, index, value);
        if (next) break;
      }
      if (!next) return;
      domain = next;
    }
    if (promising(domain)) record(domain);
  };

  const search = (domain: Uint32Array): void => {
    if (!promising(domain)) return;
    const index = variables.findIndex((_, candidate) => !single(domain, candidate));
    if (index === -1) {
      record(domain);
      return;
    }
    for (const value of values(domain, index)) {
      if (work > budget) stopped = true;
      if (stopped) return;
      const next = assign(domain, index, value);
      if (next) search(next);
    }
  };

  const consistent = propagate(
    root,
    variables.map((_, index) => index),
  );
  if (consistent && variables.every((_, index) => first(root, index) !== -1)) {
    seed(root);
    search(root);
  }
  return { values: bestAdvances < 0 ? null : best, complete: !stopped };
}
