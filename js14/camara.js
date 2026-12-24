import * as THREE from "three";
import { Seguidor } from "./seguidor.js?v=14";
import { Buscador } from "./buscador.js?v=14";

/**
 * Cámara + seguimiento. El video se dibuja dentro de la misma escena y con la misma imagen que se midió,
 * así el papel y el dibujo no se pueden desfasar aunque el celular se mueva.
 */
const LADO = 640; // lado largo de la imagen de trabajo
export const UNIDAD = 1000; // ancho del cuadro en unidades de la escena

const refData = async (src) => {
  const im = new Image(); im.src = src; await im.decode();
  const c = document.createElement("canvas"); c.width = 576; c.height = 432;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.imageSmoothingQuality = "high"; x.drawImage(im, 0, 0, 576, 432);
  const d = x.getImageData(0, 0, 576, 432).data, g = new Float32Array(576 * 432);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return g;
};

export class Camara {
  constructor(container) {
    this.container = container;
    this.pos = new THREE.Vector3(); this.quat = new THREE.Quaternion();
    this.tracking = false; this.alive = true; this.lost = 0; this.searching = false;
    this._m = new THREE.Matrix4();
    this._onVisible = () => { if (!document.hidden) this._revive(); };
  }

  async start() {
    const v = this.video = document.createElement("video");
    v.muted = true; v.autoplay = true; v.playsInline = true;
    v.setAttribute("muted", ""); v.setAttribute("autoplay", ""); v.setAttribute("playsinline", "");
    Object.assign(v.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover", zIndex: "-2" });
    this.container.appendChild(v);
    const boot = Promise.all([refData("./assets/target-cuadro.jpg"), (this.finder = new Buscador()).init("./assets/target.mind")]);
    boot.catch(() => {});
    await this._open();
    if (!this.alive) return;
    const [ref] = await boot;
    if (!this.alive) return;
    this.seg = new Seguidor(ref, 576, 432);
    this.grab = document.createElement("canvas"); this.gx = this.grab.getContext("2d", { willReadFrequently: true });
    this.full = document.createElement("canvas"); this.fx = this.full.getContext("2d", { alpha: false });
    this.tex = new THREE.Texture(this.full);
    this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.generateMipmaps = false;
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter;
    this.fresh = true;
    if (v.requestVideoFrameCallback) { const f = () => { if (!this.alive) return; this.fresh = true; v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f); }
    document.addEventListener("visibilitychange", this._onVisible);
  }

  async _open() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("sin cámara");
    const base = { facingMode: { ideal: "environment" } };
    let s;
    try { s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } }); }
    catch (e) {
      if (!/Overconstrained|NotReadable|Abort/i.test(e?.name || "")) throw e;
      s = await navigator.mediaDevices.getUserMedia({ audio: false, video: base });
    }
    if (!this.alive) { s.getTracks().forEach((t) => t.stop()); return; }
    const v = this.video;
    v.srcObject = s; this.track = s.getVideoTracks()[0];
    await new Promise((ok, no) => {
      if (v.videoWidth) return ok();
      const t = setTimeout(() => no(new Error("la cámara no entrega imagen")), 12000);
      v.addEventListener("loadedmetadata", () => { clearTimeout(t); ok(); }, { once: true });
    });
    await v.play().catch(() => {});
    try { if (this.track.getCapabilities?.().focusMode?.includes("continuous")) this.track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {}); } catch { /* sin control de foco */ }
  }

  /** Al volver de otra aplicación o de una llamada */
  async _revive() {
    if (!this.alive) return;
    if (this.track?.readyState === "ended") await this._open().catch(() => {});
    this.video.play().catch(() => {});
  }

  /** Lente de la escena igual al del video, recortado para llenar la pantalla */
  fit(camera, cw, ch) {
    this.view = { camera, cw, ch };
    if (!this.w) return;
    const s = Math.max(cw / this.w, ch / this.h);
    camera.fov = 2 * Math.atan(ch / 2 / s / this.seg.f) * 180 / Math.PI;
    camera.aspect = cw / ch; camera.near = 10; camera.far = 100000;
    camera.updateProjectionMatrix();
    const rx = cw / s / this.w, ry = ch / s / this.h;
    this.tex.repeat.set(rx, ry); this.tex.offset.set((1 - rx) / 2, (1 - ry) / 2);
  }

  /** Una vuelta por imagen dibujada; solo trabaja si llegó una imagen nueva de la cámara */
  update(now) {
    const v = this.video;
    if (!this.seg || v.readyState < 2 || !v.videoWidth) return false;
    if (!v.requestVideoFrameCallback) { if (v.currentTime !== this._ct) { this._ct = v.currentTime; this.fresh = true; } }
    if (!this.fresh) return false;
    this.fresh = false;
    if (this.vw !== v.videoWidth || this.vh !== v.videoHeight) this._resize(v);
    const t0 = performance.now(), dt = Math.min(0.12, Math.max(0.012, now - (this.last ?? now - 1 / 30)));
    this.last = now;
    this._capture(v);
    this.rgba = this.gx.getImageData(0, 0, this.w, this.h).data;
    const S = this.seg;
    S.setFrame(this.rgba, this.w, this.h, 4);
    let ok = false;
    if (S.pose && S.bad < 45) ok = S.track(dt);
    if (ok) this.lost = 0; else { this.lost += dt; if (!S.pose || S.bad > 3) this._search(); }
    this.tracking = ok || (Boolean(S.pose) && S.good === 0 && S.bad > 0 && S.bad < 8 && this.tracking);
    this.measured = ok;
    const o = S.output(dt);
    if (o) this._toScene(o);
    const ms = performance.now() - t0;
    this.ms = this.ms ? this.ms + (ms - this.ms) * 0.05 : ms;
    if (this.ms > 14 && S.opt.max > 34 && S.good > 60) { S.opt.max = S.opt.max > 60 ? 48 : 34; this.ms = 8; } // teléfono lento: menos puntos
    return true;
  }

  /** La imagen que se mide y la que se muestra tienen que ser la misma: el video puede avanzar entre una y otra */
  _capture(v) {
    let f = null;
    if (this.canFreeze !== false && window.VideoFrame) try { f = new VideoFrame(v); this.canFreeze = true; } catch { this.canFreeze = false; }
    const src = f || v;
    try { this.fx.drawImage(src, 0, 0, this.vw, this.vh); this.gx.drawImage(src, 0, 0, this.w, this.h); }
    finally { f?.close(); }
    this.tex.needsUpdate = true;
  }

  _resize(v) {
    this.vw = v.videoWidth; this.vh = v.videoHeight;
    this.full.width = this.vw; this.full.height = this.vh;
    const k = LADO / Math.max(this.vw, this.vh);
    this.w = this.grab.width = Math.round(this.vw * k / 8) * 8; this.h = this.grab.height = Math.round(this.vh * k / 8) * 8;
    this.tex.dispose();
    this.seg.reset();
    this.seg.setFrame(new Float32Array(this.w * this.h), this.w, this.h);
    if (this.view) this.fit(this.view.camera, this.view.cw, this.view.ch);
  }

  /** Busca el cuadro sin detener la vista: mira una imagen guardada y después se pone al día con la actual */
  async _search() {
    if (this.searching) return;
    this.searching = true;
    const S = this.seg, w = this.w, h = this.h, hint = S.pose && S.bad < 60 ? this._center() : null;
    const copy = S.pyr.map((l) => ({ d: l.d.slice(), w: l.w, h: l.h })); // la imagen de trabajo se reusa en la próxima vuelta
    try {
      const H = await this.finder.find(copy[0].d, w, h, this.finder.region(w, h, hint));
      if (H && this.alive && !this.measured && S.w === w && S.h === h && S.seed(S.poseFromH(H), copy)) S.track(1 / 30);
    } catch (e) { console.warn("búsqueda", e); }
    // un respiro entre búsquedas para que la imagen siga fluida
    setTimeout(() => { this.searching = false; }, 60);
  }
  _center() { const { t } = this.seg.pose, f = this.seg.f; return { x: f * t[0] / t[2] + this.w / 2, y: f * t[1] / t[2] + this.h / 2, w: f / t[2] }; }

  _toScene({ R, t }) {
    this.pos.set(t[0] * UNIDAD, -t[1] * UNIDAD, -t[2] * UNIDAD);
    this._m.set(R[0], -R[1], -R[2], 0, -R[3], R[4], R[5], 0, -R[6], R[7], R[8], 0, 0, 0, 0, 1);
    this.quat.setFromRotationMatrix(this._m);
  }

  /** Color medio del video alrededor de un punto en px de trabajo */
  color(x, y, out) {
    const { w, h, rgba: d } = this;
    x = Math.round(x); y = Math.round(y);
    if (!d || x < 3 || y < 3 || x > w - 4 || y > h - 4) return false;
    let r = 0, g = 0, b = 0;
    for (let j = -3; j <= 3; j += 2) for (let i = -3; i <= 3; i += 2) { const o = ((y + j) * w + x + i) * 4; r += d[o]; g += d[o + 1]; b += d[o + 2]; }
    out[0] += r / 16; out[1] += g / 16; out[2] += b / 16;
    return true;
  }

  stop() {
    this.alive = false;
    document.removeEventListener("visibilitychange", this._onVisible);
    this.video?.srcObject?.getTracks().forEach((t) => t.stop());
    if (this.video) this.video.srcObject = null;
    this.finder?.dispose(); this.tex?.dispose();
    this.seg = null; this.rgba = null;
  }
}
