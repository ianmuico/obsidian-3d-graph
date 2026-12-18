// Pure graph-building code. No Obsidian imports, so the screenshot harness can reuse it.

/** path -> (linked path -> count), same shape as Obsidian's metadataCache.resolvedLinks. */
export type LinkMap = Record<string, Record<string, number>>;

export interface GraphNode {
  id: string; // vault path, e.g. "Projects/Apollo/status.md"
  name: string; // basename without extension
  group: string; // legend key, e.g. "Projects", "Projects/Apollo", "Other"
  degree: number; // backlinks + outlinks (unique neighbours)
  openIssue: boolean;
  isLog: boolean;
  mtime: number; // last modified (ms), 0 if unknown
  // set by layout.ts
  level?: number;
  sector?: string;
  tx?: number;
  ty?: number;
  tz?: number;
  // positions are added by the force engine and kept across updates
  x?: number;
  y?: number;
  z?: number;
}

export interface GraphLink {
  source: string | GraphNode;
  target: string | GraphNode;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphLink[];
}

export interface Filters {
  hideOrphans: boolean;
  /** Hide the outer ring: log/ notes and _index pages. */
  hideLogs: boolean;
  /** Area folder names: their subfolders become separate clusters. */
  areas?: readonly string[];
}

/**
 * Cluster/legend group for a note path: "<Area>/<Project>", "<Area>" (the area hub and
 * loose notes in the area folder), a top-level folder such as "People" or "Projects",
 * or "Other" (top-level notes and folders starting with "_"). `areas` are the folders
 * set as area folders in the settings.
 */
export function groupOf(path: string, areas: readonly string[] = []): string {
  const parts = path.split("/");
  const top = parts[0].replace(/\.md$/, "");
  if (areas.includes(top)) return parts.length <= 2 ? top : `${top}/${parts[1]}`;
  if (parts.length > 1 && !top.startsWith("_")) return top;
  return "Other";
}

export function isLogPath(path: string): boolean {
  return /(^|\/)log\//.test(path);
}

/** Outer-ring notes: anything under log/ plus _index pages. */
export function isOuterRing(path: string): boolean {
  return isLogPath(path) || /(^|\/)_index\.md$/.test(path);
}

export function isIssuePath(path: string): boolean {
  return /(^|\/)issues\//.test(path);
}

/** An issue is open when its "- Status:" line does not start with "fixed". No status line = not flagged. */
export function isOpenIssue(content: string): boolean {
  const m = content.match(/^\s*-\s*Status:\s*(.*)$/im);
  if (!m) return false;
  return !/^fixed/i.test(m[1].trim());
}

/**
 * Build the full graph. Only markdown notes become nodes; links to attachments
 * or unresolved targets are ignored. Duplicate and self links are collapsed.
 */
export function buildGraph(
  paths: string[],
  links: LinkMap,
  openIssues: Set<string>,
  filters: Filters,
  mtimes: Record<string, number> = {},
): GraphData {
  const isNote = new Set(paths.filter((p) => p.endsWith(".md")));
  const neighbours = new Map<string, Set<string>>();
  for (const p of isNote) neighbours.set(p, new Set());

  const edges: GraphLink[] = [];
  const seen = new Set<string>();
  for (const [src, targets] of Object.entries(links)) {
    if (!isNote.has(src)) continue;
    for (const dst of Object.keys(targets)) {
      if (dst === src || !isNote.has(dst)) continue;
      const key = src < dst ? `${src}\0${dst}` : `${dst}\0${src}`;
      if (seen.has(key)) continue;
      seen.add(key);
      neighbours.get(src)!.add(dst);
      neighbours.get(dst)!.add(src);
      edges.push({ source: src, target: dst });
    }
  }

  const keep = (p: string) =>
    !(filters.hideLogs && isOuterRing(p)) &&
    !(filters.hideOrphans && neighbours.get(p)!.size === 0);

  const nodes: GraphNode[] = [];
  for (const p of isNote) {
    if (!keep(p)) continue;
    nodes.push({
      id: p,
      name: p.split("/").pop()!.replace(/\.md$/, ""),
      group: groupOf(p, filters.areas),
      degree: neighbours.get(p)!.size,
      openIssue: openIssues.has(p),
      isLog: isLogPath(p),
      mtime: mtimes[p] ?? 0,
    });
  }
  const kept = new Set(nodes.map((n) => n.id));
  return {
    nodes,
    links: edges.filter((e) => kept.has(e.source as string) && kept.has(e.target as string)),
  };
}
