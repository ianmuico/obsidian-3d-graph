// The 3D brain graph plus a small HUD (counts, filter, groups, activity), a note
// drawer and a settings panel. Plain three.js and DOM, no Obsidian imports: the
// Obsidian view and the screenshot harness render exactly the same thing.
//
// Performance: every note is one instance of a single InstancedMesh, every link is a
// segment in one LineSegments2 buffer, signals live in fixed buffers, the layout
// settles in a few hundred cheap iterations and then stops, and frames are only drawn
// when something changes.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { buildGraph, GraphNode, LinkMap } from "./graph-data";
import { buildPalette, groupLabel, legendOrder } from "./colors";
import { BrainLayout, layoutNodes } from "./layout";
import { NodeGlow } from "./glow";
import { LinkRef, Signals } from "./signals";
import { BrainGraphSettings, CONTROLS } from "./settings";

export type TouchKind = "read" | "write";

export interface RendererOptions {
  settings: BrainGraphSettings;
  onOpen: (path: string) => void;
  onSettingsChange?: (settings: BrainGraphSettings) => void;
}

interface Activity {
  path: string;
  name: string;
  kind: TouchKind;
  ts: number;
}

/** The Home note is a table of contents, not a topic: it is left out of the graph. */

const BG = new THREE.Color("#0b0e12");
const DIM = new THREE.Color("#1c232a");
const WHITE = new THREE.Color("#ffffff");
const WRITE = new THREE.Color("#ffd58a");
/** Width of the drawer and the settings panel; the graph shifts left by this much. */
const PANEL_W = 320;

export class BrainGraphRenderer {
  private settings: BrainGraphSettings;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 1, 20000);
  private controls: OrbitControls;
  private sphereGeo = new THREE.SphereGeometry(1, 16, 12);
  private nodeMat = new THREE.MeshLambertMaterial();
  private mesh: THREE.InstancedMesh | null = null;
  private links: LinkSet;
  private focusLinks: LinkSet;
  private signals: Signals;
  private glow = new NodeGlow();
  private raycaster = new THREE.Raycaster();

  // graph state
  private input: { paths: string[]; links: LinkMap; openIssues: Set<string>; mtimes: Record<string, number> } | null = null;
  private nodes: GraphNode[] = [];
  private nodesById = new Map<string, GraphNode>();
  private indexById = new Map<string, number>();
  private neighbours = new Map<string, GraphNode[]>();
  private linkRefs: LinkRef[] = [];
  private brain: BrainLayout = { clusters: new Map(), radius: 100, inner: 92 };
  private layoutKey = "";
  /** Camera distance that fits the whole brain; kept until the user zooms. */
  private fitDist = 0;
  private userZoomed = false;
  private fireClock = 0;
  private palette = new Map<string, string>();
  private groupColors = new Map<string, THREE.Color>();
  private baseColors: THREE.Color[] = [];
  private radii: number[] = [];
  private query = "";
  private settleTicks = 0;

  // interaction + animation
  private hovered: GraphNode | null = null;
  private selected: GraphNode | null = null;
  private pointer = new THREE.Vector2();
  private pointerDirty = false;
  private downAt: { x: number; y: number } | null = null;
  private animated = new Set<string>();
  private pulses = new Map<string, number>(); // flash, 1 -> 0
  private highlights = new Map<string, { until: number; kind: TouchKind }>();
  private activity: Activity[] = [];
  private raf = 0;
  private last = 0;
  private dirty = true;
  private paused = false;
  /** Paused while the view is scrolled out / in a background tab, or the window is hidden. */
  private offscreen = false;
  private docHidden = false;
  private frames = 0;
  private fpsWindow = 0;
  private fps = 0;
  private hudClock = 0;
  private observer: IntersectionObserver;
  private width = 1;
  private height = 1;
  /** Width of the graph area (the full width minus an open side panel). */
  private viewW = 1;
  private panel: "none" | "drawer" | "settings" = "none";

  // DOM
  private canvasWrap: HTMLDivElement;
  private labelLayer: HTMLDivElement;
  private labels: { node: GraphNode; el: HTMLDivElement }[] = [];
  private hoverLabel: HTMLDivElement;
  private selectLabel: HTMLDivElement;
  private hudEl!: HTMLDivElement;
  private hudBox = { w: 0, h: 0 };
  private statsEl!: HTMLDivElement;
  private groupsBtn!: HTMLButtonElement;
  private legendEl!: HTMLDivElement;
  private activityWrap!: HTMLDivElement;
  private activityEl!: HTMLDivElement;
  private fpsEl!: HTMLDivElement;
  private settingsEl!: HTMLDivElement;
  private drawerEl!: HTMLDivElement;
  private settingInputs: ((s: BrainGraphSettings) => void)[] = [];

  constructor(private root: HTMLElement, private opts: RendererOptions) {
    this.settings = { ...opts.settings };
    root.classList.add("bg3d-root");
    this.canvasWrap = root.appendChild(el("div", "bg3d-canvas"));
    this.labelLayer = root.appendChild(el("div", "bg3d-labels"));
    this.hoverLabel = this.labelLayer.appendChild(el("div", "bg3d-label is-hover"));
    this.selectLabel = this.labelLayer.appendChild(el("div", "bg3d-label is-selected"));
    this.buildHud();
    this.buildDrawer();
    this.buildSettingsPanel();

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(BG);
    // Depth fade: the far side of the brain sinks into the background, so the caps facing
    // you read as clean coloured groups. Updated as the camera zooms.
    this.scene.fog = new THREE.Fog(BG, 100, 400);
    this.canvasWrap.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.autoRotateSpeed = 0.35;
    // The brain stays centred: no panning, zoom towards the centre (not the cursor),
    // rotation orbits the centre.
    this.controls.enablePan = false;
    this.controls.zoomToCursor = false;
    this.controls.addEventListener("change", () => {
      this.dirty = true;
      if (this.fitDist && Math.abs(this.camera.position.length() - this.fitDist) > 0.5) this.userZoomed = true;
    });

    // Soft, even lighting so nodes read as small spheres.
    this.scene.add(new THREE.HemisphereLight(0xeaf6ff, 0x101418, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(0.5, 1, 1);
    this.camera.add(key);
    this.scene.add(this.camera);

    this.links = new LinkSet(this.settings.lineThickness, 0.11);
    this.focusLinks = new LinkSet(this.settings.lineThickness + 0.75, 0.9);
    this.focusLinks.lines.visible = false;
    this.scene.add(this.links.lines, this.focusLinks.lines);

    this.scene.add(this.glow.points);
    this.signals = new Signals(this.scene);
    this.signals.colorOf = (n) => this.groupColors.get(n.group) ?? WHITE;
    this.signals.radiusOf = (n) => this.worldRadius(n);
    this.signals.onFlash = (n, s) => this.pulse(n.id, s * 0.8);

    const canvas = this.renderer.domElement;
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    root.tabIndex = -1;
    root.addEventListener("keydown", this.onKey);

    this.applyViewSettings();
    this.observer = new IntersectionObserver((e) => {
      this.offscreen = !e[e.length - 1].isIntersecting;
      this.updatePaused();
    });
    this.observer.observe(root);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.start();
  }

  // ---------------------------------------------------------------- public API

  setData(paths: string[], links: LinkMap, openIssues: Set<string>, mtimes: Record<string, number> = {}) {
    const first = !this.input;
    this.input = { paths, links, openIssues, mtimes };
    this.rebuild();
    if (first) this.placeCamera();
  }

  /** Highlight a note an agent read or wrote: a colour change, then it fires signals. */
  touch(path: string, kind: TouchKind, ts = Date.now()) {
    const windowMs = this.settings.activitySeconds * 1000;
    if (Date.now() - ts > windowMs) return;
    const node = this.nodesById.get(path) ?? this.nodesById.get(`${path}.md`);
    const id = node?.id ?? path;
    const prev = this.highlights.get(id);
    this.highlights.set(id, { until: Math.max(prev?.until ?? 0, ts + windowMs), kind: prev?.kind === "write" ? "write" : kind });
    this.activity = [{ path: id, name: id.split("/").pop()!.replace(/\.md$/, ""), kind, ts }, ...this.activity.filter((a) => a.path !== id)].slice(0, 8);
    if (node) {
      this.animated.add(id);
      this.signals.fire(id, 4);
    }
    this.renderActivity();
  }

  /** Turn the camera to look at a group's patch; `tiltDeg` moves it towards the edge of the view. */
  faceGroup(group: string, tiltDeg = 0) {
    const c = this.brain.clusters.get(group);
    if (!c) return;
    const d = new THREE.Vector3(...c.dir);
    // Turning the camera around the vertical axis puts the group towards the left or right edge.
    if (tiltDeg) d.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(tiltDeg));
    this.camera.position.copy(d.multiplyScalar(this.camera.position.length()));
    this.controls.update();
    this.dirty = true;
  }

  /** Light a random note facing the camera, the way AI activity does (alternating read and write). */
  previewActivity() {
    if (!this.nodes.length) return;
    const cam = this.camera.position.clone().normalize();
    const facing = this.nodes.filter((n) => n.x! * cam.x + n.y! * cam.y + n.z! * cam.z > this.brain.radius * 0.6 && n.level !== 5);
    const pool = facing.length ? facing : this.nodes;
    const n = pool[(Math.random() * pool.length) | 0];
    this.previewKind = this.previewKind === "read" ? "write" : "read";
    this.touch(n.id, this.previewKind);
  }
  private previewKind: TouchKind = "write";

  applySettings(next: BrainGraphSettings) {
    const prev = this.settings;
    this.settings = { ...next };
    this.settingInputs.forEach((f) => f(this.settings));
    if (
      prev.showLogRing !== next.showLogRing ||
      prev.hideOrphans !== next.hideOrphans ||
      JSON.stringify(prev.areaFolders) !== JSON.stringify(next.areaFolders) ||
      JSON.stringify(prev.hiddenNotes) !== JSON.stringify(next.hiddenNotes)
    ) {
      this.rebuild();
    } else if (
      prev.nodeSpacing !== next.nodeSpacing ||
      prev.clusterGap !== next.clusterGap ||
      prev.shellThickness !== next.shellThickness ||
      prev.gravityStrength !== next.gravityStrength
    ) {
      const oldR = this.brain.radius;
      this.brain = this.layout(this.nodes, next);
      this.layoutKey = "";
      this.settleTicks = 0;
      if (Math.abs(this.brain.radius - oldR) > 0.5) this.placeCamera();
    } else if (prev.nodeSize !== next.nodeSize) {
      this.recolor();
      this.writeAllInstances();
    }
    this.applyViewSettings();
    this.dirty = true;
  }

  resize(width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.layoutView();
  }

  /** Select a note: open the drawer, dim everything else, fire signals. The view stays centred. */
  select(path: string) {
    const n = this.nodesById.get(path) ?? this.nodesById.get(`${path}.md`);
    if (!n) return;
    const prev = this.selected;
    this.selected = n;
    if (prev) this.animated.add(prev.id);
    this.animated.add(n.id);
    this.signals.fire(n.id, 8);
    this.fireClock = 0;
    this.recolor();
    this.writeLinks(true);
    this.writeFocusLinks();
    this.renderDrawer();
    this.setPanel("drawer");
  }

  /** Make a note fire signals along some of its links. */
  fire(path: string, count = 6) {
    if (this.nodesById.has(path)) this.signals.fire(path, count);
  }

  /** Zoom in or out around the brain centre (1 = fit the whole brain). */
  zoom(factor: number) {
    this.camera.position.setLength(this.fitDist * factor);
    this.userZoomed = factor !== 1;
    this.controls.update();
    this.dirty = true;
  }

  showSettings(show = true) {
    this.setPanel(show ? "settings" : this.selected ? "drawer" : "none");
  }

  /** Measured frames per second (rendered frames only). */
  get currentFps() {
    return this.fps;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.root.removeEventListener("keydown", this.onKey);
    this.controls.dispose();
    this.signals.dispose();
    this.glow.dispose();
    this.mesh?.dispose();
    this.sphereGeo.dispose();
    this.nodeMat.dispose();
    this.links.dispose();
    this.focusLinks.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.root.replaceChildren();
  }

  // ---------------------------------------------------------------- graph data

  private rebuild() {
    if (!this.input) return;
    const s = this.settings;
    const hidden = new Set(s.hiddenNotes);
    const paths = this.input.paths.filter((p) => !hidden.has(p));
    const fresh = buildGraph(
      paths,
      this.input.links,
      this.input.openIssues,
      { hideOrphans: s.hideOrphans, hideLogs: !s.showLogRing, areas: s.areaFolders.map((a) => a.folder) },
      this.input.mtimes,
    );
    // Layout is the slow part; skip it when no note, group, link count or layout setting changed.
    const layoutKey = JSON.stringify([s.nodeSpacing, s.clusterGap, s.shellThickness, s.areaFolders.map((a) => a.folder)]) +
      fresh.nodes.map((n) => `${n.id}\0${n.group}\0${n.degree}`).join("\n");
    const oldR = this.brain.radius;
    if (layoutKey === this.layoutKey) {
      for (const n of fresh.nodes) {
        const prev = this.nodesById.get(n.id)!;
        Object.assign(n, { level: prev.level, sector: prev.sector, tx: prev.tx, ty: prev.ty, tz: prev.tz });
      }
    } else {
      this.brain = this.layout(fresh.nodes, s);
      this.layoutKey = layoutKey;
    }
    for (const n of fresh.nodes) {
      const prev = this.nodesById.get(n.id);
      // Keep positions across edits; new notes start in their slot.
      Object.assign(n, prev ? { x: prev.x, y: prev.y, z: prev.z } : { x: n.tx, y: n.ty, z: n.tz });
    }
    this.nodes = fresh.nodes;
    this.nodesById = new Map(this.nodes.map((n) => [n.id, n]));
    this.indexById = new Map(this.nodes.map((n, i) => [n.id, i]));
    this.linkRefs = fresh.links.map((l) => ({ source: this.nodesById.get(l.source as string)!, target: this.nodesById.get(l.target as string)! }));
    this.neighbours = new Map(this.nodes.map((n) => [n.id, []]));
    for (const l of this.linkRefs) {
      this.neighbours.get(l.source.id)!.push(l.target);
      this.neighbours.get(l.target.id)!.push(l.source);
    }
    const counts = new Map<string, number>();
    for (const n of this.nodes) counts.set(n.group, (counts.get(n.group) ?? 0) + 1);
    this.palette = buildPalette(counts, s.areaFolders);
    this.groupColors = new Map([...this.palette].map(([g, c]) => [g, new THREE.Color(c)]));
    if (this.selected) this.selected = this.nodesById.get(this.selected.id) ?? null;
    if (this.hovered) this.hovered = null;

    // Nodes: one InstancedMesh, recreated only when it needs more room.
    if (!this.mesh || this.mesh.instanceMatrix.count < this.nodes.length) {
      this.mesh?.removeFromParent();
      this.mesh?.dispose();
      this.mesh = new THREE.InstancedMesh(this.sphereGeo, this.nodeMat, Math.ceil(this.nodes.length * 1.2) + 16);
      this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(this.mesh);
    }
    this.mesh.count = this.nodes.length;
    // Size follows link count: small leaves, clearly bigger hubs.
    this.radii = this.nodes.map((n) => (n.level === 5 ? 0.8 : 1) * Math.min(7, 0.8 + Math.sqrt(n.degree) * 0.4));


    this.recolor();
    this.writeAllInstances();
    this.writeLinks(true);
    this.signals.setLinks(this.linkRefs, Date.now());
    this.buildLabels();
    this.renderLegend();
    this.renderStats();
    if (this.selected) this.renderDrawer();
    else if (this.panel === "drawer") this.setPanel("none");
    this.writeFocusLinks();
    // Notes touched before they were indexed (e.g. just created) light up now.
    const now = Date.now();
    for (const [id, h] of this.highlights) if (h.until > now && this.indexById.has(id)) this.animated.add(id);
    // The brain grew or shrank: refit, unless the user has zoomed in on purpose.
    if (Math.abs(this.brain.radius - oldR) > 0.5) {
      if (this.userZoomed) {
        this.fitDist = this.fitDistance();
        this.controls.minDistance = this.brain.radius * 1.2;
        this.controls.maxDistance = this.fitDist * 4;
      } else this.placeCamera();
    }
    this.settleTicks = 0;
    this.dirty = true;
  }

  /**
   * Gravity: each note springs towards its slot in its cluster; links inside a cluster
   * pull neighbours together a little (more when the pull setting is low). Runs a few
   * iterations per frame and stops once nothing moves.
   */
  private layout(nodes: GraphNode[], s: BrainGraphSettings) {
    return layoutNodes(nodes, {
      nodeSpacing: s.nodeSpacing,
      clusterGap: s.clusterGap,
      thickness: s.shellThickness,
      areas: s.areaFolders.map((a) => a.folder),
    });
  }

  /** Hard limits: every note inside the shell band and inside its own cluster's cap. */
  private clamp(n: GraphNode) {
    let x = n.x!, y = n.y!, z = n.z!;
    let len = Math.hypot(x, y, z) || 1e-6;
    const cap = this.brain.clusters.get(n.group);
    if (cap) {
      const [cx, cy, cz] = cap.dir;
      const c = (x * cx + y * cy + z * cz) / len;
      if (c < cap.cosA) {
        // Slide back along the sphere to the cap's rim.
        let tx = x / len - cx * c, ty = y / len - cy * c, tz = z / len - cz * c;
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl; ty /= tl; tz /= tl;
        const sa = Math.sqrt(1 - cap.cosA * cap.cosA);
        x = (cx * cap.cosA + tx * sa) * len;
        y = (cy * cap.cosA + ty * sa) * len;
        z = (cz * cap.cosA + tz * sa) * len;
      }
    }
    const r = Math.min(this.brain.radius, Math.max(this.brain.inner, len));
    n.x = (x / len) * r;
    n.y = (y / len) * r;
    n.z = (z / len) * r;
  }

  private settle() {
    if (this.settleTicks >= 400 || !this.nodes.length) return false;
    const g = this.settings.gravityStrength;
    const spring = 0.04 + 0.2 * g;
    const pull = 0.015 * (1 - g);
    let moved = 0;
    for (let iter = 0; iter < 6; iter++) {
      if (pull > 0) {
        for (const l of this.linkRefs) {
          const a = l.source, b = l.target;
          if (a.group !== b.group) continue; // cross-cluster links never drag clusters together
          const dx = (b.x! - a.x!) * pull, dy = (b.y! - a.y!) * pull, dz = (b.z! - a.z!) * pull;
          a.x! += dx; a.y! += dy; a.z! += dz;
          b.x! -= dx; b.y! -= dy; b.z! -= dz;
        }
      }
      moved = 0;
      for (const n of this.nodes) {
        const dx = (n.tx! - n.x!) * spring, dy = (n.ty! - n.y!) * spring, dz = (n.tz! - n.z!) * spring;
        n.x! += dx; n.y! += dy; n.z! += dz;
        this.clamp(n);
        moved = Math.max(moved, Math.abs(dx) + Math.abs(dy) + Math.abs(dz));
      }
      this.settleTicks++;
    }
    if (moved < 0.01) this.settleTicks = 400;
    this.writeAllInstances();
    this.writeLinks(false);
    return true;
  }

  private colorOf(n: GraphNode) {
    return this.groupColors.get(n.group) ?? WHITE;
  }

  private recolor() {
    const sel = this.selected;
    this.baseColors = this.nodes.map((n) => {
      if (this.query && !this.matches(n)) return DIM.clone();
      const c = this.colorOf(n).clone();
      // With a note in the drawer, everything else turns grey and fades back.
      if (sel && n !== sel) return mute(c, 0.72);
      return n.level === 5 ? c.lerp(BG, 0.4) : c;
    });
    this.nodes.forEach((_, i) => this.mesh!.setColorAt(i, this.baseColors[i]));
    // three.js creates instanceColor on the first setColorAt, so an empty graph has none.
    if (this.mesh?.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.glow.setCount(this.nodes.length);
    this.nodes.forEach((n, i) => this.writeGlow(i, this.baseColors[i], this.pulses.get(n.id) ?? 0));
    this.glow.commit();
    this.dirty = true;
  }

  /** Soft glow in the note's colour: subtle at rest, bright while it sends or receives. */
  private writeGlow(i: number, color: THREE.Color, pulse: number) {
    const n = this.nodes[i];
    const dimmed = (this.selected && n !== this.selected) || (this.query && !this.matches(n));
    const rest = dimmed ? 0.03 : n.level === 5 ? 0.1 : 0.2;
    const r = this.radii[i] * this.settings.nodeSize;
    const size = (r * 2 + 3) * (2.6 + 2.2 * pulse);
    this.glow.set(i, n.x!, n.y!, n.z!, color, size, rest + 1.25 * pulse);
  }

  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();

  private writeInstance(i: number, scale = 1) {
    const n = this.nodes[i];
    this.tmpM.compose(this.tmpV.set(n.x!, n.y!, n.z!), this.tmpQ, this.tmpS.setScalar(this.radii[i] * this.settings.nodeSize * scale));
    this.mesh!.setMatrixAt(i, this.tmpM);
  }

  private writeAllInstances() {
    if (!this.mesh) return;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      this.writeInstance(i, this.nodeScale(n.id));
      this.glow.setPosition(i, n.x!, n.y!, n.z!);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.glow.commit();
    this.mesh.computeBoundingSphere();
    this.dirty = true;
  }

  /** Link positions live in one buffer: rebuilt on data change, refreshed in place while settling. */
  private writeLinks(rebuild: boolean) {
    const colors = rebuild
      ? this.linkRefs.map((l) => {
          const off = this.query && !(this.matches(l.source) && this.matches(l.target));
          if (off) return [DIM, DIM];
          const a = this.colorOf(l.source), b = this.colorOf(l.target);
          return this.selected ? [mute(a.clone(), 0.85), mute(b.clone(), 0.85)] : [a, b];
        })
      : null;
    this.links.write(this.linkRefs, colors);
    if (this.hovered || this.selected) this.writeFocusLinks();
  }

  /** The hovered (or else selected) note's own links, drawn bright on top. */
  private writeFocusLinks() {
    const h = this.hovered ?? this.selected;
    const mine = h ? this.linkRefs.filter((l) => l.source === h || l.target === h) : [];
    this.focusLinks.lines.visible = mine.length > 0;
    // Hover: bright. Selected only: its own colour, faint.
    const faint = !this.hovered;
    const col = (n: GraphNode) => (faint ? this.colorOf(h!).clone().lerp(BG, 0.55) : this.colorOf(n));
    if (mine.length) this.focusLinks.write(mine, mine.map((l) => [col(l.source), col(l.target)]));
    this.dirty = true;
  }

  private matches(n: GraphNode) {
    return !this.query || n.name.toLowerCase().includes(this.query) || n.id.toLowerCase().includes(this.query);
  }

  /** Fit the whole brain in the graph area, looking at its centre. */
  private placeCamera() {
    this.controls.target.set(0, 0, 0);
    const pos = this.camera.position.lengthSq() > 1 ? this.camera.position.clone().normalize() : new THREE.Vector3(0, 0.25, 1).normalize();
    this.fitDist = this.fitDistance();
    this.camera.position.copy(pos.multiplyScalar(this.fitDist));
    this.controls.minDistance = this.brain.radius * 1.2;
    this.controls.maxDistance = this.fitDist * 4;
    this.userZoomed = false;
    this.controls.update();
    this.dirty = true;
  }

  private fitDistance() {
    // The shell's outer radius plus the biggest node, plus a margin.
    const R = (this.brain.radius + 7 * this.settings.nodeSize) * 1.06;
    const vfov = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const hfov = Math.atan(Math.tan(vfov) * this.camera.aspect);
    return R / Math.sin(Math.min(vfov, hfov)) * 1.04;
  }

  private applyViewSettings() {
    const s = this.settings;
    this.controls.autoRotate = s.autoRotate;
    this.links.setWidth(s.lineThickness);
    this.focusLinks.setWidth(s.lineThickness + 0.75);
    // Signals stay visible at density 0: clicks and agent activity still fire them.
    this.signals.setStyle(s.lineThickness, s.nodeSize, true);
  }

  /** Size the canvas to the free area: the full view, or left of an open side panel. */
  private layoutView() {
    this.viewW = Math.max(1, this.width - (this.panel === "none" ? 0 : Math.min(PANEL_W, this.width * 0.5)));
    this.canvasWrap.style.width = `${this.viewW}px`;
    this.labelLayer.style.width = `${this.viewW}px`;
    this.renderer.setSize(this.viewW, this.height);
    this.camera.aspect = this.viewW / this.height;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.links.setResolution(this.viewW * pr, this.height * pr);
    this.focusLinks.setResolution(this.viewW * pr, this.height * pr);
    this.signals.setViewport(this.viewW, this.height, pr, this.camera.fov);
    this.glow.setScale((this.height / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * pr);
    // The centre never moves; until the user zooms, keep the whole brain in view.
    this.controls.target.set(0, 0, 0);
    if (this.nodes.length) {
      const fit = this.fitDistance();
      if (!this.userZoomed) this.camera.position.setLength(fit);
      this.fitDist = this.userZoomed ? this.fitDist : fit;
      this.controls.maxDistance = fit * 4;
    }
    this.measureHud();
    this.dirty = true;
  }

  private setPanel(p: "none" | "drawer" | "settings") {
    if (p === this.panel) return;
    this.panel = p;
    this.drawerEl.classList.toggle("is-open", p === "drawer");
    this.settingsEl.classList.toggle("is-open", p === "settings");
    this.root.classList.toggle("has-panel", p !== "none");
    this.applyViewSettings();
    this.layoutView();
  }

  private closeDrawer() {
    const prev = this.selected;
    this.selected = null;
    if (prev) this.animated.add(prev.id);
    this.recolor();
    this.writeLinks(true);
    this.writeFocusLinks();
    if (this.panel === "drawer") this.setPanel("none");
    this.applyViewSettings();
  }

  // ---------------------------------------------------------------- interaction

  private onPointerMove = (e: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.pointerDirty = true;
  };
  private onPointerDown = (e: PointerEvent) => (this.downAt = { x: e.clientX, y: e.clientY });
  private onPointerUp = (e: PointerEvent) => {
    const click = this.downAt && Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) < 5;
    this.downAt = null;
    if (!click) return;
    if (this.hovered) this.select(this.hovered.id);
    else if (this.selected) this.closeDrawer();
  };
  private onPointerLeave = () => this.setHovered(null);
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (this.panel === "settings") this.showSettings(false);
    else if (this.selected) this.closeDrawer();
  };

  private pick() {
    if (!this.mesh) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    this.setHovered(hit?.instanceId !== undefined ? this.nodes[hit.instanceId] ?? null : null);
  }

  private setHovered(node: GraphNode | null) {
    if (node === this.hovered) return;
    const prev = this.hovered;
    this.hovered = node;
    this.renderer.domElement.style.cursor = node ? "pointer" : "";
    if (prev) this.animated.add(prev.id);
    if (node) this.animated.add(node.id);
    this.writeFocusLinks();
    this.hoverLabel.textContent = node ? node.name : "";
    this.hoverLabel.style.display = node && node !== this.selected ? "block" : "none";
    this.dirty = true;
  }

  // ---------------------------------------------------------------- animation loop

  private onVisibility = () => {
    this.docHidden = document.hidden;
    this.updatePaused();
  };

  private updatePaused() {
    this.setPaused(this.offscreen || this.docHidden);
  }

  private setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    cancelAnimationFrame(this.raf);
    if (!paused) this.start();
  }

  private start() {
    this.last = performance.now();
    const frame = (now: number) => {
      if (this.paused) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.raf = requestAnimationFrame(frame);
      this.tick(dt);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private pulse(id: string, amount: number) {
    if (!this.indexById.has(id)) return;
    this.pulses.set(id, Math.min(1, Math.max(this.pulses.get(id) ?? 0, amount)));
    this.animated.add(id);
  }

  private nodeScale(id: string) {
    const p = this.pulses.get(id) ?? 0;
    return 1 + 0.45 * p + (this.hovered?.id === id || this.selected?.id === id ? 0.3 : 0);
  }

  private tick(dt: number) {
    const s = this.settings;
    if (this.controls.update()) this.dirty = true;
    const fog = this.scene.fog as THREE.Fog;
    const d = this.camera.position.length();
    // Front half and the round outline stay crisp; the far side of the shell fades out.
    fog.near = d - this.brain.radius * 0.12;
    fog.far = d + this.brain.radius * 0.38;
    this.glow.setFade(fog.near, fog.far);
    if (this.controls.autoRotate) this.dirty = true;
    if (this.settle()) this.dirty = true;
    if (this.pointerDirty) {
      this.pointerDirty = false;
      this.pick();
    }
    // With a note in the drawer, only that note fires (about once a second).
    if (this.selected) {
      this.fireClock += dt;
      if (this.fireClock > 1.1) {
        this.fireClock = 0;
        this.signals.fire(this.selected.id, 5);
      }
    }
    const density = this.selected ? 0 : s.signalDensity;
    if (density > 0 || this.signals.active) {
      this.signals.update(dt, s.signalSpeed, density, s.trailLength);
      this.dirty = true;
    }
    if (this.animated.size) this.animate(dt);

    this.hudClock += dt;
    if (this.hudClock > 1) {
      this.hudClock = 0;
      this.renderActivity();
      this.fps = this.fpsWindow > 0 ? Math.round(this.frames / this.fpsWindow) : 0;
      this.frames = 0;
      this.fpsWindow = 0;
      this.fpsEl.textContent = `${this.fps} fps`;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.frames++;
    this.fpsWindow += dt;
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  /** Activity colours, signal flashes, hover and selection for the few nodes that need it. */
  private animate(dt: number) {
    const now = Date.now();
    const c = new THREE.Color();
    for (const id of this.animated) {
      const i = this.indexById.get(id);
      if (i === undefined) {
        this.animated.delete(id);
        continue;
      }
      let busy = false;
      let glowPulse = 0;
      c.copy(this.baseColors[i]);
      const h = this.highlights.get(id);
      if (h) {
        const left = (h.until - now) / (this.settings.activitySeconds * 1000);
        if (left <= 0) this.highlights.delete(id);
        else {
          c.lerp(h.kind === "write" ? WRITE : WHITE, 0.7 * Math.min(1, left * 3));
          busy = true;
        }
      }
      const p = this.pulses.get(id);
      if (p !== undefined) {
        // Light burst: the node flares and swells, then settles. While a note is in the
        // drawer, the others only flash back towards their own colour.
        const n = this.nodes[i];
        glowPulse = p;
        if (this.selected && n !== this.selected) c.lerp(this.colorOf(n), 0.8 * p);
        else c.lerp(WHITE, 0.65 * p);
        const np = p - dt * 2.6;
        if (np <= 0) this.pulses.delete(id);
        else this.pulses.set(id, np);
        busy = true;
      }
      if (this.hovered?.id === id) {
        c.copy(this.colorOf(this.nodes[i])).lerp(WHITE, 0.3);
        busy = true;
      }
      if (this.selected?.id === id) busy = true;
      this.mesh!.setColorAt(i, c);
      this.writeInstance(i, this.nodeScale(id));
      this.writeGlow(i, glowPulse > 0 ? this.colorOf(this.nodes[i]) : c, glowPulse);
      if (!busy) this.animated.delete(id);
    }
    // three.js creates instanceColor on the first setColorAt, so an empty graph has none.
    if (this.mesh?.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh!.instanceMatrix.needsUpdate = true;
    this.glow.commit();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- labels

  /** One label per cluster, in its colour, on its most-linked note; others on hover. */
  private buildLabels() {
    this.labels.forEach((l) => l.el.remove());
    this.labels = [];
    const best = new Map<string, GraphNode>();
    for (const n of this.nodes) {
      const b = best.get(n.group);
      if (!b || n.degree > b.degree) best.set(n.group, n);
    }
    for (const [g, n] of best) {
      const area = this.settings.areaFolders.some((a) => a.folder === g);
      const e = this.labelLayer.appendChild(el("div", `bg3d-label is-group${area ? " is-area" : ""}`));
      e.textContent = area ? g.toUpperCase() : groupLabel(g);
      e.style.color = this.palette.get(g) ?? "";
      this.labels.push({ node: n, el: e });
    }
    this.labels.sort((a, b) => b.node.degree - a.node.degree);
  }

  private v = new THREE.Vector3();

  private worldRadius(n: GraphNode) {
    const i = this.indexById.get(n.id);
    return i === undefined ? 2 : this.radii[i] * this.settings.nodeSize;
  }

  private placeLabels() {
    // Pixels per world unit at distance 1, to lift each label just above its sphere.
    const focal = this.height / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const project = (n: GraphNode, e: HTMLDivElement, worldR: number) => {
      this.v.set(n.x!, n.y!, n.z!);
      const dist = this.v.distanceTo(this.camera.position);
      const offset = 4 + (worldR * focal) / Math.max(1, dist);
      this.v.project(this.camera);
      if (this.v.z > 1) {
        e.style.opacity = "0";
        return false;
      }
      const x = (this.v.x * 0.5 + 0.5) * this.viewW;
      const y = (-this.v.y * 0.5 + 0.5) * this.height;
      e.style.transform = `translate(${x.toFixed(1)}px, ${(y - offset).toFixed(1)}px) translate(-50%, -100%)`;
      // Labels on the far side of the brain are dimmed so front clusters read first.
      const far = dist > this.camera.position.length() + this.brain.radius * 0.4;
      e.style.opacity = this.selected && e !== this.selectLabel && e !== this.hoverLabel ? "0.3" : far ? "0.45" : "1";
      return true;
    };
    const placed: { x: number; y: number; w: number }[] = [];
    const hudW = this.hudBox.w + 24;
    const hudH = this.hudBox.h + 12;
    for (const l of this.labels) {
      if (l.node === this.selected) {
        l.el.style.opacity = "0";
        continue;
      }
      if (!project(l.node, l.el, this.worldRadius(l.node) * 1.6)) continue;
      // Hide a label that would sit under the HUD or overlap one already shown.
      const x = (this.v.x * 0.5 + 0.5) * this.viewW;
      const y = (-this.v.y * 0.5 + 0.5) * this.height;
      const w = l.el.textContent!.length * 7;
      if (x - w / 2 < hudW && y < hudH + 20) l.el.style.opacity = "0";
      else if (placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 6 && Math.abs(p.y - y) < 16)) l.el.style.opacity = "0";
      else placed.push({ x, y, w });
    }
    if (this.selected) {
      this.selectLabel.textContent = this.selected.name;
      this.selectLabel.style.display = "block";
      project(this.selected, this.selectLabel, this.worldRadius(this.selected) * 1.3);
    } else this.selectLabel.style.display = "none";
    if (this.hovered && this.hovered !== this.selected) project(this.hovered, this.hoverLabel, this.worldRadius(this.hovered) * 1.3);
  }

  // ---------------------------------------------------------------- HUD DOM

  private buildHud() {
    const hud = (this.hudEl = this.root.appendChild(el("div", "bg3d-hud")));
    hud.appendChild(el("div", "bg3d-title")).textContent = "Brain";
    this.statsEl = hud.appendChild(el("div", "bg3d-stats"));
    const search = hud.appendChild(el("input", "bg3d-search")) as HTMLInputElement;
    search.type = "search";
    search.placeholder = "Filter notes";
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.recolor();
      this.writeLinks(true);
      this.dirty = true;
    });
    // Groups: collapsed by default so the graph has room; the clusters carry their own labels.
    this.groupsBtn = hud.appendChild(el("button", "bg3d-link bg3d-toggle")) as HTMLButtonElement;
    this.groupsBtn.addEventListener("click", () => {
      this.legendEl.classList.toggle("is-open");
      this.renderGroupsBtn();
      this.measureHud();
    });
    this.legendEl = hud.appendChild(el("div", "bg3d-legend"));
    this.activityWrap = hud.appendChild(el("div", "bg3d-activity-wrap"));
    this.activityWrap.appendChild(el("div", "bg3d-heading")).textContent = "Recent activity";
    this.activityEl = this.activityWrap.appendChild(el("div", "bg3d-activity"));

    const corner = this.root.appendChild(el("div", "bg3d-corner"));
    const gear = corner.appendChild(el("button", "bg3d-link")) as HTMLButtonElement;
    gear.textContent = "Settings";
    gear.addEventListener("click", () => this.showSettings(this.panel !== "settings"));
    this.fpsEl = this.root.appendChild(el("div", "bg3d-fps"));
  }

  private renderGroupsBtn() {
    const open = this.legendEl.classList.contains("is-open");
    this.groupsBtn.textContent = `${open ? "Hide" : "Show"} groups`;
  }

  private buildDrawer() {
    this.drawerEl = this.root.appendChild(el("div", "bg3d-drawer"));
  }

  private renderDrawer() {
    const n = this.selected;
    const d = this.drawerEl;
    d.replaceChildren();
    if (!n) return;
    const head = d.appendChild(el("div", "bg3d-drawer-head"));
    const group = head.appendChild(el("div", "bg3d-drawer-group"));
    const dot = group.appendChild(el("span", "bg3d-dot"));
    dot.style.background = this.palette.get(n.group) ?? "";
    group.appendChild(el("span", "")).textContent = n.group === "Other" ? "Other" : groupLabel(n.group);
    const close = head.appendChild(el("button", "bg3d-link")) as HTMLButtonElement;
    close.textContent = "Close";
    close.addEventListener("click", () => this.closeDrawer());

    d.appendChild(el("div", "bg3d-drawer-title")).textContent = n.name;
    d.appendChild(el("div", "bg3d-drawer-path")).textContent = n.id;
    if (n.openIssue) d.appendChild(el("div", "bg3d-drawer-issue")).textContent = "Open issue";
    const open = d.appendChild(el("button", "bg3d-button")) as HTMLButtonElement;
    open.textContent = "Open note";
    open.addEventListener("click", () => this.opts.onOpen(n.id));

    const linked = [...(this.neighbours.get(n.id) ?? [])].sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name));
    d.appendChild(el("div", "bg3d-heading")).textContent = linked.length === 1 ? "1 linked note" : `${linked.length} linked notes`;
    const list = d.appendChild(el("div", "bg3d-drawer-list"));
    for (const m of linked) {
      const row = list.appendChild(el("button", "bg3d-drawer-row")) as HTMLButtonElement;
      const dt = row.appendChild(el("span", "bg3d-dot"));
      dt.style.background = this.palette.get(m.group) ?? "";
      row.appendChild(el("span", "bg3d-drawer-name")).textContent = m.name;
      const meta = m.group !== n.group ? groupLabel(m.group) : folderOf(m);
      if (meta) row.appendChild(el("span", "bg3d-drawer-meta")).textContent = meta;
      row.addEventListener("click", () => this.select(m.id));
      row.addEventListener("pointerenter", () => this.setHovered(m));
      row.addEventListener("pointerleave", () => this.setHovered(null));
    }
    d.scrollTop = 0;
  }

  private buildSettingsPanel() {
    this.settingsEl = this.root.appendChild(el("div", "bg3d-settings"));
    const head = this.settingsEl.appendChild(el("div", "bg3d-settings-head"));
    head.appendChild(el("div", "bg3d-title")).textContent = "Settings";
    const close = head.appendChild(el("button", "bg3d-link")) as HTMLButtonElement;
    close.textContent = "Close";
    close.addEventListener("click", () => this.showSettings(false));

    const change = (key: keyof BrainGraphSettings, value: unknown) => {
      const next = { ...this.settings, [key]: value } as BrainGraphSettings;
      this.applySettings(next);
      this.opts.onSettingsChange?.(next);
    };
    for (const c of CONTROLS) {
      const row = this.settingsEl.appendChild(el("label", `bg3d-row is-${c.kind}`));
      row.title = c.desc;
      row.appendChild(el("span", "bg3d-row-name")).textContent = c.name;
      if (c.kind === "button") {
        const btn = row.appendChild(el("button", "bg3d-button bg3d-row-button")) as HTMLButtonElement;
        btn.textContent = c.label;
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          this.previewActivity();
        });
        continue;
      }
      if (c.kind === "slider") {
        const out = row.appendChild(el("span", "bg3d-row-value"));
        const input = row.appendChild(el("input", "bg3d-range")) as HTMLInputElement;
        Object.assign(input, { type: "range", min: String(c.min), max: String(c.max), step: String(c.step) });
        // Layout sliders re-run the layout, so they apply on release; the rest apply live.
        const heavy = c.key === "nodeSpacing" || c.key === "clusterGap" || c.key === "shellThickness";
        input.addEventListener(heavy ? "change" : "input", () => change(c.key, Number(input.value)));
        if (heavy) input.addEventListener("input", () => (out.textContent = fmt(Number(input.value))));
        this.settingInputs.push((s) => {
          input.value = String(s[c.key]);
          out.textContent = fmt(s[c.key] as number);
        });
      } else {
        const input = row.appendChild(el("input", "bg3d-check")) as HTMLInputElement;
        input.type = "checkbox";
        input.addEventListener("change", () => change(c.key, input.checked));
        this.settingInputs.push((s) => (input.checked = Boolean(s[c.key])));
      }
    }
    this.settingInputs.forEach((f) => f(this.settings));
  }

  private measureHud() {
    this.hudBox = { w: this.hudEl.offsetWidth, h: this.hudEl.offsetHeight };
    this.dirty = true;
  }

  private renderStats() {
    const open = this.nodes.filter((n) => n.openIssue).length;
    const num = (v: number) => v.toLocaleString("en-US");
    this.statsEl.replaceChildren(`${num(this.nodes.length)} notes · ${num(this.linkRefs.length)} links`);
    if (open) {
      this.statsEl.append(" · ");
      this.statsEl.appendChild(el("span", "bg3d-alert")).textContent = `${open} open issues`;
    }
  }

  private renderLegend() {
    const groups = legendOrder(new Set(this.nodes.map((n) => n.group)), this.settings.areaFolders);
    this.legendEl.replaceChildren();
    for (const g of groups) {
      const r = this.legendEl.appendChild(el("button", "bg3d-legend-row")) as HTMLButtonElement;
      const dot = r.appendChild(el("span", "bg3d-dot"));
      dot.style.background = this.palette.get(g) ?? "";
      r.appendChild(el("span", "bg3d-legend-name")).textContent = groupLabel(g);
      r.addEventListener("click", () => {
        // Open the group's most-linked note in the drawer.
        let best: GraphNode | null = null;
        for (const n of this.nodes) if (n.group === g && (!best || n.degree > best.degree)) best = n;
        if (best) this.select(best.id);
      });
    }
    this.renderGroupsBtn();
    this.measureHud();
  }

  private renderActivity() {
    const now = Date.now();
    const live = this.activity.filter((a) => now - a.ts < this.settings.activitySeconds * 1000);
    this.activityEl.replaceChildren();
    this.activityWrap.style.display = live.length ? "" : "none";
    for (const a of live.slice(0, 6)) {
      const r = this.activityEl.appendChild(el("div", `bg3d-act is-${a.kind}`));
      r.appendChild(el("span", "bg3d-act-name")).textContent = a.name;
      r.appendChild(el("span", "bg3d-act-meta")).textContent = `${a.kind} · ${fmtAge(Math.round((now - a.ts) / 1000))}`;
      r.addEventListener("click", () => this.select(a.path));
    }
    this.measureHud();
  }
}

/** A set of thin links in one LineSegments2 buffer, coloured from end to end. */
class LinkSet {
  lines: LineSegments2;
  private mat: LineMaterial;
  private pos = new Float32Array(0);
  private col = new Float32Array(0);

  constructor(width: number, opacity: number) {
    this.mat = new LineMaterial({ vertexColors: true, linewidth: width, transparent: true, opacity, depthWrite: false });
    this.lines = new LineSegments2(new LineSegmentsGeometry(), this.mat);
    this.lines.frustumCulled = false;
  }

  /** Positions always; colours only when given (then the buffers are rebuilt). */
  write(links: LinkRef[], colors: THREE.Color[][] | null) {
    const n = links.length;
    const rebuild = colors !== null || this.pos.length !== n * 6;
    if (rebuild) this.pos = new Float32Array(n * 6);
    const pos = this.pos;
    links.forEach((l, i) => {
      const o = i * 6;
      pos[o] = l.source.x!; pos[o + 1] = l.source.y!; pos[o + 2] = l.source.z!;
      pos[o + 3] = l.target.x!; pos[o + 4] = l.target.y!; pos[o + 5] = l.target.z!;
    });
    if (rebuild) {
      if (colors) {
        this.col = new Float32Array(n * 6);
        colors.forEach(([a, b], i) => this.col.set([a.r, a.g, a.b, b.r, b.g, b.b], i * 6));
      } else if (this.col.length !== n * 6) this.col = new Float32Array(n * 6).fill(0.6);
      this.lines.geometry.dispose();
      const geo = new LineSegmentsGeometry();
      geo.setPositions(pos);
      geo.setColors(this.col);
      this.lines.geometry = geo;
    } else {
      (this.lines.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    }
  }

  setWidth(w: number) {
    this.mat.linewidth = w;
  }

  setResolution(w: number, h: number) {
    this.mat.resolution.set(w, h);
  }

  dispose() {
    this.lines.geometry.dispose();
    this.mat.dispose();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

/** Folder of a note inside its project, e.g. "issues" or "log" ("" at the project root). */
function folderOf(n: GraphNode) {
  const parts = n.id.split("/");
  const skip = n.group.includes("/") ? 2 : 1;
  return parts.slice(skip, -1).join("/");
}

/** Grey a colour out and fade it towards the background (for notes outside the selection). */
function mute(c: THREE.Color, fade: number) {
  const l = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  return c.setRGB(l, l, l).lerp(BG, fade);
}

function fmt(v: number) {
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0$/, "");
}

function fmtAge(sec: number) {
  return sec < 60 ? `${sec}s` : `${Math.round(sec / 60)}m`;
}
