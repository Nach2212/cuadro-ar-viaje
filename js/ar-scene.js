import * as THREE from "three";
import { Diorama, preloadDiorama } from "./diorama.js";
import { roomTint } from "./figures.js";

/**
 * Motor del cuadro (Three.js + MindAR):
 * - Cámara: estabilizador anti-saltos de 3 capas (mediana + zona muerta + límite de velocidad), heredado de la v12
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
    this.poseInitialized = false;
    this.isPinned = false;
    this.floating = false;
    this.refoundTimer = 0;
    this.holdLostTimer = 0;
    this.holdGraceSeconds = 1.3;
    this.everFound = false;

    this.cvBuffer = [];
    const v = () => new THREE.Vector3();
    this.filteredTargetPos = v(); this.filteredTargetQuat = new THREE.Quaternion(); this.filteredTargetScale = new THREE.Vector3(1, 1, 1);
    this.smoothPos = v(); this.smoothQuat = new THREE.Quaternion(); this.smoothScale = new THREE.Vector3(1, 1, 1);
    this._rawPos = v(); this._rawQuat = new THREE.Quaternion(); this._rawScale = new THREE.Vector3(1, 1, 1);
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
    if (this.renderer || this.mindarThree) this.stop();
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
    const { MindARThree } = await import("mind-ar-image-three");
    if (sid !== this.sessionId) return;
    this.mindarThree = new MindARThree({
      container: this.container, imageTargetSrc: "./assets/target.mind",
      uiLoading: "no", uiScanning: "no", uiError: "no", maxTrack: 1,
      warmupTolerance: 6, missTolerance: 10, filterMinCF: 0.0008, filterBeta: 120
    });
    const { renderer, scene, camera } = this.mindarThree;
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    this._setQuality(0);

    const anchor = this.mindarThree.addAnchor(0);
    this.mindarAnchor = anchor;
    this.rootGroup = new THREE.Group();
    this.rootGroup.visible = false;
    scene.add(this.rootGroup);

    const ready = this._makeDiorama(sid, true).then((d) => { if (d) this.rootGroup?.add(d.group); return d; });

    anchor.onTargetUpdate = () => { if (anchor.group.visible && !this.isPinned) this._ingestCvMeasurement(); };
    anchor.onTargetFound = () => {
      this.isTrackingTarget = true;
      this.holdLostTimer = 0;
      if (!this.poseInitialized) { this.cvBuffer = []; this._ingestCvMeasurement(true); }
      if (this.rootGroup) this.rootGroup.visible = true;
      if (!this.everFound) {
        this.everFound = true;
        ready.then((d) => { if (d && sid === this.sessionId) this.playing = true; });
      }
      this.onTargetFound?.();
    };
    anchor.onTargetLost = () => { this.isTrackingTarget = false; this.holdLostTimer = 0; this.onTargetLost?.(); };

    await this.mindarThree.start();
    if (sid !== this.sessionId) return;
    await ready;
    if (sid !== this.sessionId) return;
    this.clock.start();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._updateCameraPoseStabilizer(dt);
      this._sampleRoomLight(dt);
      this._checkView(dt);
      this._advance(dt);
      renderer.render(scene, camera);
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

  _median3(a, b, c) {
    return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }

  _ingestCvMeasurement(snapImmediate = false) {
    if (!this.mindarAnchor?.group) return;
    this.mindarAnchor.group.matrix.decompose(this._rawPos, this._rawQuat, this._rawScale);

    if (
      !Number.isFinite(this._rawPos.x) ||
      !Number.isFinite(this._rawPos.y) ||
      !Number.isFinite(this._rawPos.z) ||
      this._rawScale.x <= 1e-3 ||
      this._rawPos.z >= -1
    ) {
      return;
    }

    this._rawQuat.normalize();

    if (this.poseInitialized && !snapImmediate) {
      if (this.filteredTargetQuat.dot(this._rawQuat) < 0) {
        this._rawQuat.set(-this._rawQuat.x, -this._rawQuat.y, -this._rawQuat.z, -this._rawQuat.w);
      }
    }

    this.cvBuffer.push({
      pos: this._rawPos.clone(),
      quat: this._rawQuat.clone(),
      scale: this._rawScale.x
    });
    if (this.cvBuffer.length > 3) this.cvBuffer.shift();

    if (snapImmediate || !this.poseInitialized || this.cvBuffer.length < 3) {
      const latest = this.cvBuffer[this.cvBuffer.length - 1];
      this.filteredTargetPos.copy(latest.pos);
      this.filteredTargetQuat.copy(latest.quat);
      this.filteredTargetScale.setScalar(latest.scale);

      if (snapImmediate || !this.poseInitialized) {
        this.smoothPos.copy(this.filteredTargetPos);
        this.smoothQuat.copy(this.filteredTargetQuat);
        this.smoothScale.copy(this.filteredTargetScale);
        this.poseInitialized = true;
        this._applySmoothToRoot();
      }
      return;
    }

    const [s0, s1, s2] = this.cvBuffer;
    const mx = this._median3(s0.pos.x, s1.pos.x, s2.pos.x);
    const my = this._median3(s0.pos.y, s1.pos.y, s2.pos.y);
    const mz = this._median3(s0.pos.z, s1.pos.z, s2.pos.z);
    const ms = this._median3(s0.scale, s1.scale, s2.scale);

    const d0 = s0.quat.angleTo(s1.quat) + s0.quat.angleTo(s2.quat);
    const d1 = s1.quat.angleTo(s0.quat) + s1.quat.angleTo(s2.quat);
    const d2 = s2.quat.angleTo(s0.quat) + s2.quat.angleTo(s1.quat);
    const bestQuat = d0 <= d1 && d0 <= d2 ? s0.quat : d1 <= d2 ? s1.quat : s2.quat;

    this.filteredTargetPos.set(mx, my, mz);
    this.filteredTargetQuat.copy(bestQuat);
    if (this.smoothQuat.dot(this.filteredTargetQuat) < 0) {
      this.filteredTargetQuat.set(
        -this.filteredTargetQuat.x,
        -this.filteredTargetQuat.y,
        -this.filteredTargetQuat.z,
        -this.filteredTargetQuat.w
      );
    }
    this.filteredTargetScale.setScalar(ms);
  }

  _applySmoothToRoot() {
    if (!this.rootGroup) return;
    this.rootGroup.position.copy(this.smoothPos);
    this.rootGroup.quaternion.copy(this.smoothQuat);
    this.rootGroup.scale.copy(this.smoothScale);
    this.rootGroup.updateMatrixWorld(true);
  }

  _setFloating(on) {
    if (this.floating === on) return;
    this.floating = on;
    this.refoundTimer = 0;
    this.holdLostTimer = 0;
    this.onFloating?.(on);
  }

  isViewPinned() { return this.isPinned; }
  setPinView(p) { this.isPinned = Boolean(p); if (!p && !this.isTrackingTarget) this._setFloating(true); }

  _updatePinnedHologramPose(dt) {
    if (!this.camera || !this.rootGroup) return;
    const span = Math.max(100, this.smoothScale.x || 600);
    const e = this.camera.projectionMatrix.elements;
    // Encuadre flotante: sigue al lugar que se está contando y siempre cabe en la pantalla
    const f = this.diorama?.focus(this._focus) || { x: 0, y: 0, w: 1.13, h: 0.88 };
    const dist = Math.max((f.w * span * 0.5) * e[0], (f.h * span * 0.5) * e[5], span * 0.45);
    this._goalPos.set(-f.x * span, -(f.y - 0.06 * (dist / span)) * span, -dist);
    this._goalQuat.setFromEuler(this._goalEuler.set(-0.05, Math.sin(this.clock.elapsedTime * 0.35) * 0.10, 0));
    const alpha = 1 - Math.exp(-3.2 * Math.max(0.005, dt));
    this.smoothPos.lerp(this._goalPos, alpha);
    this.smoothQuat.slerp(this._goalQuat, alpha);
    this.poseInitialized = true;
    this._applySmoothToRoot();
  }

  _updateCameraPoseStabilizer(dt) {
    if (this.mode !== "camera" || !this.rootGroup) return;

    if (this.isPinned || this.floating) {
      if (this.floating && !this.isPinned && this.isTrackingTarget) {
        this.refoundTimer += dt;
        if (this.refoundTimer > 0.45) this._setFloating(false);
      } else {
        this.refoundTimer = 0;
      }
      if (this.isPinned || this.floating) {
        this._updatePinnedHologramPose(dt);
        return;
      }
    }

    if (!this.isTrackingTarget) {
      if (this.rootGroup.visible) {
        this.holdLostTimer += dt;
        // Si se pierde el cuadro, la historia no se corta: queda flotando frente a la cámara
        if (this.holdLostTimer >= this.holdGraceSeconds) this._setFloating(true);
      }
      return;
    }

    if (!this.poseInitialized) return;

    const safeDt = Math.max(0.004, dt);
    const span = Math.max(1, this.smoothScale.x);

    const dx = this.filteredTargetPos.x - this.smoothPos.x;
    const dy = this.filteredTargetPos.y - this.smoothPos.y;
    const dz = this.filteredTargetPos.z - this.smoothPos.z;
    const distXYNorm = Math.hypot(dx, dy) / span;
    const distZNorm = Math.abs(dz) / span;
    const angleDiff = this.smoothQuat.angleTo(this.filteredTargetQuat);

    // Zona muerta magnética anti-vibración + limitador físico anti-saltos (slew-rate)
    const inDeadzone = distXYNorm < 0.018 && distZNorm < 0.038 && angleDiff < 0.052;
    const lambdaXY = inDeadzone
      ? 0.9
      : THREE.MathUtils.lerp(5.5, 22.0, THREE.MathUtils.clamp((distXYNorm - 0.018) / 0.12, 0, 1));
    const lambdaZ = inDeadzone
      ? 0.6
      : THREE.MathUtils.lerp(3.2, 14.0, THREE.MathUtils.clamp((distZNorm - 0.038) / 0.20, 0, 1));
    const lambdaRot = inDeadzone
      ? 0.7
      : THREE.MathUtils.lerp(3.5, 16.0, THREE.MathUtils.clamp((angleDiff - 0.052) / 0.25, 0, 1));

    const alphaXY = 1 - Math.exp(-lambdaXY * safeDt);
    const alphaZ = 1 - Math.exp(-lambdaZ * safeDt);
    const alphaRot = 1 - Math.exp(-lambdaRot * safeDt);

    const maxStepXY = 1.45 * span * safeDt;
    const maxStepZ = 1.05 * span * safeDt;
    const maxStepRot = 1.85 * safeDt;

    let stepX = dx * alphaXY;
    let stepY = dy * alphaXY;
    const stepXYMag = Math.hypot(stepX, stepY);
    if (stepXYMag > maxStepXY && stepXYMag > 1e-6) {
      const k = maxStepXY / stepXYMag;
      stepX *= k;
      stepY *= k;
    }

    const stepZ = THREE.MathUtils.clamp(dz * alphaZ, -maxStepZ, maxStepZ);

    this.smoothPos.x += stepX;
    this.smoothPos.y += stepY;
    this.smoothPos.z += stepZ;

    if (angleDiff > 1e-5) {
      const desiredRotStep = angleDiff * alphaRot;
      const clampedT = Math.min(1, Math.min(desiredRotStep, maxStepRot) / angleDiff);
      this.smoothQuat.slerp(this.filteredTargetQuat, clampedT);
    }

    const ds = this.filteredTargetScale.x - this.smoothScale.x;
    const maxStepScale = 0.9 * span * safeDt;
    const nextScale = this.smoothScale.x + THREE.MathUtils.clamp(ds * alphaZ, -maxStepScale, maxStepScale);
    this.smoothScale.setScalar(Math.max(1, nextScale));

    this._applySmoothToRoot();
  }

  /** Qué parte del cuadro cabe en la pantalla; avisa si lo que se cuenta quedó fuera */
  _checkView(dt) {
    const d = this.diorama;
    if (!d?.pu || !this.poseInitialized || !this.rootGroup.visible) return;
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
    if (this._lightT < 0.22 || !this.isTrackingTarget || this.isPinned || this.floating || !this.diorama?.pu) return;
    this._lightT = 0;
    const video = this.mindarThree?.video;
    if (!video || video.readyState < 2) return;
    if (!this._lc) {
      this._lc = document.createElement("canvas");
      this._lc.width = 96; this._lc.height = 72;
      this._lx = this._lc.getContext("2d", { willReadFrequently: true });
      const c = () => new THREE.Color(1, 1, 1);
      this._tints = [c(), c(), c(), c()];
      this._tmpC = c();
    }
    const vr = video.getBoundingClientRect(), cr = this.container.getBoundingClientRect();
    if (!vr.width) return;
    try {
      this._lx.drawImage(video, 0, 0, 96, 72);
      const data = this._lx.getImageData(0, 0, 96, 72).data;
      const pts = [[[-0.44, 0.32], [-0.3, 0.33]], [[0.44, 0.33], [0.3, 0.33]], [[-0.44, -0.32], [-0.3, -0.33]], [[0.2, -0.33], [0.3, -0.345]]];
      const k = this._tintInit ? 0.22 : 1;
      pts.forEach((pair, i) => {
        let r = 0, g = 0, b = 0, n = 0;
        pair.forEach(([x, y]) => {
          this._goalPos.set(x, y, 0).applyMatrix4(this.rootGroup.matrixWorld).project(this.camera);
          const sx = cr.left + (this._goalPos.x * 0.5 + 0.5) * cr.width, sy = cr.top + (-this._goalPos.y * 0.5 + 0.5) * cr.height;
          const px = Math.floor(((sx - vr.left) / vr.width) * 96), py = Math.floor(((sy - vr.top) / vr.height) * 72);
          if (px < 0 || py < 0 || px > 95 || py > 71) return;
          const o = (py * 96 + px) * 4;
          r += data[o]; g += data[o + 1]; b += data[o + 2]; n++;
        });
        if (!n) return;
        const c = this._tmpC;
        const lim = (v, p) => Math.min(1.12, Math.max(0.34, v / n / 255 / p));
        c.r = lim(r, PAPER[0]); c.g = lim(g, PAPER[1]); c.b = lim(b, PAPER[2]);
        this._tints[i].lerp(c, k);
      });
      this._tintInit = true;
      const [a, b2, c2, d2] = this._tints;
      this.diorama.setTint(a, b2, c2, d2);
      const avg = (q) => (a[q] + b2[q] + c2[q] + d2[q]) / 4;
      // Las figuras y fotos conservan más luz propia para que se lean bien
      roomTint.value.setRGB(0.35 + 0.65 * avg("r"), 0.35 + 0.65 * avg("g"), 0.35 + 0.65 * avg("b"));
    } catch { /* algunos navegadores bloquean la lectura: se sigue sin teñir */ }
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
    if (this.mode !== "preview" || !this.renderer || !this.camera) return;
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  stop() {
    this.sessionId += 1;
    this.running = false; this.playing = false; this.isPinned = false; this.floating = false; this.everFound = false; this.hold = false;
    window.removeEventListener("resize", this._onResize);
    this.pointers.clear();
    this.renderer?.setAnimationLoop(null);
    if (this.mindarThree) { try { this.mindarThree.stop(); } catch { /* aún no partía */ } }
    this.diorama?.dispose();
    this.container.querySelectorAll("video").forEach((v) => { v.srcObject?.getTracks?.().forEach((t) => t.stop()); v.srcObject = null; });
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss(); }
    this.container.innerHTML = "";
    this.mindarThree = this.mindarAnchor = this.renderer = this.scene = this.camera = this.rootGroup = this.diorama = null;
    this.isTrackingTarget = false; this.poseInitialized = false; this.cvBuffer = []; this.holdLostTimer = 0; this._tintInit = false;
  }
}
