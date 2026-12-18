// Standalone page that renders the plugin's graph from harness/graph.json.
// Query params: hideOrphans, hideLogs, q=<search>, still (no auto-rotate), shells,
// settings (open the panel), activity (simulate an agent reading/writing a few notes),
// zoom=<factor> (camera distance, 1 = fit, smaller = closer), select=<note path> (open the drawer),
// density=<n> (signal density), fire=<note path> (that note keeps firing signals),
// spacing=<n> (node spacing), gap=<rows> (gap between clusters), thickness=<0..0.3>
// (shell thickness), trail=<n> (trail length), preview (light a note like AI activity),
// areas=<Folder,Folder=#hex> (area folders), size=<n> (node size), face=<group> (turn that group to the camera; tilt=<deg> turns it towards the edge).
import { BrainGraphRenderer } from "../src/renderer";
import { DEFAULT_SETTINGS, parseAreaFolders } from "../src/settings";

const root = document.getElementById("app")!;
const params = new URLSearchParams(location.search);
const areas = params.get("areas");
const renderer = new BrainGraphRenderer(root, {
  settings: {
    ...DEFAULT_SETTINGS,
    areaFolders: areas ? parseAreaFolders(areas.split(",").join("\n")) : [],
    hideOrphans: params.has("hideOrphans"),
    showLogRing: !params.has("hideLogs"),
    autoRotate: !params.has("still"),
    nodeSpacing: params.has("spacing") ? Number(params.get("spacing")) : DEFAULT_SETTINGS.nodeSpacing,
    clusterGap: params.has("gap") ? Number(params.get("gap")) : DEFAULT_SETTINGS.clusterGap,
    nodeSize: params.has("size") ? Number(params.get("size")) : DEFAULT_SETTINGS.nodeSize,
    trailLength: params.has("trail") ? Number(params.get("trail")) : DEFAULT_SETTINGS.trailLength,
    shellThickness: params.has("thickness") ? Number(params.get("thickness")) : DEFAULT_SETTINGS.shellThickness,
    signalDensity: params.has("density") ? Number(params.get("density")) : DEFAULT_SETTINGS.signalDensity,
  },
  onOpen: (path) => console.log("open", path),
});
const fit = () => renderer.resize(window.innerWidth, window.innerHeight);
fit();
window.addEventListener("resize", fit);

fetch("graph.json")
  .then((r) => r.json())
  .then(({ paths, links, openIssues, mtimes }) => {
    renderer.setData(paths, links, new Set(openIssues), mtimes);
    const q = params.get("q");
    if (q) {
      const input = root.querySelector<HTMLInputElement>(".bg3d-search")!;
      input.value = q;
      input.dispatchEvent(new Event("input"));
    }
    if (params.has("settings")) renderer.showSettings(true);
    if (params.has("activity")) simulateAgent(paths);
    const zoom = params.get("zoom");
    if (zoom) setTimeout(() => renderer.zoom(Number(zoom)), 100);
    const fire = params.get("fire");
    if (fire) setInterval(() => renderer.fire(fire, 12), 250);
    const face = params.get("face");
    if (face) setTimeout(() => renderer.faceGroup(face, Number(params.get("tilt") ?? 0)), 50);
    if (params.has("preview")) setTimeout(() => renderer.previewActivity(), 300);
    const select = params.get("select");
    if (select) setTimeout(() => renderer.select(select), 600);
  });

/** Pretend an agent worked through one folder: a few reads, then a couple of writes. */
function simulateAgent(paths: string[]) {
  const folder = paths.find((p) => p.split("/").length >= 3)?.split("/").slice(0, 2).join("/") ?? "";
  const inFolder = paths.filter((p) => p.startsWith(`${folder}/`));
  const reads = inFolder.slice(0, 6);
  const writes = inFolder.slice(6, 8);
  const now = Date.now();
  reads.forEach((p, i) => setTimeout(() => renderer.touch(p, "read", now - (reads.length - i) * 4000), 300 + i * 250));
  writes.forEach((p, i) => setTimeout(() => renderer.touch(p, "write", now - i * 2000), 2500 + i * 300));
}
