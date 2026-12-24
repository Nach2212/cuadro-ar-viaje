import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Figuras 3D del viaje, modeladas a partir del mismo dibujo del cuadro.
 * - Todas comparten UN shader: acuarela suave + contorno de tinta (sin texturas, muy liviano).
 * - uRise 0→1 las "infla" desde el dibujo plano hasta su volumen completo.
 * - Dos deformaciones por figura (cola, cabeza, alas) resueltas en la GPU.
 */
const loader = new GLTFLoader();
const cache = new Map();

export function loadGeometry(name) {
  if (!cache.has(name)) {
    cache.set(
      name,
      loader.loadAsync(`./models/${name}.glb?v=14`).then((gltf) => {
        let mesh = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((o) => { if (o.isMesh) mesh = o; });
        mesh.geometry.userData.unit = mesh.matrixWorld.elements[0];
        return mesh.geometry;
      }).catch((err) => { cache.delete(name); throw err; })
    );
  }
  return cache.get(name);
}

// Luz de la habitación (se estima con la cámara para que las figuras calcen con el papel real)
export const roomTint = { value: new THREE.Color(1, 1, 1) };

const VERT = /* glsl */ `
  attribute vec4 color;
  uniform float uUnit, uRise, uOutline, uTime;
  uniform vec4 uWarpA, uWarpB;   // xy pivote, z radio, w ángulo
  uniform vec2 uSwayAt;          // y base, intensidad
  varying vec3 vColor; varying vec3 vN; varying vec3 vObj;
  void warp(inout vec3 p, vec4 w) {
    if (w.z <= 0.0) return;
    vec2 d = p.xy - w.xy;
    float k = 1.0 - smoothstep(w.z * 0.55, w.z, length(d));
    float a = w.w * k, c = cos(a), s = sin(a);
    p.xy = w.xy + mat2(c, s, -s, c) * d;
  }
  void main() {
    vec3 p = position * uUnit;
    vec3 n = normalize(normal);
    vObj = p;
    p += n * uOutline * color.a;
    warp(p, uWarpA); warp(p, uWarpB);
    float h = max(0.0, p.y - uSwayAt.x);
    p.x += uSwayAt.y * h * h;
    p.z *= mix(0.02, 1.0, uRise);
    vN = normalize(mat3(modelMatrix) * n);
    vColor = color.rgb;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  precision mediump float;
  uniform vec3 uTint, uInk, uGlow; uniform float uIsInk, uAlpha, uFlat;
  varying vec3 vColor; varying vec3 vN; varying vec3 vObj;
  float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
  float noise(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z); }
  void main() {
    if (uIsInk > 0.5) { gl_FragColor = vec4(uInk * uTint, uAlpha); return; }
    vec3 n = normalize(vN);
    float l = dot(n, normalize(vec3(-0.45, 0.75, 0.62))) * 0.5 + 0.5;
    float g = noise(vObj * 90.0) * 0.6 + noise(vObj * 260.0) * 0.4;      // granulado de acuarela
    float band = smoothstep(0.18, 0.78, l + (g - 0.5) * 0.10);
    vec3 shade = mix(vec3(0.66, 0.70, 0.80), vec3(1.04, 1.02, 0.98), band); // sombra azulada, luz cálida
    vec3 c = vColor * mix(shade, vec3(1.0), uFlat);
    c *= 0.965 + 0.07 * g;
    c += uGlow * (0.35 + 0.65 * band);
    gl_FragColor = vec4(c * uTint, uAlpha);
  }`;

export class Figure extends THREE.Group {
  /** opts: outline (en unidades del cuadro), sway, warpA, warpB */
  constructor(name, opts = {}) {
    super();
    this.name = name;
    this.u = {
      uUnit: { value: 1 }, uRise: { value: 1 }, uTime: { value: 0 },
      uWarpA: { value: new THREE.Vector4() }, uWarpB: { value: new THREE.Vector4() },
      uSwayAt: { value: new THREE.Vector2() },
      uTint: roomTint, uInk: { value: new THREE.Color(0.13, 0.125, 0.12) },
      uGlow: { value: new THREE.Color(0, 0, 0) }, uAlpha: { value: 1 }, uFlat: { value: 0 }
    };
    const mk = (ink) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, side: ink ? THREE.BackSide : THREE.FrontSide,
      uniforms: { ...this.u, uIsInk: { value: ink ? 1 : 0 }, uOutline: { value: ink ? (opts.outline ?? 0.0011) : 0 } },
      transparent: false
    });
    this.fill = mk(false);
    this.ink = mk(true);
    this.ready = loadGeometry(name).then((geo) => {
      this.u.uUnit.value = geo.userData.unit;
      const a = new THREE.Mesh(geo, this.fill), b = new THREE.Mesh(geo, this.ink);
      a.frustumCulled = b.frustumCulled = false;
      this.add(b, a);
      return this;
    });
  }
  set rise(v) { this.u.uRise.value = v; }
  set alpha(v) {
    this.u.uAlpha.value = v;
    const t = v < 0.999;
    if (this.fill.transparent !== t) { this.fill.transparent = this.ink.transparent = t; this.fill.needsUpdate = this.ink.needsUpdate = true; }
    this.visible = v > 0.004;
  }
  dispose() { this.fill.dispose(); this.ink.dispose(); }
}
