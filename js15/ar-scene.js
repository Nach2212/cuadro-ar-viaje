import * as THREE from "three";
import { Diorama, preloadDiorama } from "./diorama.js?v=14";
import { roomTint } from "./figures.js?v=14";
import { Camara, UNIDAD } from "./camara.js?v=14";

/**
 * Motor del cuadro (Three.js):
 * - Cámara: MindAR encuentra el cuadro y un seguidor propio lo sigue imagen por imagen (camara.js, seguidor.js)
 * - Si se pierde el cuadro, la escena queda flotando y vuelve sola al reencontrarlo
 * - Mide la luz del papel real y tiñe el papel virtual para que no se note el borde
 * - Sin cámara: el cuadro colgado en la pared, con encuadre que acompaña la historia
 */
export function preloadAR() {
  fetch("./assets/target.mind", { cache: "force-cache" }).catch(() => {});
  return preloadDiorama().catch(() => {});
}

export function hasWebGL() {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2"));
  } catch { return false; }
}

const smooth = (v) => { v = Math.min(1, Math.max(0, v)); return v * v * (3 - 2 * v); };
const PAPER = [0.967, 0.963, 0.945];

export class ARExperience {
  constructor({ container, journeyData, getPhotos, thumbSrc, onOpenGallery, onOpenLetter, onTargetFound, onTargetLost, onFloating, onLook, onProgress, onFinished }) {
    Object.assign(this, { container, journeyData, getPhotos, thumbSrc, onOpenGallery, onOpenLetter, onTargetFound, onTargetLost, onFloating, onLook, onProgress, onFinished });
    this.mode = null; // "camera" | "preview"
    this.sessionId = 0;
    this.running = false;
    this.playing = false;
    this.hold = false; // hay algo abierto encima (foto, carta)

    this.isTrackingTarget = false;
    this.floating = false; // el cuadro salió de la vista: la escena queda frente a la cámara
    this.mix = 1; // 1: pegada al cuadro, 0: flotando
    this.lostTimer = 0; this.refoundTimer = 0;
    this.holdGraceSeconds = 1.3;
    this.everFound = false;
    const v = () => new THREE.Vector3();
    this.floatPos = v(); this.floatQuat = new THREE.Quaternion();
    this._goalPos = v(); this._goalQuat = new THREE.Quaternion(); this._goalEuler = new THREE.Euler(); this._focus = { x: 0, y: 0, w: 1.13, h: 0.88 };

    this.cam = { x: 0, y: 0, d: 2, yaw: 0, pitch: 0, init: false };
    this.drag = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
    this.pointers = new Map();
    this.dragMoved = false;

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this._onDown = this._handleDown.bind(this);
    this._onMove = this._handleMove.bind(this);
    this._onUp = this._handleUp.bind(this);
    this._onResize = this._handleResize.bind(this);
  }

  async start(mode = "camera") {
    if (this.renderer || this.eye) this.stop();
    const sid = ++this.sessionId;
    this.running = true;
    this.mode = mode;
    this.playing = false;
    this.finishedSent = false;
    this.lastStop = null;
    this.drag = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
    this.cam.init = false;
    this.perf = { t: 0, n: 0, level: 0 };
    try {
      await (mode === "camera" ? this._startCamera(sid) : this._startPreview(sid));
    } catch (err) {
      if (sid === this.sessionId) this.stop();
      throw err;
    }
    if (!this.running || sid !== this.sessionId || !this.renderer) return false;
    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this._onDown);
    dom.addEventListener("pointermove", this._onMove);
    dom.addEventListener("pointerup", this._onUp);
    dom.addEventListener("pointercancel", this._onUp);
    window.addEventListener("resize", this._onResize);
    return true;
  }

  async _makeDiorama(sid, camera) {
    const d = new Diorama({
      journeyData: this.journeyData, getPhotos: this.getPhotos, thumbSrc: this.thumbSrc, camera,
      anisotropy: Math.min(4, this.renderer.capabilities.getMaxAnisotropy())
    });
    this.diorama = d;
    await d.build();
    if (sid !== this.sessionId) { d.dispose(); return null; }
    d.trailU.uPx.value = 4.2 * this.renderer.getPixelRatio();
    return d;
  }

  async _startCamera(sid) {
    this.container.innerHTML = "";
    const eye = this.eye = new Camara(this.container);
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer = renderer;
    this._setQuality(0);
    renderer.setSize(w, h);
    renderer.domElement.style.position = "absolute";
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, w / h, 10, 100000);
    this.rootGroup = new THREE.Group();
    this.rootGroup.visible = false;
    this.rootGroup.scale.setScalar(UNIDAD);
    this.scene.add(this.rootGroup);
    const ready = this._makeDiorama(sid, true).then((d) => { if (d) this.rootGroup?.add(d.group); return d; });
    ready.catch(() => {});
    await eye.start();
    if (sid !== this.sessionId) return;
    this.container.appendChild(renderer.domElement);
    this.scene.background = eye.tex;
    eye.fit(this.camera, w, h);
    await ready;
    if (sid !== this.sessionId) return;
    this.clock.start();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      const cw = this.container.clientWidth, ch = this.container.clientHeight;
      if (cw && ch && (cw !== eye.view.cw || ch !== eye.view.ch)) this._handleResize(); // barra del navegador, giro, etc.
      eye.update(this.clock.elapsedTime);
      this._place(dt);
      this._sampleRoomLight(dt);
      this._checkView(dt);
      this._advance(dt);
      renderer.render(this.scene, this.camera);
      this._watchPerf(dt);
    });
  }

  async _startPreview(sid) {
    this.container.innerHTML = "";
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer = renderer;
    this._setQuality(0);
    renderer.setSize(w, h);
    renderer.setClearColor(0x000000, 0);
    this.container.appendChild(renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.05, 20);
    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);
    roomTint.value.setRGB(1, 1, 1);
    const d = await this._makeDiorama(sid, false);
    if (!d) return;
    this.rootGroup.add(d.group);
    this._buildFrame();
    this.playing = true;
    this.clock.start();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._advance(dt);
      this._updatePreviewCamera(dt);
      renderer.render(this.scene, this.camera);
      this._watchPerf(dt);
    });
  }

  /** Marco del cuadro y su sombra en la pared (solo sin cámara) */
  _buildFrame() {
    const wood = new THREE.MeshBasicMaterial({ color: 0x2b2824 }), lip = new THREE.MeshBasicMaterial({ color: 0x4a443c });
    const t = 0.016, z = 0.012;
    [[0, 0.375 + t / 2, 1 + 2 * t, t, wood], [0, -0.375 - t / 2, 1 + 2 * t, t, lip], [-0.5 - t / 2, 0, t, 0.75, wood], [0.5 + t / 2, 0, t, 0.75, lip]].forEach(([x, y, w, h, m]) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), m);
      b.position.set(x, y, z - 0.012);
      this.rootGroup.add(b);
    });
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(1.42, 1.13), new THREE.MeshBasicMaterial({ map: this.diorama._shadowTex(), transparent: true, opacity: 0.42, depthWrite: false }));
    sh.position.set(0.02, -0.04, -0.03);
    sh.renderOrder = -20;
    this.rootGroup.add(sh);
  }

  /* ---------- calidad según el teléfono ---------- */
  _setQuality(level) {
    const steps = [2, 1.5, 1.15];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, steps[level]));
    if (this.diorama?.trailU) this.diorama.trailU.uPx.value = 4.2 * this.renderer.getPixelRatio();
  }
  _watchPerf(dt) {
    const p = this.perf;
    p.t += dt; p.n += 1;
    if (p.t < 2.5) return;
    if (p.t / p.n > 0.034 && p.level < 2) { p.level += 1; this._setQuality(p.level); }
    p.t = 0; p.n = 0;
  }

  /* ---------- historia ---------- */
  _advance(dt) {
    const d = this.diorama;
    if (!d?.pu) return;
    d.update(dt, this.playing && !this.hold);
    const i = d.stopAt(d.tau);
    if (i !== this.lastStop) { this.lastStop = i; this.onProgress?.(i); }
    if (d.finished && !this.finishedSent) { this.finishedSent = true; this.playing = false; this.onFinished?.(); }
  }
  setHold(h) { this.hold = Boolean(h); }
  togglePlay() { this.playing = !this.playing; return this.playing; }
  next() { this.diorama?.next(); this.playing = true; }
  prev() { this.finishedSent = false; this.diorama?.prev(); this.playing = true; }
  replay() { this.finishedSent = false; this.drag.zoom = 1; this.drag.panX = this.drag.panY = 0; this.diorama?.seek(0); this.playing = true; }
  skipToEnd() { this.diorama?.seek(this.diorama.duration); }
  get finished() { return Boolean(this.diorama?.finished); }
  refreshPhotos() {
    const d = this.diorama;
    if (!d?.pu) return;
    const done = d.finished;
    d.setPhotos();
    if (done) d.seek(d.duration);
  }

  /* ---------- dónde va la escena ---------- */
  _setFloating(on) {
    if (this.floating === on) return;
    this.floating = on;
    this.refoundTimer = 0; this.lostTimer = 0;
    this.onFloating?.(on);
  }

  _place(dt) {
    const eye = this.eye, root = this.rootGroup, was = this.isTrackingTarget;
    this.isTrackingTarget = eye.tracking;
    if (eye.tracking && !was) {
      if (!this.everFound) {
        this.everFound = true; this.playing = true; root.visible = true;
        this.mix = 1; eye.seg.shown = null; eye.seg.off = null;
      }
      this.onTargetFound?.();
    } else if (was && !eye.tracking) this.onTargetLost?.();
    if (!this.everFound) return;
    if (this.floating) {
      this.refoundTimer = eye.tracking ? this.refoundTimer + dt : 0;
      if (this.refoundTimer > 0.3) this._setFloating(false);
    } else {
      this.lostTimer = eye.tracking ? 0 : this.lostTimer + dt;
      // Si se pierde el cuadro, la historia no se corta: pasa a flotar frente a la cámara
      if (this.lostTimer > this.holdGraceSeconds) { this.floatPos.copy(root.position); this.floatQuat.copy(root.quaternion); this._setFloating(true); this.mix = 0; }
    }
    if (this.floating) this._floatPose(dt);
    // Vuelve del aire al papel deslizándose, nunca de golpe
    this.mix = this.floating ? 0 : Math.min(1, this.mix + dt / 0.7);
    const k = smooth(this.mix);
    if (k >= 1) { root.position.copy(eye.pos); root.quaternion.copy(eye.quat); }
    else { root.position.lerpVectors(this.floatPos, eye.pos, k); root.quaternion.slerpQuaternions(this.floatQuat, eye.quat, k); }
    root.updateMatrixWorld(true);
  }

  _floatPose(dt) {
    const e = this.camera.projectionMatrix.elements;
    // Encuadre flotante: sigue al lugar que se está contando y siempre cabe en la pantalla
    const f = this.diorama?.focus(this._focus) || { x: 0, y: 0, w: 1.13, h: 0.88 };
    const dist = Math.max(f.w * 0.5 * e[0], f.h * 0.5 * e[5], 0.45) * UNIDAD;
    this._goalPos.set(-f.x * UNIDAD, -(f.y - 0.06 * (dist / UNIDAD)) * UNIDAD, -dist);
    this._goalQuat.setFromEuler(this._goalEuler.set(-0.05, Math.sin(this.clock.elapsedTime * 0.35) * 0.10, 0));
    const alpha = 1 - Math.exp(-3.2 * Math.max(0.005, dt));
    this.floatPos.lerp(this._goalPos, alpha);
    this.floatQuat.slerp(this._goalQuat, alpha);
  }

  /** Qué parte del cuadro cabe en la pantalla; avisa si lo que se cuenta quedó fuera */
  _checkView(dt) {
    const d = this.diorama;
    if (!d?.pu || !this.everFound) return;
    const at = (x) => this._goalPos.set(x, 0.18, 0.2).applyMatrix4(this.rootGroup.matrixWorld).project(this.camera).x;
    const a = at(-0.1), b = (at(0.1) - a) / 0.2;
    if (!(b > 0.05)) { d.viewX = null; return; }
    const inv = (n) => (n - a) / b - 0.1;
    d.viewX = [inv(-0.97), inv(0.97)];
    const x = d.activeX;
    const off = x === null || this.floating || !this.playing ? 0 : x < d.viewX[0] + 0.04 ? -1 : x > d.viewX[1] - 0.04 ? 1 : 0;
    this._offT = off ? (this._offT || 0) + dt : 0;
    const say = this._offT > 1.1 ? off : 0;
    if (say !== (this._offSaid || 0)) { this._offSaid = say; this.onLook?.(say); }
  }

  /** Lee el color del papel real en las cuatro esquinas y tiñe el papel virtual con esa misma luz */
  _sampleRoomLight(dt) {
    this._lightT = (this._lightT || 0) + dt;
    const eye = this.eye;
    if (this._lightT < 0.22 || !eye.measured || this.floating || !this.diorama?.pu) return;
    this._lightT = 0;
    if (!this._tints) { const c = () => new THREE.Color(1, 1, 1); this._tints = [c(), c(), c(), c()]; this._tmpC = c(); }
    const { R, t } = eye.seg.pose, f = eye.seg.f;
    const pts = [[[-0.44, 0.32], [-0.3, 0.33]], [[0.44, 0.33], [0.3, 0.33]], [[-0.44, -0.32], [-0.3, -0.33]], [[0.2, -0.33], [0.3, -0.345]]];
    const k = this._tintInit ? 0.22 : 1, sum = [0, 0, 0];
    pts.forEach((pair, i) => {
      sum.fill(0); let n = 0;
      for (const [x, y] of pair) {
        const z = R[6] * x - R[7] * y + t[2];
        if (eye.color(f * (R[0] * x - R[1] * y + t[0]) / z + eye.w / 2, f * (R[3] * x - R[4] * y + t[1]) / z + eye.h / 2, sum)) n++;
      }
      if (!n) return;
      const lim = (v, p) => Math.min(1.12, Math.max(0.34, v / n / 255 / p));
      this._tints[i].lerp(this._tmpC.setRGB(lim(sum[0], PAPER[0]), lim(sum[1], PAPER[1]), lim(sum[2], PAPER[2])), k);
    });
    this._tintInit = true;
    const [a, b2, c2, d2] = this._tints;
    this.diorama.setTint(a, b2, c2, d2);
    const avg = (q) => (a[q] + b2[q] + c2[q] + d2[q]) / 4;
    // Las figuras y fotos conservan más luz propia para que se lean bien
    roomTint.value.setRGB(0.35 + 0.65 * avg("r"), 0.35 + 0.65 * avg("g"), 0.35 + 0.65 * avg("b"));
  }

  /* ---------- vista sin cámara ---------- */
  _updatePreviewCamera(dt) {
    const f = this.diorama.focus(this._focus), c = this.cam, g = this.drag;
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)), asp = this.camera.aspect;
    const done = this.diorama.finished;
    // Al terminar, en el celular vertical el cuadro se acerca y pasea solo; un dedo lo mueve
    this._doneT = done ? (this._doneT || 0) + dt : 0;
    const auto = asp < 0.85 ? 1 + 0.62 * smooth((this._doneT - 2.6) / 2.2) : 1;
    const zoom = done ? auto * g.zoom : 1;
    const dist = Math.max(f.w / 2 / (tan * asp), f.h / 2 / tan, 0.3) / zoom;
    if (done && !g.touched && zoom > 1.1) { this._panT = (this._panT || 0) + dt; g.panX = -0.21 * Math.sin(this._panT * 0.21) * Math.min(1, this._panT / 3); } else if (!done) this._panT = 0;
    const wantX = f.x + (done ? g.panX : 0), wantY = f.y - 0.05 * dist + (done ? g.panY : 0);
    const k = c.init ? 1 - Math.exp(-dt * (done && g.touched ? 9 : 2.4)) : 1;
    c.x += (wantX - c.x) * k; c.y += (wantY - c.y) * k; c.d += (dist - c.d) * k;
    if (!this.pointers.size) { g.yaw *= Math.exp(-dt * 1.4); g.pitch *= Math.exp(-dt * 1.4); }
    const t = this.clock.elapsedTime;
    const yaw = g.yaw + Math.sin(t * 0.32) * 0.13, pitch = g.pitch + 0.04 + Math.sin(t * 0.23) * 0.035;
    const kr = c.init ? 1 - Math.exp(-dt * 8) : 1;
    c.yaw += (yaw - c.yaw) * kr; c.pitch += (pitch - c.pitch) * kr;
    c.init = true;
    this.camera.position.set(c.x + Math.sin(c.yaw) * Math.cos(c.pitch) * c.d, c.y + Math.sin(c.pitch) * c.d, Math.cos(c.yaw) * Math.cos(c.pitch) * c.d);
    this.camera.lookAt(c.x, c.y, 0);
  }

  _handleDown(e) {
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) { this.dragMoved = false; this.downAt = { x: e.clientX, y: e.clientY }; }
    this.pinch = this._pinchDist();
  }
  _pinchDist() { const [a, b] = [...this.pointers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; }
  _handleMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 9) this.dragMoved = true;
    if (this.mode !== "preview") return;
    const g = this.drag;
    if (this.pointers.size === 2) {
      const d = this._pinchDist();
      if (this.pinch) { g.zoom = Math.min(2.6, Math.max(0.6, (g.zoom * d) / this.pinch)); g.touched = true; }
      this.pinch = d; this.dragMoved = true;
    }
    if (this.diorama?.finished && this._doneT > 2.6) {
      if (this.dragMoved) g.touched = true;
      const u = (2 * this.cam.d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / (this.container.clientHeight || 1);
      g.panX = Math.max(-0.5, Math.min(0.5, g.panX - dx * u)); g.panY = Math.max(-0.3, Math.min(0.3, g.panY + dy * u));
    } else if (this.pointers.size === 1) {
      g.panX = g.panY = 0;
      g.yaw = Math.max(-0.75, Math.min(0.75, g.yaw - dx * 0.0052)); g.pitch = Math.max(-0.35, Math.min(0.55, g.pitch + dy * 0.0045));
    }
  }
  _handleUp(e) {
    const had = this.pointers.delete(e.pointerId);
    this.pinch = 0;
    if (!had || this.pointers.size || this.dragMoved || e.type === "pointercancel") return;
    this._tap(e);
  }
  _tap(e) {
    if (!this.renderer || !this.diorama?.pu || !this.rootGroup?.visible) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.diorama.clickables.filter((m) => m.parent?.visible), false);
    if (!hits.length) return;
    // La foto del frente gana sobre las figuras
    const photo = hits.find((h) => h.object.userData.action === "openPhoto") || hits[0];
    const { action, stopId, photoIndex } = photo.object.userData;
    if (action === "openPhoto") this.onOpenGallery?.(stopId, photoIndex);
    else if (action === "selectStop" && this.diorama.tau > (this.diorama.stops.find((s) => s.id === stopId)?.wake ?? 0)) this.onOpenGallery?.(stopId, 0);
    else if (action === "openLetter" && this.finished) this.onOpenLetter?.();
  }

  _handleResize() {
    if (!this.renderer || !this.camera) return;
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    if (this.mode === "camera") { this.eye?.fit(this.camera, w, h); return; }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  stop() {
    this.sessionId += 1;
    this.running = false; this.playing = false; this.floating = false; this.everFound = false; this.hold = false;
    window.removeEventListener("resize", this._onResize);
    this.pointers.clear();
    this.renderer?.setAnimationLoop(null);
    this.eye?.stop();
    this.diorama?.dispose();
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss(); }
    this.container.innerHTML = "";
    this.eye = this.renderer = this.scene = this.camera = this.rootGroup = this.diorama = null;
    this.isTrackingTarget = false; this.mix = 1; this.lostTimer = 0; this._tintInit = false;
  }
}
