// Soft glow around every note: one additive point per note, coloured like the note.
// Subtle at rest; the renderer raises a note's glow when it sends or receives a signal.
// One fixed buffer, updated in place.

import * as THREE from "three";

const vertex = /* glsl */ `
  uniform float uScale;
  uniform float uNear;
  uniform float uFar;
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // Same depth fade as the scene fog, so the far side's glow fades with its notes.
    float fade = 1.0 - smoothstep(uNear, uFar, -mv.z);
    // Notes on the brain's outline are seen edge-on and overlap; soften their glow there so
    // the outline never turns into a bright rim.
    vec3 world = (modelMatrix * vec4(position, 1.0)).xyz;
    float facing = abs(dot(normalize(world), normalize(cameraPosition - world)));
    vColor = aColor;
    vAlpha = aAlpha * fade * mix(0.12, 1.0, smoothstep(0.15, 0.7, facing));
    gl_PointSize = clamp(aSize * uScale / -mv.z, 0.0, 220.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const fragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0 || vAlpha < 0.003) discard;
    float g = exp(-d * d * 3.2) - 0.04;
    gl_FragColor = vec4(vColor * max(g, 0.0) * vAlpha, 1.0);
  }
`;

export class NodeGlow {
  readonly points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;
  private capacity = 0;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: { uScale: { value: 1000 }, uNear: { value: 0 }, uFar: { value: 1e6 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    this.ensure(64);
  }

  ensure(count: number) {
    if (count <= this.capacity) return;
    this.capacity = Math.ceil(count * 1.2) + 16;
    const attr = (name: string, size: number) =>
      this.geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(this.capacity * size), size).setUsage(THREE.DynamicDrawUsage));
    attr("position", 3);
    attr("aColor", 3);
    attr("aSize", 1);
    attr("aAlpha", 1);
  }

  setCount(count: number) {
    this.ensure(count);
    this.geo.setDrawRange(0, count);
  }

  set(i: number, x: number, y: number, z: number, c: THREE.Color, size: number, alpha: number) {
    const a = this.geo.attributes;
    const pos = a.position.array as Float32Array;
    const col = a.aColor.array as Float32Array;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    (a.aSize.array as Float32Array)[i] = size;
    (a.aAlpha.array as Float32Array)[i] = alpha;
  }

  setPosition(i: number, x: number, y: number, z: number) {
    const pos = this.geo.attributes.position.array as Float32Array;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
  }

  commit() {
    for (const name of ["position", "aColor", "aSize", "aAlpha"]) (this.geo.attributes[name] as THREE.BufferAttribute).needsUpdate = true;
  }

  setScale(scale: number) {
    this.mat.uniforms.uScale.value = scale;
  }

  setFade(near: number, far: number) {
    this.mat.uniforms.uNear.value = near;
    this.mat.uniforms.uFar.value = far;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.points.removeFromParent();
  }
}
