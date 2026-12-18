// Settings shared by the Obsidian settings tab and the in-view panel.
// No Obsidian imports, so the harness can render the same controls.

/** A top-level folder whose subfolders each become their own cluster. */
export interface AreaFolder {
  folder: string;
  /** Hex colour for the area's own notes and label; "" = soft grey. */
  color: string;
}

export interface BrainGraphSettings {
  nodeSize: number;
  lineThickness: number;
  signalSpeed: number;
  signalDensity: number;
  nodeSpacing: number;
  clusterGap: number;
  shellThickness: number;
  trailLength: number;
  gravityStrength: number;
  autoRotate: boolean;
  showLogRing: boolean;
  hideOrphans: boolean;
  activitySeconds: number;
  /** Area folders, in legend order. Empty = every top-level folder is one cluster. */
  areaFolders: AreaFolder[];
  /** Vault paths left out of the graph (e.g. a table-of-contents note). */
  hiddenNotes: string[];
}

export const DEFAULT_SETTINGS: BrainGraphSettings = {
  nodeSize: 1,
  lineThickness: 1,
  signalSpeed: 1,
  signalDensity: 1,
  nodeSpacing: 1,
  clusterGap: 1.5,
  shellThickness: 0.06,
  trailLength: 0.7,
  gravityStrength: 0.7,
  autoRotate: true,
  showLogRing: true,
  hideOrphans: false,
  activitySeconds: 90,
  areaFolders: [],
  hiddenNotes: [],
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Parse "Folder" or "Folder = #rrggbb" lines. Blank lines and duplicates are dropped. */
export function parseAreaFolders(text: string): AreaFolder[] {
  const out: AreaFolder[] = [];
  for (const line of text.split("\n")) {
    const [rawFolder, rawColor = ""] = line.split("=");
    const folder = rawFolder.trim().replace(/^\/+|\/+$/g, "");
    if (!folder || folder.includes("/") || out.some((a) => a.folder === folder)) continue;
    const color = rawColor.trim();
    out.push({ folder, color: HEX.test(color) ? color : "" });
  }
  return out;
}

export function formatAreaFolders(areas: AreaFolder[]): string {
  return areas.map((a) => (a.color ? `${a.folder} = ${a.color}` : a.folder)).join("\n");
}

/** One vault path per line; a missing ".md" is added. */
export function parseHiddenNotes(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    const p = line.trim().replace(/^\/+/, "");
    if (p) out.add(p.endsWith(".md") ? p : `${p}.md`);
  }
  return [...out];
}

/** Keep only known keys, so settings saved by older versions don't linger. */
export function cleanSettings(saved: Record<string, unknown> | null | undefined): BrainGraphSettings {
  const out = { ...DEFAULT_SETTINGS, areaFolders: [], hiddenNotes: [] } as Record<string, unknown>;
  if (saved) {
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (Array.isArray(out[k])) continue;
      if (typeof saved[k] === typeof out[k]) out[k] = saved[k];
    }
    if (Array.isArray(saved.areaFolders)) {
      const lines = (saved.areaFolders as unknown[])
        .filter((a): a is AreaFolder => typeof a === "object" && a !== null && typeof (a as AreaFolder).folder === "string")
        .map((a) => (typeof a.color === "string" && a.color ? `${a.folder} = ${a.color}` : a.folder));
      out.areaFolders = parseAreaFolders(lines.join("\n"));
    }
    if (Array.isArray(saved.hiddenNotes)) {
      out.hiddenNotes = parseHiddenNotes((saved.hiddenNotes as unknown[]).filter((p): p is string => typeof p === "string").join("\n"));
    }
    // v0.1 stored hideLogs. Renamed keys (v0.4 signal*, v0.7 nodeSpacing/clusterGap) start from the new defaults.
    if (typeof saved.hideLogs === "boolean" && saved.showLogRing === undefined) out.showLogRing = !saved.hideLogs;
  }
  return out as unknown as BrainGraphSettings;
}

export interface SliderSpec {
  kind: "slider";
  key: keyof BrainGraphSettings;
  name: string;
  desc: string;
  min: number;
  max: number;
  step: number;
}
export interface ToggleSpec {
  kind: "toggle";
  key: keyof BrainGraphSettings;
  name: string;
  desc: string;
}
export interface ButtonSpec {
  kind: "button";
  action: "previewActivity";
  name: string;
  desc: string;
  label: string;
}
export type ControlSpec = SliderSpec | ToggleSpec | ButtonSpec;

export const CONTROLS: ControlSpec[] = [
  { kind: "slider", key: "nodeSize", name: "Node size", desc: "Scale of every node (size still follows link count).", min: 0.3, max: 3, step: 0.1 },
  { kind: "slider", key: "lineThickness", name: "Line thickness", desc: "Link width in pixels.", min: 0.5, max: 4, step: 0.25 },
  { kind: "slider", key: "signalSpeed", name: "Signal speed", desc: "How fast signals cross a link (1 = about 0.3 s per link).", min: 0.2, max: 4, step: 0.1 },
  { kind: "slider", key: "signalDensity", name: "Signal density", desc: "How many background signals fire. 0 turns them off.", min: 0, max: 3, step: 0.1 },
  { kind: "slider", key: "trailLength", name: "Trail length", desc: "How long the fading tail behind each signal is (share of the link it crosses).", min: 0.1, max: 1.5, step: 0.05 },
  { kind: "slider", key: "nodeSpacing", name: "Node spacing within a cluster", desc: "Distance between neighbouring notes. Lower = tighter, denser patches and a smaller brain.", min: 0.5, max: 2, step: 0.05 },
  { kind: "slider", key: "clusterGap", name: "Gap between clusters", desc: "Empty gutter between neighbouring clusters, in rows of notes. 0 = clusters touch.", min: 0, max: 6, step: 0.5 },
  { kind: "slider", key: "shellThickness", name: "Shell thickness", desc: "How deep the brain's surface layer is. 0 = every note exactly on the sphere.", min: 0, max: 0.3, step: 0.01 },
  { kind: "slider", key: "gravityStrength", name: "Cluster pull", desc: "1 keeps notes in their slot; lower lets links pull neighbours together.", min: 0, max: 1, step: 0.05 },
  { kind: "slider", key: "activitySeconds", name: "Activity: how long a touched note stays lit (s)", desc: "When a note is read (white) or written (yellow), by you, sync or an agent, it lights up and fires signals for this many seconds.", min: 5, max: 600, step: 5 },
  { kind: "button", action: "previewActivity", name: "Preview activity", desc: "Lights a random note the way activity does.", label: "Preview" },
  { kind: "toggle", key: "autoRotate", name: "Auto-rotate", desc: "Slowly turn the brain." },
  { kind: "toggle", key: "showLogRing", name: "Show log notes", desc: "log/ notes and _index pages (at the edge of each cluster)." },
  { kind: "toggle", key: "hideOrphans", name: "Hide orphans", desc: "Hide notes with no links." },
];
