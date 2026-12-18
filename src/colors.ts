import type { AreaFolder } from "./settings";

// One clearly distinct hue per cluster, readable on a dark background.
// Red is reserved for open issues (drawn as a red rim, so the cluster colour still shows).

export const OPEN_ISSUE = "#ff3b3b";
/** Area hubs (the area note and loose notes in an area folder) without their own colour. */
export const HUB = "#cbd5e1";
/** Top-level notes and "_" folders. */
export const NEUTRAL = "#8b95a1";

/** Ordered so the biggest clusters get the most separated hues. */
export const CATEGORICAL = [
  "#4f8dff", // blue
  "#ff9f43", // orange
  "#2ed47a", // green
  "#ff6fb5", // pink
  "#ffd43b", // yellow
  "#a682ff", // violet
  "#22d3ee", // cyan
  "#c9a47e", // tan
  "#b6e35a", // lime
  "#e879f9", // magenta
  "#14b8a6", // teal
  "#93c5fd", // light sky
  "#d4d4d8", // light grey
];

/**
 * Give every group a colour. Bigger groups pick first; ties break by name so the
 * mapping is stable between reloads.
 */
export function buildPalette(counts: Map<string, number>, areas: readonly AreaFolder[] = []): Map<string, string> {
  const palette = new Map<string, string>();
  const isArea = (g: string) => areas.some((a) => a.folder === g);
  const ranked = [...counts.keys()]
    .filter((g) => g !== "Other" && !isArea(g))
    .sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  ranked.forEach((g, i) => palette.set(g, CATEGORICAL[i % CATEGORICAL.length]));
  for (const a of areas) if (counts.has(a.folder)) palette.set(a.folder, a.color || HUB);
  if (counts.has("Other")) palette.set("Other", NEUTRAL);
  return palette;
}

/**
 * Legend order: projects of each area folder (in settings order), other folders, then
 * the area hubs and Other.
 */
export function legendOrder(groups: Iterable<string>, areas: readonly AreaFolder[] = []): string[] {
  const n = areas.length;
  const rank = (g: string) => {
    if (g === "Other") return 2 * n + 2;
    const i = areas.findIndex((a) => g === a.folder || g.startsWith(`${a.folder}/`));
    if (i < 0) return n;
    return g === areas[i].folder ? n + 1 + i : i;
  };
  return [...new Set(groups)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Display name of a group: the project or folder name. */
export function groupLabel(g: string): string {
  return g.includes("/") ? g.split("/")[1] : g;
}
