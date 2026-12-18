// Round-brain layout: the whole vault sits on the curved surface of one ball centred on
// the origin, so the outline is a circle from every angle. The surface is split into one
// patch per group (a project, a top-level folder, an area hub, ...), sized by
// its note count. Patches tile the whole sphere; the only empty space is a narrow gutter
// between neighbouring groups.
//
// 1. Spread a grid of slots evenly over the sphere (a Fibonacci sphere), one slot per
//    note plus room for the gutters. Slot spacing = the node spacing setting.
// 2. Give each group a seed direction (each area folder's projects share one band of
//    longitude, other folders near the poles, or spread evenly when there are no
//    areas), hand out slots so each group gets its share, nearest
//    first, and move each seed to the middle of its slots a few times (Lloyd passes), so
//    each patch is one compact region.
// 3. Slots closer than the gutter width to another group's slot become gutter. The share
//    of each group is corrected and the split re-run until every group keeps about as
//    many slots as it has notes.
// 4. In each patch the most-linked notes take the slots nearest its middle and sit a
//    little deeper in the shell; leaves sit at the rim and the surface. Every note stays in
//    the shell band R·(1 − thickness) .. R and inside its own patch; the renderer enforces
//    both on every simulation step.

import type { GraphNode } from "./graph-data";
import { isOuterRing } from "./graph-data";

const DEG = Math.PI / 180;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export interface Cluster {
  key: string;
  count: number;
  /** Middle of the group's patch (unit vector times the brain radius). */
  x: number;
  y: number;
  z: number;
  /** Unit direction of the patch's middle. */
  dir: [number, number, number];
  /** Cosine of the angle that bounds the patch: notes stay where dot(dir, p/|p|) >= cosA. */
  cosA: number;
}

export interface BrainLayout {
  clusters: Map<string, Cluster>;
  /** Outer radius of the shell every note sits in. */
  radius: number;
  /** Inner radius of the shell. */
  inner: number;
}

export interface LayoutOptions {
  /** Space between neighbouring notes (1 = default). */
  nodeSpacing: number;
  /** Gutter between groups, in rows of notes (0 = groups touch). */
  clusterGap: number;
  /** Shell depth as a share of the radius (0 = every note on the surface). */
  thickness: number;
  /** Area folder names, in settings order. */
  areas?: readonly string[];
}

/** Distance between neighbouring notes on the surface at node spacing 1. */
const NODE_GAP = 10;

type V3 = [number, number, number];

/** Seeded random numbers so the layout is the same on every load. */
function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** Index of the area a group belongs to, or -1. */
function sideOf(group: string, areas: readonly string[]) {
  return areas.findIndex((a) => group === a || group.startsWith(`${a}/`));
}

function dir(lat: number, lon: number): V3 {
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
}

export function fibonacci(n: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const t = i * GOLDEN;
    out.push([Math.cos(t) * r, y, Math.sin(t) * r]);
  }
  return out;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * Split `points` between groups: group g gets about cap[g] points, nearest its seed first,
 * with Lloyd passes so every region is compact. Returns the owner index per point.
 */
function partition(points: V3[], seeds: V3[], cap: number[], passes: number) {
  const P = points.length, G = seeds.length;
  const owner = new Int32Array(P);
  // Each point only bids for its K nearest seeds (far groups never win it anyway), and
  // (point, group) pairs are sorted with a native numeric sort: each key packs the
  // quantised distance into the high bits and the pair index into the low bits.
  const K = Math.min(G, 12);
  const N = P * K;
  const idxBits = Math.max(1, Math.ceil(Math.log2(N + 1)));
  const idxScale = 2 ** idxBits;
  const scoreScale = 2 ** (52 - idxBits) - 1;
  const keys = new Float64Array(N);
  const pairGroup = new Int32Array(N);
  const near = new Float64Array(K);
  const nearG = new Int32Array(K);
  for (let pass = 0; pass < passes; pass++) {
    for (let p = 0; p < P; p++) {
      // Insertion-sort the K largest dots (nearest seeds).
      let n = 0;
      for (let g = 0; g < G; g++) {
        const d = dot(points[p], seeds[g]);
        if (n === K && d <= near[K - 1]) continue;
        let j = n < K ? n++ : K - 1;
        while (j > 0 && near[j - 1] < d) {
          near[j] = near[j - 1];
          nearG[j] = nearG[j - 1];
          j--;
        }
        near[j] = d;
        nearG[j] = g;
      }
      for (let j = 0; j < K; j++) {
        const k = p * K + j;
        pairGroup[k] = nearG[j];
        // 1 - dot is 0 (same direction) .. 2 (opposite).
        keys[k] = Math.floor(((1 - near[j]) / 2) * scoreScale) * idxScale + k;
      }
    }
    keys.sort();
    const left = cap.map((c) => Math.round(c));
    owner.fill(-1);
    let done = 0;
    for (let i = 0; i < N && done < P; i++) {
      const k = keys[i] % idxScale;
      const p = (k / K) | 0, g = pairGroup[k];
      if (owner[p] >= 0 || left[g] <= 0) continue;
      owner[p] = g;
      left[g]--;
      done++;
    }
    // Rounding can leave a few points unowned: give them to their nearest seed.
    for (let p = 0; p < P; p++) {
      if (owner[p] >= 0) continue;
      let best = 0;
      for (let g = 1; g < G; g++) if (dot(points[p], seeds[g]) > dot(points[p], seeds[best])) best = g;
      owner[p] = best;
    }
    const sums: V3[] = seeds.map(() => [0, 0, 0]);
    for (let p = 0; p < P; p++) {
      const s = sums[owner[p]];
      s[0] += points[p][0]; s[1] += points[p][1]; s[2] += points[p][2];
    }
    sums.forEach((s, g) => {
      if (s[0] || s[1] || s[2]) seeds[g] = norm(s);
    });
  }
  return owner;
}

/**
 * Mark points within `gap` radians of another group's point as gutter (-1). Points are
 * bucketed in a 3D grid with cells one gap wide, so only neighbouring cells are compared.
 */
export function carveGutters(points: V3[], owner: Int32Array, gap: number) {
  const out = Int32Array.from(owner);
  if (gap <= 0) return out;
  const cg = Math.cos(gap);
  const cell = 2 * Math.sin(Math.min(Math.PI, gap) / 2); // chord length of the gap angle
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const grid = new Map<string, number[]>();
  const cells = points.map((p) => [Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)]);
  cells.forEach(([x, y, z], i) => {
    const k = key(x, y, z);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  });
  for (let p = 0; p < points.length; p++) {
    const a = points[p];
    const [cx, cy, cz] = cells[p];
    search: for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          for (const q of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            // Only one side of a boundary gives up its points per pair, so the gutter is `gap` wide.
            if (owner[q] === owner[p] || owner[q] > owner[p]) continue;
            if (dot(a, points[q]) > cg) {
              out[p] = -1;
              break search;
            }
          }
        }
  }
  return out;
}

/** Give every note a target (tx, ty, tz) on the brain's surface. */
export function layoutNodes(nodes: GraphNode[], opts: LayoutOptions): BrainLayout {
  const { nodeSpacing, thickness } = opts;
  const byGroup = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    n.level = isOuterRing(n.id) ? 5 : 1;
    n.sector = n.group;
    if (!byGroup.has(n.group)) byGroup.set(n.group, []);
    byGroup.get(n.group)!.push(n);
  }
  // Smallest groups first: on ties in the gutter pass they keep their points.
  const groups = [...byGroup.keys()].sort(
    (a, b) => byGroup.get(a)!.length - byGroup.get(b)!.length || a.localeCompare(b),
  );
  const total = nodes.length;
  const clusters = new Map<string, Cluster>();
  if (!total) return { clusters, radius: 40, inner: 40 };
  const counts = groups.map((g) => byGroup.get(g)!.length);

  // Seeds by side, so related projects end up next to each other. Each area gets an
  // equal band of longitude; other groups go near the poles (or, with no areas at all,
  // spread evenly over the sphere).
  const areas = opts.areas ?? [];
  const bySide: number[][] = areas.map(() => []);
  const others: number[] = [];
  groups.forEach((g, i) => {
    const side = sideOf(g, areas);
    (side < 0 ? others : bySide[side]).push(i);
  });
  const start: V3[] = groups.map((): V3 => [0, 0, 1]);
  const band = 360 / Math.max(1, areas.length);
  const pad = Math.min(20, band * 0.11);
  bySide.forEach((list, side) => {
    list.sort((a, b) => counts[b] - counts[a]);
    const from = -180 + side * band + pad;
    const span = band - 2 * pad;
    list.forEach((gi, i) => {
      const k = list.length > 1 ? i / (list.length - 1) : 0.5;
      start[gi] = dir((((i * 0.618) % 1) * 2 - 1) * 45 * DEG, (from + k * span) * DEG);
    });
  });
  others.sort((a, b) => counts[b] - counts[a]);
  const spread = fibonacci(others.length);
  others.forEach((gi, i) => {
    start[gi] = areas.length ? dir((i % 2 ? -65 : 65) * DEG, (180 + i * 67) * DEG) : spread[i];
  });

  // Slots: notes plus gutter room. Estimate the gutter share, then correct it.
  const gapRows = Math.max(0, opts.clusterGap);
  let slots = total;
  let owner = new Int32Array(0);
  let points: V3[] = [];
  let seeds: V3[] = [];
  let share = counts.slice();
  for (let round = 0; round < 4; round++) {
    // Boundary length grows with sqrt(area): about 3.5·sqrt(n) rows of slots per group.
    if (round === 0) slots = Math.ceil(total + gapRows * counts.reduce((a, c) => a + 1.8 * Math.sqrt(c), 0));
    points = fibonacci(slots);
    seeds = start.map((s) => [...s] as V3);
    const capTotal = share.reduce((a, b) => a + b, 0);
    const caps = share.map((c) => (c / capTotal) * slots);
    const raw = partition(points, seeds, caps, round === 0 ? 6 : 4);
    const spacingAngle = Math.sqrt((4 * Math.PI) / slots);
    owner = carveGutters(points, raw, gapRows * spacingAngle * 0.95);
    const kept = new Array<number>(groups.length).fill(0);
    for (let p = 0; p < owner.length; p++) if (owner[p] >= 0) kept[owner[p]]++;
    const short = counts.reduce((a, c, g) => a + Math.max(0, c - kept[g]), 0);
    const spare = kept.reduce((a, k, g) => a + Math.max(0, k - counts[g]), 0);
    if (short === 0 && spare < total * 0.04) break;
    // Groups that lost too much to the gutter ask for more next time; the sphere grows
    // by what is missing.
    share = share.map((s, g) => s * Math.min(1.6, Math.max(0.7, counts[g] / Math.max(1, kept[g]))));
    slots = Math.ceil(slots + short - spare * 0.5);
  }

  const radius = Math.max(40, NODE_GAP * nodeSpacing * Math.sqrt(slots / (4 * Math.PI)));
  const inner = radius * (1 - Math.max(0, Math.min(0.6, thickness)));

  groups.forEach((g, gi) => {
    const list = byGroup.get(g)!;
    list.sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || b.degree - a.degree || a.id.localeCompare(b.id));
    const n = list.length;
    let mine = points.filter((_, p) => owner[p] === gi);
    // Too few slots after carving (rare): borrow the nearest gutter slots.
    if (mine.length < n) {
      const extra = points
        .filter((_, p) => owner[p] === -1)
        .sort((a, b) => dot(b, seeds[gi]) - dot(a, seeds[gi]))
        .slice(0, n - mine.length);
      mine = mine.concat(extra);
    }
    // Centre of the patch, then slots ordered from the middle outwards.
    const c = norm(mine.reduce<V3>((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]));
    mine.sort((a, b) => dot(b, c) - dot(a, c));
    // More slots than notes: drop the outermost, so the patch stays compact.
    mine = mine.slice(0, n);
    let cosA = 1;
    list.forEach((node, i) => {
      const d = mine[Math.min(i, mine.length - 1)] ?? c;
      cosA = Math.min(cosA, dot(d, c));
      const rand = rng(node.id);
      // Hubs sit deeper in the shell, leaves at the surface.
      const f = n > 1 ? i / (n - 1) : 1;
      const depth = Math.min(1, Math.max(0, Math.sqrt(f) + (rand() - 0.5) * 0.2));
      const r = inner + (radius - inner) * depth;
      node.tx = d[0] * r;
      node.ty = d[1] * r;
      node.tz = d[2] * r;
    });
    clusters.set(g, {
      key: g,
      count: n,
      x: c[0] * radius,
      y: c[1] * radius,
      z: c[2] * radius,
      dir: c,
      // A little slack past the outermost note so links can nudge notes without snapping.
      cosA: Math.cos(Math.min(Math.PI, Math.acos(Math.max(-1, cosA)) + 3 * DEG)),
    });
  });
  return { clusters, radius, inner };
}
