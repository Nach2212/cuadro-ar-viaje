/**
 * Encuentra el cuadro la primera vez (o cuando se perdió) con el detector de MindAR.
 * Trabaja sobre un recorte cuadrado de la imagen, con el contraste estirado para que también sirva de noche.
 */
// (no es cuadrado a propósito: con lados iguales MindAR cree que el teléfono está girado)
const C = 256, IW = 512, IH = 516, OX = (IW - C) / 2, OY = (IH - C) / 2;

export class Buscador {
  async init(url) {
    await import("mind-ar-image-three"); // registra el motor gráfico que usa el detector
    const { C: Controller } = await import("mind-ar-controller");
    if (this.dead) return;
    this.cv = document.createElement("canvas"); this.cv.width = IW; this.cv.height = IH;
    this.cx = this.cv.getContext("2d", { willReadFrequently: true });
    this.cx.fillStyle = "#888"; this.cx.fillRect(0, 0, IW, IH);
    this.img = this.cx.createImageData(C, C);
    this.c = new Controller({ inputWidth: IW, inputHeight: IH, maxTrack: 1 });
    const { dimensions } = await this.c.addImageTargets(url);
    if (this.dead) return this.dispose();
    [this.mw, this.mh] = dimensions[0];
    this.K = this.c.projectionTransform;
    this.turn = 0;
    this.c.dummyRun(this.cv);
  }

  /** gray: imagen de trabajo; region {x,y,s}: cuadrado a mirar. Devuelve homografía (cuadro de ancho 1, y abajo) -> px, o null */
  async find(gray, w, h, { x, y, s, local = false }) {
    const d = this.img.data, k = s / C, x0 = x - s / 2, y0 = y - s / 2, v = this._v || (this._v = new Float32Array(C * C)), hist = new Uint32Array(256);
    let n = 0;
    for (let j = 0, q = 0; j < C; j++) for (let i = 0; i < C; i++, q++) {
      const fx = x0 + (i + 0.5) * k - 0.5, fy = y0 + (j + 0.5) * k - 0.5;
      if (fx < 0 || fy < 0 || fx >= w - 1 || fy >= h - 1) { v[q] = -1; continue; }
      const xi = fx | 0, yi = fy | 0, a = fx - xi, b = fy - yi, o = yi * w + xi;
      const g = (gray[o] * (1 - a) + gray[o + 1] * a) * (1 - b) + (gray[o + w] * (1 - a) + gray[o + w + 1] * a) * b;
      v[q] = g; hist[g | 0]++; n++;
    }
    if (local) this._even(v); // de noche o con un brillo encima: contraste por zonas
    let lo = 0, hi = 255, c = 0;
    if (!local) {
      while (lo < 254 && (c += hist[lo]) < n * 0.01) lo++;
      c = 0; while (hi > lo + 1 && (c += hist[hi]) < n * 0.01) hi--;
    }
    const m = local ? 1 : 235 / Math.max(24, hi - lo), add = local ? 0 : 10;
    for (let q = 0; q < C * C; q++) { const g = v[q] < 0 ? 128 : (v[q] - lo) * m + add; d[q * 4] = d[q * 4 + 1] = d[q * 4 + 2] = g; d[q * 4 + 3] = 255; }
    this.cx.putImageData(this.img, OX, OY);
    const T = this.c.inputLoader.loadInput(this.cv);
    let mv = null;
    try {
      const { featurePoints } = this.c.cropDetector.detect(T);
      const r = await this.c._workerMatch(featurePoints, [0]);
      if (r.targetIndex !== -1) mv = r.modelViewTransform;
    } finally { T.dispose(); }
    if (!mv) return null;
    // px del recorte -> px de la imagen; coordenadas del cuadro en px -> ancho 1 centrado
    const K = this.K, M = [];
    for (let r = 0; r < 3; r++) {
      const col = [0, 1, 3].map((q) => K[r][0] * mv[0][q] + K[r][1] * mv[1][q] + K[r][2] * mv[2][q]);
      const W = this.mw; M.push([col[0] * W, col[1] * W, col[2] + col[0] * W / 2 + col[1] * this.mh / 2]);
    }
    const H = [];
    for (let q = 0; q < 3; q++) H.push((M[0][q] - OX * M[2][q]) * k + x0 * M[2][q]);
    for (let q = 0; q < 3; q++) H.push((M[1][q] - OY * M[2][q]) * k + y0 * M[2][q]);
    H.push(M[2][0], M[2][1], M[2][2]);
    return H;
  }

  /** Empareja la luz: a cada punto le resta el promedio de su zona y lo divide por cuánto varía */
  _even(v) {
    const W = C + 1, S = this._s || (this._s = new Float64Array(W * W)), Q = this._q || (this._q = new Float64Array(W * W)), r = 14;
    for (let j = 0; j < C; j++) { let a = 0, b = 0; for (let i = 0; i < C; i++) { const g = Math.max(0, v[j * C + i]); a += g; b += g * g; S[(j + 1) * W + i + 1] = S[j * W + i + 1] + a; Q[(j + 1) * W + i + 1] = Q[j * W + i + 1] + b; } }
    for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) {
      if (v[j * C + i] < 0) continue;
      const x0 = Math.max(0, i - r), x1 = Math.min(C, i + r + 1), y0 = Math.max(0, j - r), y1 = Math.min(C, j + r + 1), n = (x1 - x0) * (y1 - y0);
      const at = (A) => A[y1 * W + x1] - A[y0 * W + x1] - A[y1 * W + x0] + A[y0 * W + x0], mean = at(S) / n, sd = Math.sqrt(Math.max(0, at(Q) / n - mean * mean));
      v[j * C + i] = Math.max(0, Math.min(255, 175 + (v[j * C + i] - mean) * 48 / (sd + 5)));
    }
  }

  /** Zonas a mirar, por turno: ancho completo, más cerca, más lejos */
  region(w, h, near) {
    const m = Math.max(w, h), t = this.turn++, local = t % 3 === 1;
    if (near && t % 4 < 2) return { x: near.x, y: near.y, s: Math.max(m * 0.38, Math.min(m * 0.8, near.w * 1.1)), local };
    return { x: w / 2, y: h / 2, s: m * [0.4, 0.56, 0.4, 0.32, 0.75][t % 5], local };
  }

  dispose() { this.dead = true; try { this.c?.worker?.terminate(); } catch { /* ya cerrado */ } this.c = null; }
}
