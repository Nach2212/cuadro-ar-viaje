import * as THREE from "three";
import { Figure, loadGeometry, roomTint } from "./figures.js?v=14";

/**
 * El cuadro que despierta.
 * Todo lo que se ve es función de UN tiempo (tau, en segundos): la tinta que se traza, la acuarela que florece,
 * las figuras que se inflan, las fotos y el avión. Por eso se puede pausar, saltar o repetir sin desincronizarse.
 */
const PX = 1152; // el arte se midió sobre 1152 x 864
export const ax = (x) => (x - 576) / PX;
export const ay = (y) => (432 - y) / PX;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };
const easeOut = (v) => 1 - Math.pow(1 - clamp01(v), 3);
const backOut = (v) => { v = clamp01(v); const c = 1.35; return 1 + (c + 1) * Math.pow(v - 1, 3) + c * Math.pow(v - 1, 2); };
const lerp = (a, b, t) => a + (b - a) * t;

export const T_INTRO = 4.0;
const T_DRAW = 3.8;      // la línea recorre el lugar
const T_WAKE = 4.6;      // color y volumen listos: entran las fotos
const T_PHOTO = 3.1;     // cada foto
const T_REST = 0.9;
const T_FINALE = 5.2;

const STOP_X = { bogota: 105, mexico: 300, hollywood: 480, tokio: 712, rio: 985 };
const ORDER = ["bogota", "mexico", "hollywood", "tokio", "rio"];

// Dónde se acomodan las fotos: el papel en blanco de arriba y de abajo
const SLOTS = {
  bogota: [[-0.43, 0.295], [-0.405, -0.225], [-0.345, 0.165], [-0.33, -0.32], [-0.33, 0.315], [-0.45, 0.14]],
  mexico: [[-0.225, 0.3], [-0.215, -0.24], [-0.17, 0.165], [-0.12, -0.32], [-0.255, 0.15], [-0.225, -0.335]],
  hollywood: [[-0.075, 0.28], [-0.05, -0.225], [-0.012, 0.155], [0.04, -0.31], [0.03, 0.3], [-0.02, -0.33]],
  tokio: [[0.105, 0.31], [0.115, -0.215], [0.098, 0.185], [0.222, -0.29], [0.222, 0.27], [0.03, 0.3]],
  rio: [[0.33, 0.285], [0.318, -0.235], [0.435, 0.285], [0.22, -0.2], [0.225, 0.33], [0.33, -0.34]]
};

// Ruta del avión sobre el cuadro, un tramo por lugar
const ROUTES = [
  [[24, 452], [52, 385], [112, 352], [172, 362], [218, 398]],
  [[218, 398], [250, 392], [310, 384], [372, 392], [402, 408]],
  [[402, 408], [440, 412], [495, 402], [550, 398], [592, 404]],
  [[592, 404], [640, 362], [706, 328], [778, 356], [842, 398]],
  [[842, 398], [900, 392], [960, 378], [1010, 372], [1040, 376]],
  [[1040, 376], [1060, 335], [950, 340], [850, 400], [800, 414], [836, 390], [862, 350], [864, 318], [848, 297], [834, 304], [838, 319], [862, 323], [896, 314], [932, 293], [1004, 264]]
].map((pts) => new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(ax(x), ay(y), 0)), false, "centripetal"));

const PAPER_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D tArt, tInk, tTime;
  uniform float uP, uQ, uAlpha, uTime, uFeather;
  uniform float uRise[6];
  uniform vec3 uTL, uTR, uBL, uBR;
  varying vec2 vUv;
  float riseAt(float r) { int i = int(clamp(floor(r + 0.5), 0.0, 5.0));
    if (i == 0) return uRise[0]; if (i == 1) return uRise[1]; if (i == 2) return uRise[2];
    if (i == 3) return uRise[3]; if (i == 4) return uRise[4]; return uRise[5]; }
  void main() {
    vec3 tt = texture2D(tTime, vUv).rgb;           // r: orden del trazo, g: lugar, b: orden del color
    vec3 k = texture2D(tInk, vUv).rgb;             // r: tinta, g: dibujo que pasa a 3D, b: silueta suave
    float region = tt.g * 255.0 / 40.0;
    float tw = tt.b * 6.0;
    float ri = riseAt(region), rw = riseAt(floor(tw));

    vec2 bay = (vUv - vec2(0.80, 0.405)) / vec2(0.10, 0.055);
    float water = (1.0 - smoothstep(0.5, 1.2, length(bay))) * uRise[4];
    vec2 ruv = vUv + water * vec2(sin(vUv.y * 420.0 + uTime * 1.7), cos(vUv.x * 260.0 + uTime * 1.3)) * 0.0011;
    vec3 wash = texture2D(tArt, ruv).rgb;
    vec3 paper = texture2D(tArt, vec2(vUv.x, 0.76 + 0.22 * abs(fract(vUv.y * 2.0) * 2.0 - 1.0))).rgb;

    float m = smoothstep(0.0, 0.17, uQ - tw);
    float edge = 4.0 * m * (1.0 - m);
    vec3 col = mix(paper, wash, m);
    col *= 1.0 - edge * 0.10 * (1.0 - min(min(wash.r, wash.g), wash.b));

    float body = smoothstep(0.55, 0.85, k.b) * rw;
    col = mix(col, paper * 0.95, body);
    float sh = texture2D(tInk, vUv + vec2(-0.0075, 0.0095) * rw).b;
    col *= 1.0 - 0.34 * sh * rw;

    float T = region + tt.r;
    float drawn = 1.0 - smoothstep(uP - 0.035, uP, T);
    float tip = smoothstep(uP - 0.10, uP - 0.02, T) * drawn * step(0.001, uP) * step(uP, 6.0);
    float ink = max(0.0, k.r * 1.07 - 0.07) * drawn * (1.0 - k.g * smoothstep(0.0, 0.10, ri));
    col *= 1.0 - ink;
    col = mix(col, vec3(0.80, 0.55, 0.26), k.r * tip * 0.55);

    vec3 tint = mix(mix(uBL, uBR, vUv.x), mix(uTL, uTR, vUv.x), vUv.y);
    vec2 e = min(vUv, 1.0 - vUv);
    float a = uAlpha * mix(1.0, smoothstep(0.003, 0.016, min(e.x, e.y)), uFeather);
    gl_FragColor = vec4(col * tint, a);
  }`;

const PHOTO_FRAG = /* glsl */ `
  precision mediump float;
  uniform sampler2D map; uniform float uMapAspect, uAspect, uBorder, uReady, uAlpha, uPlay; uniform vec3 uTint;
  varying vec2 vUv;
  void main() {
    vec2 b = vec2(uBorder / uAspect, uBorder);
    vec2 q = (vUv - b) / (1.0 - 2.0 * b);
    vec3 paper = vec3(0.992, 0.984, 0.965);
    vec3 col = paper;
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
      vec2 s = uMapAspect > uAspect ? vec2(uAspect / uMapAspect, 1.0) : vec2(1.0, uMapAspect / uAspect);
      vec3 im = texture2D(map, (q - 0.5) * s + 0.5).rgb;
      col = mix(vec3(0.90, 0.88, 0.84), im, uReady);
      if (uPlay > 0.5) {
        vec2 c = (vUv - 0.5) * vec2(uAspect, 1.0); float r = length(c);
        col = mix(col, vec3(0.99), 0.92 * (1.0 - smoothstep(0.125, 0.135, r)));
        float tri = max(-c.x - 0.035, max(c.x * 0.5 + c.y * 0.866, c.x * 0.5 - c.y * 0.866) - 0.034);
        col = mix(col, vec3(0.13), 1.0 - smoothstep(0.0, 0.006, tri));
      }
    }
    gl_FragColor = vec4(col * uTint, uAlpha);
  }`;

const UV_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const texLoader = new THREE.TextureLoader();
const texCache = new Map();
function sharedTex(url, mips = true) {
  if (!texCache.has(url)) {
    const p = texLoader.loadAsync(url).then((t) => {
      t.generateMipmaps = mips;
      t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      t.anisotropy = mips ? 4 : 1;
      return t;
    }).catch((e) => { texCache.delete(url); throw e; });
    texCache.set(url, p);
  }
  return texCache.get(url);
}

export function preloadDiorama() {
  const names = ["tucan", "cafe", "piramide", "sol", "hollywood", "palmera", "torii", "shiba", "fuji", "rio", "avion"];
  return Promise.all([
    sharedTex("./assets/acuarela.jpg"), sharedTex("./assets/tinta.webp"), sharedTex("./assets/tiempo.png", false), sharedTex("./assets/hoja.png"),
    ...names.map(loadGeometry)
  ]);
}

const local = (o, x, y) => [(x - o[0]) / PX, (o[1] - y) / PX];

export class Diorama {
  constructor({ journeyData, getPhotos, thumbSrc, camera = false, anisotropy = 4 }) {
    this.data = journeyData;
    this.getPhotos = getPhotos;
    this.thumbSrc = thumbSrc;
    this.isCamera = camera;
    this.group = new THREE.Group();
    this.clickables = [];
    this.cards = [];
    this.time = 0;
    this.tau = 0;
    this.anisotropy = anisotropy;
    this.disposed = false;
    this.activeCard = null;
    this.cardScale = camera ? 1.3 : 1;
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
  }

  async build() {
    const [art, ink, time, leaf] = await preloadDiorama();
    if (this.disposed) return this;
    const one = () => ({ value: new THREE.Color(1, 1, 1) });
    this.pu = {
      tArt: { value: art }, tInk: { value: ink }, tTime: { value: time },
      uP: { value: 6.2 }, uQ: { value: 6.3 }, uAlpha: { value: this.isCamera ? 0 : 1 }, uTime: { value: 0 },
      uFeather: { value: this.isCamera ? 1 : 0 }, uRise: { value: [0, 0, 0, 0, 0, 0] },
      uTL: one(), uTR: one(), uBL: one(), uBR: one()
    };
    this.paper = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 0.75),
      new THREE.ShaderMaterial({ vertexShader: UV_VERT, fragmentShader: PAPER_FRAG, uniforms: this.pu, transparent: this.isCamera })
    );
    this.paper.renderOrder = -10;
    this.group.add(this.paper);

    this._buildFigures();
    this._buildLife(leaf);
    this._buildPlane();
    this.setPhotos();
    await Promise.all(Object.values(this.figs).map((f) => f.ready));
    this.seek(0);
    return this;
  }

  /* ---------- figuras ---------- */
  _buildFigures() {
    const F = (name, o, region, opts) => {
      const f = new Figure(name, opts);
      f.position.set(ax(o[0]), ay(o[1]), 0.0025);
      f.userData = { o, region, base: f.position.clone() };
      this.group.add(f);
      return f;
    };
    this.figs = {
      sol: F("sol", [338, 437], 1, { outline: 0 }),
      fuji: F("fuji", [702, 452], 3),
      tucan: F("tucan", [100, 505], 0),
      cafe: F("cafe", [143.5, 512], 0),
      piramide: F("piramide", [300, 524], 1, { outline: 0.0009 }),
      hollywood: F("hollywood", [480, 529], 2),
      palmera: F("palmera", [550, 530], 2, { outline: 0.0009 }),
      torii: F("torii", [667, 539], 3),
      shiba: F("shiba", [770, 546], 3),
      rio: F("rio", [985, 560], 4)
    };
    this.figs.sol.u.uFlat.value = 0.5;

    // Zonas de toque grandes e invisibles, una por lugar
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitMat = hitMat;
    ORDER.forEach((id, i) => {
      const w = [0.17, 0.18, 0.18, 0.22, 0.27][i];
      const hit = new THREE.Mesh(new THREE.BoxGeometry(w, 0.17, 0.05), hitMat);
      hit.position.set(ax(STOP_X[id]), ay(470), 0.03);
      hit.userData = { action: "selectStop", stopId: id };
      this.group.add(hit);
      this.clickables.push(hit);
    });
  }

  /* ---------- vapor, hojas, pájaros ---------- */
  _buildLife(leafTex) {
    this.inkColor = new THREE.Color(0.2, 0.19, 0.18);
    // Vapor del café: tres hilos de tinta que suben ondulando
    this.steamU = { uTime: { value: 0 }, uA: { value: 0 }, uTint: roomTint };
    const steamMat = new THREE.ShaderMaterial({
      uniforms: this.steamU, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `attribute float aSeed; uniform float uTime; varying float vH; varying float vX;
        void main(){ vH = uv.y; vX = uv.x * 2.0 - 1.0; vec3 p = position; float t = uTime * 1.5 + aSeed * 2.1;
          p.x += (sin(uv.y * 7.0 - t * 2.0 + aSeed) * 0.0034 + sin(uv.y * 3.0 - t) * 0.003) * (0.25 + uv.y);
          p.z += uv.y * 0.012; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `precision mediump float; uniform float uA; uniform vec3 uTint; varying float vH; varying float vX;
        void main(){ float a = smoothstep(0.0, 0.12, vH) * (1.0 - smoothstep(0.45, 1.0, vH)); a *= 1.0 - smoothstep(0.55, 1.0, abs(vX));
          gl_FragColor = vec4(vec3(0.24, 0.23, 0.23) * uTint, a * 0.75 * uA); }`
    });
    [[134, 0], [143, 1], [152, 2]].forEach(([x, s]) => {
      const g = new THREE.PlaneGeometry(0.0019, 0.062 - s * 0.006, 1, 22);
      g.translate(0, 0.031, 0);
      g.setAttribute("aSeed", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(s), 1));
      const m = new THREE.Mesh(g, steamMat);
      m.position.set(ax(x), ay(474), 0.012);
      m.renderOrder = 4;
      this.group.add(m);
    });

    // Hojas de momiji recortadas del mismo cuadro
    this.leafMat = new THREE.MeshBasicMaterial({ map: leafTex, transparent: true, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.02 });
    this.leafMat.toneMapped = false;
    const lg = new THREE.PlaneGeometry(0.032, 0.032);
    this.leaves = [];
    const seeds = [[786, 378], [796, 460], [600, 506], [742, 372], [820, 392], [640, 392], [700, 350], [760, 430], [845, 410]];
    seeds.forEach(([x, y], i) => {
      const m = new THREE.Mesh(lg, this.leafMat);
      m.scale.setScalar(0.62 + 0.34 * ((i * 0.37) % 1));
      m.renderOrder = 6;
      this.group.add(m);
      this.leaves.push({ m, x: ax(x), y: ay(y), z: 0.02 + 0.055 * ((i * 0.61) % 1), p: (i * 0.173) % 1, s: 0.045 + 0.02 * ((i * 0.43) % 1), a: i * 1.7 });
    });

    // Tres pájaros sobre la bahía de Río
    const wing = new THREE.BufferGeometry();
    wing.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0.006, 0.0032, 0, 0.0125, 0.0005, 0, 0.006, 0.0018, 0], 3));
    wing.setIndex([0, 1, 3, 1, 2, 3]);
    this.birdMat = new THREE.MeshBasicMaterial({ color: this.inkColor, side: THREE.DoubleSide, transparent: true });
    this.birds = [0, 1, 2].map((i) => {
      const g = new THREE.Group();
      const r = new THREE.Mesh(wing, this.birdMat), l = new THREE.Mesh(wing, this.birdMat);
      l.rotation.y = Math.PI;
      g.add(r, l);
      this.group.add(g);
      return { g, r, l, i };
    });
  }

  /* ---------- avión ---------- */
  _buildPlane() {
    this.plane = new THREE.Group();
    this.planeBody = new Figure("avion", { outline: 0.0011 });
    this.planeBody.rotation.set(0.62, -0.18, 0);
    this.plane.add(this.planeBody);
    this.group.add(this.plane);
    this.figs.avion = this.planeBody;

    const n = 26;
    this.trailN = n;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const k = new Float32Array(n);
    for (let i = 0; i < n; i++) k[i] = 1 - i / n;
    g.setAttribute("aK", new THREE.BufferAttribute(k, 1));
    this.trailU = { uA: { value: 0 }, uPx: { value: 4 } };
    this.trail = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.trailU, transparent: true, depthWrite: false,
      vertexShader: `attribute float aK; varying float vK; uniform float uPx; void main(){ vK = aK; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uPx * (0.55 + 0.45 * aK); }`,
      fragmentShader: `precision mediump float; varying float vK; uniform float uA; void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(0.66, 0.29, 0.23, vK * uA * (1.0 - smoothstep(0.36, 0.5, d))); }`
    }));
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 7;
    this.group.add(this.trail);

    const hit = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.12, 0.05), this.hitMat);
    hit.position.set(ax(1000), ay(262), 0.05);
    hit.userData = { action: "openLetter" };
    this.group.add(hit);
    this.letterHit = hit;
    this.clickables.push(hit);
  }

  /** Posición del avión para un avance de tinta P (0..6) */
  _planeAt(P, out) {
    const i = Math.min(5, Math.floor(P));
    ROUTES[i].getPoint(clamp01(P - i), out);
    const u = P - i;
    out.z = 0.085 + 0.035 * Math.sin(Math.PI * u) - (i === 5 ? 0.075 * smooth((u - 0.72) / 0.28) : 0);
    return out;
  }

  /* ---------- fotos ---------- */
  setPhotos() {
    this.cards.forEach((c) => this._disposeCard(c));
    this.cards = [];
    this.stops = [];
    let t = T_INTRO;
    ORDER.forEach((id, si) => {
      const stop = this.data.stops.find((s) => s.id === id);
      const all = this.getPhotos(id);
      const own = all.map((p, index) => ({ p, index })).filter((x) => x.p.user).slice(-3);
      const base = all.map((p, index) => ({ p, index })).filter((x) => !x.p.user);
      const list = [...base, ...own].slice(0, 6 + (id === "tokio" ? 0 : 0));
      const st = { id, stop, start: t, wake: t + T_WAKE, cards: [] };
      list.forEach(({ p, index }, i) => {
        const card = this._makeCard(p, id, index, si, i, st.wake + i * T_PHOTO);
        st.cards.push(card);
        this.cards.push(card);
      });
      st.end = st.wake + list.length * T_PHOTO + T_REST;
      t = st.end;
      this.stops.push(st);
    });
    this.finale = t;
    this.duration = t + T_FINALE;
  }

  _makeCard(p, stopId, index, si, i, t0) {
    const aspect = p.aspect || 1.5;
    const A = 0.0094;
    const w = Math.sqrt(A * aspect), h = Math.sqrt(A / aspect);
    const u = {
      map: { value: null }, uMapAspect: { value: aspect }, uAspect: { value: aspect }, uBorder: { value: 0.035 },
      uReady: { value: 0 }, uAlpha: { value: 1 }, uPlay: { value: p.type === "video" ? 1 : 0 }, uTint: { value: new THREE.Color(1, 1, 1) }
    };
    const g = new THREE.Group();
    const mat = new THREE.ShaderMaterial({ vertexShader: UV_VERT, fragmentShader: PHOTO_FRAG, uniforms: u, transparent: true });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.renderOrder = 11;
    mesh.userData = { action: "openPhoto", stopId, photoIndex: index };
    const shMat = new THREE.MeshBasicMaterial({ map: this._shadowTex(), transparent: true, depthWrite: false, opacity: 0.5 });
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.24, h * 1.24), shMat);
    shadow.position.set(0.003, -0.005, -0.004);
    shadow.renderOrder = 10;
    g.add(shadow, mesh);
    this.group.add(g);
    this.clickables.push(mesh);
    const s = SLOTS[stopId][i % SLOTS[stopId].length];
    const card = { p, g, mesh, shadow, mat, shMat, u, w, h, aspect, t0, si, i, slot: s, tilt: ((i * 37 + si * 53) % 11 - 5) * 0.011, phase: si * 1.3 + i * 0.9, hiState: 0 };
    this._loadCard(card, this.thumbSrc(p), false);
    return card;
  }

  _shadowTex() {
    if (this.shTex) return this.shTex;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const x = c.getContext("2d");
    x.filter = "none";
    const im = x.createImageData(64, 64);
    for (let j = 0; j < 64; j++) for (let i = 0; i < 64; i++) {
      const dx = Math.max(0, Math.abs(i - 31.5) - 20) / 11.5, dy = Math.max(0, Math.abs(j - 31.5) - 20) / 11.5;
      const a = Math.pow(1 - Math.min(1, Math.hypot(dx, dy)), 2);
      const k = (j * 64 + i) * 4;
      im.data[k] = 28; im.data[k + 1] = 24; im.data[k + 2] = 20; im.data[k + 3] = a * 255;
    }
    x.putImageData(im, 0, 0);
    this.shTex = new THREE.CanvasTexture(c);
    return this.shTex;
  }

  _loadCard(card, src, hi) {
    if (!src) return;
    texLoader.load(src, (t) => {
      if (this.disposed || (hi && card.hiState !== 1)) { t.dispose(); return; }
      t.anisotropy = this.anisotropy;
      const img = t.image;
      card.u.uMapAspect.value = img.width / img.height;
      if (hi) { card.hiTex = t; card.hiState = 2; if (!card.video) card.u.map.value = t; } else { card.loTex = t; if (!card.hiTex) card.u.map.value = t; }
      card.u.uReady.value = 1;
    }, undefined, () => { if (hi) card.hiState = 0; });
  }

  /** La foto que está al frente se ve en alta (y los videos se mueven); al guardarse vuelve a la miniatura. */
  _setActiveCard(card) {
    if (this.activeCard === card) return;
    const old = this.activeCard;
    this.activeCard = card;
    if (old) {
      old.u.map.value = old.loTex || null;
      old.hiTex?.dispose(); old.hiTex = null; old.hiState = 0;
      if (old.video) { old.video.pause(); old.video.removeAttribute("src"); old.video.load(); old.videoTex.dispose(); old.video = old.videoTex = null; old.u.uPlay.value = 1; }
      if (old.loTex) old.u.uMapAspect.value = old.loTex.image.width / old.loTex.image.height;
    }
    if (!card) return;
    if (card.p.type === "video" && card.p.clip) {
      const v = document.createElement("video");
      v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
      v.src = card.p.clip;
      card.video = v;
      card.videoTex = new THREE.VideoTexture(v);
      v.addEventListener("playing", () => {
        if (this.activeCard !== card || !card.videoTex) return;
        card.u.map.value = card.videoTex; card.u.uMapAspect.value = v.videoWidth / v.videoHeight; card.u.uPlay.value = 0;
      });
      v.play().catch(() => {});
    } else if (card.p.type !== "video") {
      card.hiState = 1;
      this._loadCard(card, card.p.src, true);
    }
  }

  _disposeCard(c) {
    if (this.activeCard === c) this._setActiveCard(null);
    this.group.remove(c.g);
    this.clickables = this.clickables.filter((m) => m !== c.mesh);
    c.loTex?.dispose(); c.mat.dispose(); c.shMat.dispose(); c.mesh.geometry.dispose(); c.shadow.geometry.dispose();
  }

  /* ---------- tiempo ---------- */
  stopAt(tau) {
    if (tau < T_INTRO) return -1;
    for (let i = 0; i < this.stops.length; i++) if (tau < this.stops[i].end) return i;
    return 5;
  }
  get finished() { return this.tau >= this.duration; }

  seek(tau) { this.tau = Math.max(0, Math.min(this.duration, tau)); }
  next() { const i = this.stopAt(this.tau); this.seek(i < 0 ? this.stops[0].start : i < 4 ? this.stops[i + 1].start : i === 4 ? this.finale : this.duration); }
  prev() { const i = this.stopAt(this.tau); const s = this.stops[Math.min(4, Math.max(0, i))]; this.seek(i >= 5 ? this.stops[4].start : this.tau - s.start > 3 || i <= 0 ? s.start : this.stops[i - 1].start); }

  /** Centro x del lugar que se está contando (null si no hay uno) */
  get activeX() { const i = this.stopAt(this.tau); return i >= 0 && i < 5 && this.tau < this.finale ? ax(STOP_X[ORDER[i]]) : null; }

  /** Qué encuadrar en la vista sin cámara: centro y tamaño visible */
  focus(out) {
    const i = this.stopAt(this.tau);
    if (i < 0 || i > 4 || this.tau >= this.finale) { out.x = 0; out.y = 0.0; out.w = 1.13; out.h = 0.88; return out; }
    const st = this.stops[i];
    // Primero de cerca, para ver cómo se dibuja; después se abre para dejar espacio a las fotos
    const open = smooth((this.tau - st.wake + 0.7) / 0.9), near = [0.33, 0.31, 0.33, 0.42, 0.46][i];
    out.x = Math.max(-0.29 - 0.05 * (1 - open), Math.min(0.29 + 0.03 * (1 - open), ax(STOP_X[st.id])));
    out.y = lerp(-0.005, 0.1, open); out.w = lerp(near, i === 4 ? 0.52 : 0.47, open); out.h = lerp(0.3, 0.7, open);
    return out;
  }

  update(dt, playing) {
    if (!this.pu || this.disposed) return;
    this.time += dt;
    if (playing) this.seek(this.tau + dt);
    const tau = this.tau, T = this.time;

    // 1. Tinta y color
    let P, Q;
    if (tau < T_INTRO) {
      const u = smooth((tau - 0.7) / (T_INTRO - 1.0));
      P = 6.2 * (1 - u); Q = 6.3 * (1 - smooth((tau - 0.5) / (T_INTRO - 1.4)));
    } else { P = 0; Q = 0; }
    const rise = this.pu.uRise.value;
    for (let i = 0; i < 5; i++) {
      const s = this.stops[i], a = tau - s.start;
      if (tau >= T_INTRO) {
        P = Math.max(P, i * (a > 0 ? 1 : 0) + clamp01(a / T_DRAW) * (a > 0 ? 1 : 0));
        if (a > 1.5) Q = Math.max(Q, i + smooth((a - 1.5) / 3.2) * 1.02);
      }
      rise[i] = tau >= T_INTRO ? clamp01((a - 2.9) / 1.5) : 0;
    }
    const f = tau - this.finale;
    let planeP = P;
    if (f > 0) {
      planeP = 5 + clamp01(f / 4.2);
      const u = clamp01((f / 4.2 - 0.27) / 0.73);
      P = 5 + u * 1.2; Q = 5 + smooth((f - 2.6) / 2) * 1.3;
      rise[5] = smooth((f - 3.3) / 0.8);
    } else rise[5] = 0;
    this.pu.uP.value = P; this.pu.uQ.value = Q; this.pu.uTime.value = T;
    if (this.isCamera) this.pu.uAlpha.value = smooth(tau / 0.6);

    // 2. Figuras
    for (const [name, fig] of Object.entries(this.figs)) {
      if (name === "avion") continue;
      const r = rise[fig.userData.region];
      fig.alpha = smooth(r / 0.22);
      fig.rise = Math.max(0.02, backOut((r - 0.12) / 0.88)) * 1.25;
      fig.u.uFlat.value = name === "sol" ? 0.5 : 1 - smooth(r * 1.6);
      fig.scale.setScalar(1 + 0.05 * Math.sin(Math.PI * clamp01(r)));
    }
    this._animateLife(T, rise);

    // 3. Fotos
    let active = null;
    const cs = this.cardScale;
    for (const c of this.cards) {
      const a = tau - c.t0;
      const vis = a > 0 && tau >= T_INTRO;
      c.g.visible = vis;
      if (!vis) continue;
      const into = easeOut(a / 0.75), out = smooth((a - T_PHOTO + 0.35) / 0.75);
      const land = c.aspect >= 1;
      let HW = (land ? 0.35 : 0.165 + 0.05 * c.aspect) * cs;
      if (this.viewX && this.isCamera) { c.vw = lerp(c.vw ?? HW, Math.min(HW, (this.viewX[1] - this.viewX[0]) * 0.9), 0.12); HW = c.vw; }
      const k = HW / c.w;
      const HH = c.h * k;
      const lim = Math.max(0, (this.isCamera ? 0.52 : 0.46) - HW / 2);
      const sx = ax(STOP_X[ORDER[c.si]]);
      const hx = this.isCamera ? Math.max(-lim, Math.min(lim, sx)) : Math.max(-0.29, Math.min(0.29, sx));
      if (this.viewX && this.isCamera) { // la foto del frente nunca queda fuera de la pantalla
        const [lo, hi] = this.viewX, a0 = lo + HW / 2 + 0.01, a1 = hi - HW / 2 - 0.01;
        c.vx = lerp(c.vx ?? hx, a0 < a1 ? Math.max(a0, Math.min(a1, hx)) : (lo + hi) / 2, 0.12);
      }
      const hxx = this.viewX && this.isCamera ? c.vx : hx;
      const hy = 0.085 + HH / 2, hz = this.isCamera ? 0.2 : 0.17;
      const px = lerp(lerp(sx, hxx, into), c.slot[0], out), py = lerp(lerp(ay(470), hy, into), c.slot[1] + Math.sin(T * 0.9 + c.phase) * 0.0016, out);
      const pz = lerp(lerp(0.03, hz, into), 0.016 + (c.i % 3) * 0.003, out) + 0.05 * Math.sin(Math.PI * out);
      c.g.position.set(px, py, pz);
      const pop = c.pop || 0;
      c.g.scale.setScalar(lerp(lerp(0.05, k, into), 1, out) * (1 + pop));
      c.g.rotation.set(0, (1 - into) * 0.9 + Math.sin(T * 0.7 + c.phase) * 0.035 * (1 - out), lerp((1 - into) * -0.25, c.tilt, out));
      c.mesh.renderOrder = out < 0.98 ? 21 : 11; c.shadow.renderOrder = out < 0.98 ? 20 : 10;
      c.shMat.opacity = lerp(0.5, 0.42, out);
      if (a < T_PHOTO + 0.1) active = c;
      else if (a < T_PHOTO + 0.6 && !active) active = c;
    }
    this._setActiveCard(this.finished ? null : active);

    // 4. Avión
    this._updatePlane(planeP, tau, T, f);
  }

  _animateLife(T, rise) {
    const F = this.figs;
    let o = F.tucan.userData.o, p = local(o, 100, 432);
    const nod = Math.sin(T * 1.1) * 0.05 + Math.pow(Math.max(0, Math.sin(T * 0.53)), 12) * 0.16;
    F.tucan.u.uWarpA.value.set(p[0], p[1], 0.10, nod * rise[0]);
    p = local(o, 66, 486);
    F.tucan.u.uWarpB.value.set(p[0], p[1], 0.05, Math.sin(T * 1.7) * 0.05 * rise[0]);
    o = F.shiba.userData.o; p = local(o, 798, 536);
    F.shiba.u.uWarpA.value.set(p[0], p[1], 0.031, Math.sin(T * 9) * 0.3 * rise[3] * (0.55 + 0.45 * Math.sin(T * 0.8)));
    p = local(o, 757, 500);
    F.shiba.u.uWarpB.value.set(p[0], p[1], 0.052, (Math.sin(T * 0.9) * 0.05 + 0.10 * smooth(Math.sin(T * 0.37) * 3 - 1.4)) * rise[3]);
    F.palmera.u.uSwayAt.value.set(0.005, Math.sin(T * 1.3) * 1.5 * rise[2]);
    const sun = F.sol, up = easeOut(rise[1]);
    sun.position.y = sun.userData.base.y - 0.045 * (1 - up);
    sun.u.uGlow.value.setRGB(0.05, 0.025, 0.01).multiplyScalar(0.6 + 0.4 * Math.sin(T * 1.2));
    const g = 0.5 + 0.5 * Math.sin(T * 1.6);
    F.hollywood.u.uGlow.value.setRGB(0.05 * g, 0.035 * g, 0.01 * g);
    this.steamU.uTime.value = T; this.steamU.uA.value = smooth((rise[0] - 0.4) / 0.6);

    this.leaves.forEach((l) => {
      const c = (T * l.s * 0.75 + l.p) % 1;
      const y = l.y + 0.03 - c * 0.2;
      l.m.visible = rise[3] > 0.05;
      l.m.position.set(l.x + Math.sin(T * 0.9 + l.a) * 0.018 + c * 0.03, y, l.z + 0.02);
      l.m.rotation.set(Math.sin(T * 0.8 + l.a) * 0.9, Math.cos(T * 0.6 + l.a) * 0.9, l.a + T * 0.5);
      const s = Math.min(1, c * 6, (1 - c) * 5) * smooth(rise[3] * 2);
      l.m.scale.setScalar(Math.max(0.001, s) * (0.62 + 0.34 * l.p));
    });
    this.birdMat.opacity = smooth(rise[4] * 2 - 0.8);
    this.birds.forEach((b) => {
      const c = (T * 0.028 + b.i * 0.045) % 1;
      b.g.visible = rise[4] > 0.4;
      b.g.position.set(ax(850) + c * 0.26, ay(412) + Math.sin(T * 0.6 + b.i) * 0.006 - b.i * 0.009, 0.045 + b.i * 0.012);
      const s = Math.min(1, c * 8, (1 - c) * 8); b.g.scale.setScalar(0.9 * Math.max(0.001, s));
      const w = Math.sin(T * 6 + b.i * 2) * 0.55;
      b.r.rotation.x = 0; b.r.rotation.z = w; b.l.rotation.z = w;
    });
  }

  _updatePlane(P, tau, T, f) {
    const v = this._planeAt(clamp01(P / 6) * 6, this._v);
    let scale = 0.62, bank = 0, head = 0;
    if (tau < T_INTRO) {
      // Despega de su lugar en el dibujo y vuela de vuelta al comienzo del viaje
      const u = smooth((tau - 0.6) / (T_INTRO - 0.7));
      const a = this._w.set(ax(1004), ay(264), 0.012);
      const b = ROUTES[0].getPoint(0, new THREE.Vector3());
      v.set(lerp(a.x, b.x, u), lerp(a.y, b.y, u) + Math.sin(Math.PI * u) * 0.12, lerp(a.z, 0.085, u) + Math.sin(Math.PI * u) * 0.12);
      scale = lerp(1, 0.62, u);
      this.planeFacing = u > 0.03 && u < 0.985 ? -1 : 1;
      head = lerp(0.42, 0.35, u) * (this.planeFacing < 0 ? Math.cos(Math.PI * u) * 0.6 : 1);
      this.planeBody.alpha = smooth((tau - 0.25) / 0.35);
      this.pu.uRise.value[5] = tau < T_INTRO && P > 5 ? smooth((tau - 0.25) / 0.35) : 0;
    } else {
      const e = 0.012, q = this._planeAt(Math.min(6, P + e), this._w).clone().sub(this._planeAt(Math.max(0, P - e), this._w));
      const moving = f > 0 ? f < 4.2 : tau - (this.stops[Math.min(4, Math.max(0, this.stopAt(tau)))]?.start ?? 0) < T_DRAW;
      head = Math.atan2(q.y, Math.abs(q.x) + 1e-5);
      this.planeFacing = q.x < -1e-5 ? -1 : 1;
      if (!moving && f <= 0) { head = 0.12; this.planeFacing = 1; }
      if (f > 0) { const l = smooth((f - 3.2) / 1); scale = lerp(0.62, 1, l); head = lerp(head, 0.42, l); }
      this.planeBody.alpha = 1;
      bank = Math.sin(T * 1.4) * 0.05;
      v.y += Math.sin(T * 1.6) * 0.004 * (f > 4 ? 0.7 : 1);
    }
    this.plane.position.lerp(v, this._planeInit ? 1 : 1);
    const face = this.planeFacing;
    this._flip = this._flip === undefined ? face : lerp(this._flip, face, 0.14);
    this._head = this._head === undefined ? head : lerp(this._head, head, 0.16);
    this.plane.scale.setScalar(scale * 0.98);
    this.plane.rotation.set(0, (1 - this._flip) * 0.5 * Math.PI, 0);
    this.planeBody.rotation.set(0.62 + bank, -0.18, 0);
    this.planeBody.rotation.order = "ZYX";
    this.planeBody.rotation.z = this._head;
    this.planeBody.u.uFlat.value = 0;

    // Estela de puntos, como en los mapas de viaje
    const pos = this.trail.geometry.attributes.position;
    const flying = tau >= T_INTRO && (f > 0 ? f < 4.6 : true);
    const base = clamp01(P / 6) * 6;
    for (let i = 0; i < this.trailN; i++) {
      const pp = Math.max(0, base - 0.10 - i * 0.034);
      this._planeAt(pp, this._w);
      pos.setXYZ(i, this._w.x, this._w.y, this._w.z);
    }
    pos.needsUpdate = true;
    const st = this.stops[Math.min(4, Math.max(0, this.stopAt(tau)))];
    const fade = f > 0 ? 1 - smooth((f - 3.6) / 1) : 1 - smooth((tau - st.start - T_DRAW) / 1.2);
    this.trailU.uA.value = flying ? 0.9 * fade * smooth((P - 0.1) * 6) : 0;
  }

  setTint(tl, tr, bl, br) {
    if (!this.pu) return;
    this.pu.uTL.value.copy(tl); this.pu.uTR.value.copy(tr); this.pu.uBL.value.copy(bl); this.pu.uBR.value.copy(br);
  }

  dispose() {
    this.disposed = true;
    this._setActiveCard(null);
    this.cards.forEach((c) => this._disposeCard(c));
    this.cards = [];
    Object.values(this.figs || {}).forEach((f) => f.dispose());
    this.shTex?.dispose();
    this.group.removeFromParent();
    // Las texturas y geometrías compartidas quedan en memoria del navegador para reabrir al instante;
    // three las vuelve a subir a la GPU con el nuevo renderer.
  }
}
