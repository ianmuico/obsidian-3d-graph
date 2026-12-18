// Electric signals between notes. A signal crosses a link in a fraction of a second
// as a bright head with a comet tail that lingers and fades out after it lands; its colour shifts from the source note's colour
// to the target's. The sender flashes when it fires and the receiver flashes when the
// signal lands (a brief soft glow, the only blur in the view), and the signal may jump
// on to a neighbour.
//
// Cost is capped: heads and bursts are two fixed Points buffers, trails one fixed
// LineSegments2 buffer, all updated in place.

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { GraphNode } from "./graph-data";

export const MAX_SIGNALS = 240;
const MAX_BURSTS = 128;
/** Seconds to cross one link at speed 1. */
const CROSS_TIME = 0.3;
const BURST_TIME = 0.42;
/** Segments per comet tail: brightness falls off smoothly from head to tail. */
const SEG = 8;

export interface LinkRef {
  source: GraphNode;
  target: GraphNode;
}

interface Signal {
  link: number;
  forward: boolean;
  t: number;
  hops: number;
}

interface Burst {
  node: GraphNode;
  age: number;
  size: number;
  strength: number;
}

const pointVertex = /* glsl */ `
  uniform float uScale;
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uScale / -mv.z, 2.0, 160.0);
    gl_Position = projectionMatrix * mv;
  }
`;
/** Signal head: a bright core with a short falloff. */
const headFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float core = 1.0 - smoothstep(0.25, 0.45, d);
    float glow = exp(-d * d * 5.0) * 0.6;
    vec3 c = mix(vColor, vec3(1.0), core * 0.55);
    gl_FragColor = vec4(c * (core + glow) * vAlpha, 1.0);
  }
`;
/** Burst: a soft round glow that fades out. */
const burstFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float glow = exp(-d * d * 4.0) - 0.018;
    gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.25) * max(glow, 0.0) * vAlpha, 1.0);
  }
`;

function pointCloud(count: number, fragment: string) {
  const g = new THREE.BufferGeometry();
  const attr = (name: string, size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage));
  attr("position", 3);
  attr("aColor", 3);
  attr("aSize", 1);
  attr("aAlpha", 1);
  const m = new THREE.ShaderMaterial({
    vertexShader: pointVertex,
    fragmentShader: fragment,
    uniforms: { uScale: { value: 1000 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 6;
  return p;
}

export class Signals {
  private signals: Signal[] = [];
  private bursts: Burst[] = [];
  private links: LinkRef[] = [];
  private byNode = new Map<string, number[]>();
  private hot: number[] = [];
  private debt = 0;
  private group = new THREE.Group();
  private heads = pointCloud(MAX_SIGNALS, headFragment);
  private glows = pointCloud(MAX_BURSTS, burstFragment);
  private trails: LineSegments2;
  private trailMat: LineMaterial;
  private trailPos = new Float32Array(MAX_SIGNALS * SEG * 6);
  private trailCol = new Float32Array(MAX_SIGNALS * SEG * 6);
  /** Tail length as a share of the link (the Trail length setting). */
  private trail = 0.7;
  private headSize = 3.2;
  private ca = new THREE.Color();
  private cb = new THREE.Color();

  /** Colour of a note (its cluster colour). */
  colorOf: (n: GraphNode) => THREE.Color = () => new THREE.Color(1, 1, 1);
  /** World radius of a note, so bursts match the node size. */
  radiusOf: (n: GraphNode) => number = () => 2;
  /** Called when a node fires or receives a signal. */
  onFlash: (n: GraphNode, strength: number) => void = () => {};

  constructor(scene: THREE.Scene) {
    const geo = new LineSegmentsGeometry();
    geo.setPositions(this.trailPos);
    geo.setColors(this.trailCol);
    this.trailMat = new LineMaterial({ vertexColors: true, linewidth: 2.5, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.trails = new LineSegments2(geo, this.trailMat);
    this.trails.frustumCulled = false;
    this.trails.renderOrder = 5;
    this.group.add(this.trails, this.glows, this.heads);
    scene.add(this.group);
  }

  get active() {
    return this.signals.length > 0 || this.bursts.length > 0;
  }

  setLinks(links: LinkRef[], now: number) {
    this.links = links;
    this.byNode.clear();
    this.hot = [];
    links.forEach((l, i) => {
      for (const n of [l.source, l.target]) {
        if (!this.byNode.has(n.id)) this.byNode.set(n.id, []);
        this.byNode.get(n.id)!.push(i);
      }
      // Links touching notes changed in the last 3 days fire more often.
      if (now - Math.max(l.source.mtime, l.target.mtime) < 3 * 86_400_000) this.hot.push(i);
    });
    this.signals = [];
    this.bursts = [];
  }

  /** Canvas size and camera, for pixel sizes. */
  setViewport(width: number, height: number, pixelRatio: number, fovDeg: number) {
    const scale = (height / 2 / Math.tan(THREE.MathUtils.degToRad(fovDeg / 2))) * pixelRatio;
    this.heads.material.uniforms.uScale.value = scale;
    this.glows.material.uniforms.uScale.value = scale;
    this.trailMat.resolution.set(width * pixelRatio, height * pixelRatio);
  }

  setStyle(lineWidth: number, nodeSize: number, visible: boolean) {
    this.trailMat.linewidth = Math.max(2, lineWidth * 2.5);
    this.headSize = 2.6 + nodeSize * 1.2;
    this.group.visible = visible;
  }

  /** A node fires: it flashes and sends signals along up to `count` of its links. */
  fire(nodeId: string, count: number) {
    const ls = this.byNode.get(nodeId);
    if (!ls) return;
    const picked = new Set<number>();
    for (let k = 0; k < Math.min(count, ls.length) * 2 && picked.size < count; k++) picked.add(ls[(Math.random() * ls.length) | 0]);
    for (const i of picked) this.spawn(i, this.links[i].source.id === nodeId, 1);
  }

  update(dt: number, speed: number, density: number, trail = 0.7) {
    this.trail = Math.max(0.05, trail);
    if (density > 0 && this.links.length) {
      this.debt += dt * density * 8;
      while (this.debt >= 1) {
        this.debt -= 1;
        const fromHot = this.hot.length && Math.random() < 0.6;
        const i = fromHot ? this.hot[(Math.random() * this.hot.length) | 0] : (Math.random() * this.links.length) | 0;
        this.spawn(i, Math.random() < 0.5, Math.random() < 0.5 ? 2 : 0);
      }
    }
    const step = (dt * speed) / CROSS_TIME;
    const alive: Signal[] = [];
    for (const s of this.signals) {
      s.t += step;
      // Keep going until the trail has also reached the target.
      if (s.t < 1 + this.trail) {
        alive.push(s);
        if (s.t - step < 1 && s.t >= 1) this.land(s, alive);
        continue;
      }
    }
    this.signals = alive.slice(0, MAX_SIGNALS);
    const bursts: Burst[] = [];
    for (const b of this.bursts) {
      b.age += dt / BURST_TIME;
      if (b.age < 1) bursts.push(b);
    }
    this.bursts = bursts;
    this.write();
  }

  dispose() {
    this.heads.geometry.dispose();
    this.heads.material.dispose();
    this.glows.geometry.dispose();
    this.glows.material.dispose();
    this.trails.geometry.dispose();
    this.trailMat.dispose();
    this.group.removeFromParent();
  }

  private land(s: Signal, alive: Signal[]) {
    const l = this.links[s.link];
    const landed = s.forward ? l.target : l.source;
    this.flash(landed, 0.9);
    const next = s.hops > 0 ? this.byNode.get(landed.id) : undefined;
    if (next && next.length > 1 && alive.length < MAX_SIGNALS) {
      const i = next[(Math.random() * next.length) | 0];
      if (i !== s.link) alive.push({ link: i, forward: this.links[i].source.id === landed.id, t: 0, hops: s.hops - 1 });
    }
  }

  private spawn(link: number, forward: boolean, hops: number) {
    if (this.signals.length >= MAX_SIGNALS) return;
    this.signals.push({ link, forward, t: 0, hops });
    const l = this.links[link];
    this.flash(forward ? l.source : l.target, 1);
  }

  private flash(node: GraphNode, strength: number) {
    // One burst per node at a time: refresh it instead of stacking glows.
    const existing = this.bursts.find((b) => b.node === node);
    if (existing) {
      existing.age = Math.min(existing.age, 0.15);
      existing.strength = Math.max(existing.strength, strength);
    } else {
      if (this.bursts.length >= MAX_BURSTS) this.bursts.shift();
      this.bursts.push({ node, age: 0, size: this.radiusOf(node), strength });
    }
    this.onFlash(node, strength);
  }

  private write() {
    const hp = this.heads.geometry.attributes;
    const hPos = hp.position.array as Float32Array;
    const hCol = hp.aColor.array as Float32Array;
    const hSize = hp.aSize.array as Float32Array;
    const hAlpha = hp.aAlpha.array as Float32Array;
    const tp = this.trailPos;
    const tc = this.trailCol;
    for (let k = 0; k < MAX_SIGNALS; k++) {
      const s = this.signals[k];
      if (!s) {
        hAlpha[k] = 0;
        tp.fill(0, k * SEG * 6, (k + 1) * SEG * 6);
        tc.fill(0, k * SEG * 6, (k + 1) * SEG * 6);
        continue;
      }
      const l = this.links[s.link];
      const a = s.forward ? l.source : l.target;
      const b = s.forward ? l.target : l.source;
      const head = Math.min(1, s.t);
      const tail = Math.max(0, s.t - this.trail);
      const ca = this.colorOf(a), cb = this.colorOf(b);
      // Head: colour moves from the sender's to the receiver's, gone once it lands.
      this.ca.copy(ca).lerp(cb, head);
      lerp3(hPos, k * 3, a, b, head);
      hCol[k * 3] = this.ca.r; hCol[k * 3 + 1] = this.ca.g; hCol[k * 3 + 2] = this.ca.b;
      hSize[k] = this.headSize;
      hAlpha[k] = s.t < 1 ? 1 : 0;
      // Comet tail: SEG pieces from tail to head, brightest at the head. After the head
      // lands the tail keeps sliding in and the whole tail fades out.
      const fade = s.t < 1 ? 1 : Math.max(0, 1 - (s.t - 1) / this.trail);
      for (let j = 0; j < SEG; j++) {
        const o = (k * SEG + j) * 6;
        const u0 = j / SEG, u1 = (j + 1) / SEG;
        const p0 = tail + (head - tail) * u0, p1 = tail + (head - tail) * u1;
        lerp3(tp, o, a, b, p0);
        lerp3(tp, o + 3, a, b, p1);
        const w0 = Math.pow(u0, 1.8) * fade, w1 = Math.pow(u1, 1.8) * fade;
        this.cb.copy(ca).lerp(cb, p0);
        tc[o] = this.cb.r * w0; tc[o + 1] = this.cb.g * w0; tc[o + 2] = this.cb.b * w0;
        this.cb.copy(ca).lerp(cb, p1);
        tc[o + 3] = this.cb.r * w1; tc[o + 4] = this.cb.g * w1; tc[o + 5] = this.cb.b * w1;
      }
    }
    for (const name of ["position", "aColor", "aSize", "aAlpha"]) (hp[name] as THREE.BufferAttribute).needsUpdate = true;
    const tg = this.trails.geometry.attributes;
    (tg.instanceStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    (tg.instanceColorStart as THREE.InterleavedBufferAttribute).data.needsUpdate = true;

    const gp = this.glows.geometry.attributes;
    const gPos = gp.position.array as Float32Array;
    const gCol = gp.aColor.array as Float32Array;
    const gSize = gp.aSize.array as Float32Array;
    const gAlpha = gp.aAlpha.array as Float32Array;
    for (let k = 0; k < MAX_BURSTS; k++) {
      const b = this.bursts[k];
      if (!b) {
        gAlpha[k] = 0;
        continue;
      }
      const n = b.node;
      gPos[k * 3] = n.x!; gPos[k * 3 + 1] = n.y!; gPos[k * 3 + 2] = n.z!;
      const c = this.colorOf(n);
      gCol[k * 3] = c.r; gCol[k * 3 + 1] = c.g; gCol[k * 3 + 2] = c.b;
      // Quick swell, then fade.
      const e = 1 - (1 - b.age) * (1 - b.age);
      gSize[k] = (b.size * 2 + 5) * (1.3 + 1.5 * e);
      gAlpha[k] = 1.35 * b.strength * (1 - b.age) * (1 - b.age);
    }
    for (const name of ["position", "aColor", "aSize", "aAlpha"]) (gp[name] as THREE.BufferAttribute).needsUpdate = true;
  }
}

function lerp3(out: Float32Array, o: number, a: GraphNode, b: GraphNode, t: number) {
  out[o] = a.x! + (b.x! - a.x!) * t;
  out[o + 1] = a.y! + (b.y! - a.y!) * t;
  out[o + 2] = a.z! + (b.z! - a.z!) * t;
}
