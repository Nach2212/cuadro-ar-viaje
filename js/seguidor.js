/**
 * Seguidor del cuadro: en cada imagen de la cámara calza parches del dibujo con precisión de décimas de píxel
 * y de ahí saca la posición. MindAR solo encuentra el cuadro; esto lo sigue.
 * Sin DOM ni three: recibe grises y entrega { R (3x3 por filas), t } en ejes de cámara (x derecha, y abajo, z adelante),
 * con el cuadro de ancho 1 centrado en el origen.
 */
const ASPECT = 0.75, PR = 5, PN = (2 * PR + 1) ** 2;

/** Quita brillo parejo y degradés (sombras, halos de lámpara): queda solo el dibujo */
const RAMP = (2 * PR + 1) * (2 * PR + 1) * PR * (PR + 1) / 3;
const flat = (a) => {
  let m = 0, x = 0, y = 0, q = 0;
  for (let j = -PR; j <= PR; j++) for (let i = -PR; i <= PR; i++, q++) { const v = a[q]; m += v; x += v * i; y += v * j; }
  m /= PN; x /= RAMP; y /= RAMP; q = 0;
  for (let j = -PR; j <= PR; j++) for (let i = -PR; i <= PR; i++, q++) a[q] -= m + x * i + y * j;
};

export const FOCAL_LARGO = 0.785; // focal típica de un celular / lado largo del video

const half = (a, w, h, o = new Float32Array((w >> 1) * (h >> 1))) => {
  const W = w >> 1, H = h >> 1;
  for (let y = 0; y < H; y++) for (let x = 0, i = y * W, j = 2 * y * w; x < W; x++, i++, j += 2) o[i] = (a[j] + a[j + 1] + a[j + w] + a[j + w + 1]) * 0.25;
  return { d: o, w: W, h: H };
};
const mul3 = (a, b) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; return o; };
const tr3 = (a) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
export const expR = (x, y, z) => {
  const th = Math.hypot(x, y, z);
  if (th < 1e-9) return [1, -z, y, z, 1, -x, -y, x, 1];
  const s = Math.sin(th) / th, c = (1 - Math.cos(th)) / (th * th);
  return [1 - c * (y * y + z * z), c * x * y - s * z, c * x * z + s * y, c * x * y + s * z, 1 - c * (x * x + z * z), c * y * z - s * x, c * x * z - s * y, c * y * z + s * x, 1 - c * (x * x + y * y)];
};
export const logR = (R) => {
  const c = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2)), th = Math.acos(c), k = th < 1e-6 ? 0.5 : th / (2 * Math.sin(th));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
};
const ortho = (R) => { // Gram-Schmidt sobre las dos primeras columnas
  let a = [R[0], R[3], R[6]], b = [R[1], R[4], R[7]];
  const n = Math.hypot(...a); a = a.map((v) => v / n);
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; b = b.map((v, i) => v - d * a[i]);
  const m = Math.hypot(...b); b = b.map((v) => v / m);
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
};
const solve = (A, b, n) => { // Cholesky
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * n + j];
    for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
    if (i === j) { if (!(s > 1e-12)) return null; L[i * n + i] = Math.sqrt(s); } else L[i * n + j] = s / L[j * n + j];
  }
  const y = new Float64Array(n), x = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
};

export class Seguidor {
  /** ref: grises del cuadro (Float32Array o Uint8) de rw x rh, múltiplos de 8 */
  constructor(ref, rw, rh, opt = {}) {
    this.opt = { tiltBase: 0.35, tiltMove: 0.9, trans: 0.05, sigma: 0.12, max: 99, fast: 5, ease: 0.08, gate: 0.15, ...opt };
    let L = { d: Float32Array.from(ref), w: rw, h: rh };
    this.levels = [];
    while (L.w >= 70) { if (L.w <= 600) this.levels.push(this._level(L)); L = half(L.d, L.w, L.h); }
    this.f = 0; this.reset();
  }

  reset() { this.w = this.w || 0; this.pose = null; this.v = [0, 0, 0, 0, 0, 0]; this.bad = 0; this.good = 0; this.motion = 0; this.speed = 0; this.shown = null; this.off = null; }

  /** Parches con más detalle, repartidos por el dibujo */
  _level({ d, w, h }) {
    const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; gx[i] = (d[i + 1] - d[i - 1]) / 2; gy[i] = (d[i + w] - d[i - w]) / 2; }
    const m = PR + 2, cand = [], step = w > 200 ? 3 : 2;
    for (let y = m; y < h - m; y += step) for (let x = m; x < w - m; x += step) {
      let a = 0, b = 0, c = 0;
      for (let j = -PR; j <= PR; j++) for (let i = -PR; i <= PR; i++) { const k = (y + j) * w + x + i; a += gx[k] * gx[k]; b += gx[k] * gy[k]; c += gy[k] * gy[k]; }
      const e = (a + c - Math.sqrt((a - c) ** 2 + 4 * b * b)) / 2;
      cand.push([e, x, y]);
    }
    cand.sort((p, q) => q[0] - p[0]);
    const max = w > 400 ? 70 : w > 200 ? 64 : w > 100 ? 40 : 18, gap = w > 400 ? 17 : w > 200 ? 10 : w > 100 ? 8 : 6, pick = [], floor = cand[0][0] * 0.02;
    for (const [e, x, y] of cand) {
      if (pick.length >= max || e < floor) break;
      if (pick.some((p) => Math.hypot(p.x - x, p.y - y) < gap)) continue;
      const T = new Float32Array(PN), GX = new Float32Array(PN), GY = new Float32Array(PN);
      let k = 0;
      for (let j = -PR; j <= PR; j++) for (let i = -PR; i <= PR; i++, k++) { const q = (y + j) * w + x + i; T[k] = d[q]; GX[k] = gx[q]; GY[k] = gy[q]; }
      flat(T); flat(GX); flat(GY);
      let v = 0; for (k = 0; k < PN; k++) v += T[k] * T[k];
      const sd = Math.sqrt(v); let a = 0, b = 0, c = 0;
      for (k = 0; k < PN; k++) { T[k] /= sd; GX[k] /= sd; GY[k] /= sd; a += GX[k] * GX[k]; b += GX[k] * GY[k]; c += GY[k] * GY[k]; }
      const det = a * c - b * b;
      pick.push({ x, y, T, GX, GY, ia: c / det, ib: -b / det, ic: a / det, X: (x + 0.5) / w - 0.5, Y: ((y + 0.5) / h - 0.5) * ASPECT, dx: 0, dy: 0, z: 0, u: 0, v: 0, w: 0, seen: false });
    }
    return { w, h, patches: pick };
  }

  /** Recibe una imagen (grises, o RGBA con ch = 4). Reusa memoria para no provocar tirones */
  setFrame(px, w, h, ch = 1) {
    if (this.w !== w || this.h !== h) {
      this.w = w; this.h = h; this.cx = w / 2 - 0.5; this.cy = h / 2 - 0.5; this.f ||= FOCAL_LARGO * Math.max(w, h);
      this.pyr = []; for (let i = 0, a = w, b = h; i < 4; i++, a >>= 1, b >>= 1) this.pyr.push({ d: new Float32Array(a * b), w: a, h: b });
    }
    const P = this.pyr, g = P[0].d, n = w * h, T = P[3];
    if (!this.prev || this.prev.length !== T.d.length) this.prev = new Float32Array(T.d.length);
    this.prev.set(T.d); this.dirty = true;
    if (ch === 1) for (let i = 0; i < n; i++) g[i] = px[i];
    else for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
    for (let i = 0; i < 3; i++) half(P[i].d, P[i].w, P[i].h, P[i + 1].d);
  }

  /** px de la imagen -> pose, a partir de una homografía (cuadro de ancho 1, y abajo) */
  poseFromH(H) {
    const f = this.f, a = [0, 1, 2].map((c) => [(H[c] - this.cx * H[6 + c]) / f, (H[3 + c] - this.cy * H[6 + c]) / f, H[6 + c]]);
    let s = 2 / (Math.hypot(...a[0]) + Math.hypot(...a[1]));
    if (a[2][2] * s < 0) s = -s;
    const R = ortho([a[0][0] * s, a[1][0] * s, 0, a[0][1] * s, a[1][1] * s, 0, a[0][2] * s, a[1][2] * s, 0]);
    return { R, t: a[2].map((v) => v * s) };
  }

  widthPx(p = this.pose) { return this.f / p.t[2]; }

  _matchLevel(L, pose, iters) {
    const { R, t } = pose, f = this.f, S = this.widthPx(pose) / L.w; // px de imagen por px de referencia
    const fl = Math.max(0, Math.min(3, Math.round(Math.log2(Math.max(S, 1e-3)) - 0.1))), F = this.pyr[fl], k = 1 / (1 << fl);
    const fx = f * k, cx = (this.cx + 0.5) * k - 0.5, cy = (this.cy + 0.5) * k - 0.5, d = F.d, w = F.w, h = F.h, u1 = 1 / L.w;
    const I = this._I || (this._I = new Float32Array(PN));
    let seen = 0;
    for (let pi = 0; pi < L.patches.length; pi++) {
      const p = L.patches[pi];
      if (pi >= this.opt.max) { p.seen = false; p.w = 0; continue; }
      const Xc = R[0] * p.X + R[1] * p.Y + t[0], Yc = R[3] * p.X + R[4] * p.Y + t[1], Zc = R[6] * p.X + R[7] * p.Y + t[2];
      p.seen = false; p.w = 0; p.z = 0;
      if (Zc < 0.1) continue;
      const U = fx * Xc / Zc + cx, V = fx * Yc / Zc + cy;
      const a = fx * u1 * (R[0] - Xc / Zc * R[6]) / Zc, b = fx * u1 * (R[1] - Xc / Zc * R[7]) / Zc, c = fx * u1 * (R[3] - Yc / Zc * R[6]) / Zc, e = fx * u1 * (R[4] - Yc / Zc * R[7]) / Zc;
      const mx = (Math.abs(a) + Math.abs(b)) * PR + 1, my = (Math.abs(c) + Math.abs(e)) * PR + 1;
      if (U < mx || V < my || U > w - 2 - mx || V > h - 2 - my) continue;
      p.seen = true; seen++;
      let dx = 0, dy = 0, z = 0, ok = true;
      for (let it = 0; it <= iters; it++) {
        const ox = U + a * dx + b * dy, oy = V + c * dx + e * dy;
        if (ox < mx || oy < my || ox > w - 2 - mx || oy > h - 2 - my) { ok = false; break; }
        let q = 0;
        for (let j = -PR; j <= PR; j++) {
          let x = ox + b * j - a * PR, y = oy + e * j - c * PR;
          for (let i = -PR; i <= PR; i++, q++, x += a, y += c) {
            const xi = x | 0, yi = y | 0, fx1 = x - xi, fy1 = y - yi, o = yi * w + xi;
            const v = (d[o] * (1 - fx1) + d[o + 1] * fx1) * (1 - fy1) + (d[o + w] * (1 - fx1) + d[o + w + 1] * fx1) * fy1;
            I[q] = v;
          }
        }
        flat(I); let vv = 0, zz = 0;
        for (q = 0; q < PN; q++) { const g = I[q]; vv += g * g; zz += g * p.T[q]; }
        const sd = Math.sqrt(vv) || 1; z = zz / sd;
        if (it === iters) break;
        let gx = 0, gy = 0;
        for (q = 0; q < PN; q++) { const r = I[q] / sd - p.T[q]; gx += r * p.GX[q]; gy += r * p.GY[q]; }
        const sx = -(p.ia * gx + p.ib * gy), sy = -(p.ib * gx + p.ic * gy), n = Math.hypot(sx, sy), l = n > 2 ? 2 / n : 1;
        dx += sx * l; dy += sy * l;
        if (Math.abs(dx) > 7 || Math.abs(dy) > 7) { ok = false; break; }
        if (n < 0.01) iters = it + 1;
      }
      p.z = z;
      if (!ok || z < 0.45) continue;
      const X = p.X + dx / L.w, Y = p.Y + dy / L.w; // homografía completa en el punto encontrado
      const Z2 = R[6] * X + R[7] * Y + t[2];
      p.u = f * (R[0] * X + R[1] * Y + t[0]) / Z2 + this.cx; p.v = f * (R[3] * X + R[4] * Y + t[1]) / Z2 + this.cy;
      p.w = Math.min(1, (z - 0.45) / 0.35) ** 2; p.S = S;
    }
    return seen;
  }

  /** Mínimos cuadrados robustos con memoria: lo que el dibujo no alcanza a decir (inclinaciones finas) lo sostiene la pose esperada */
  _solve(L, pose, prior, iters = 5) {
    let { R, t } = pose; const f = this.f, ps = L.patches.filter((p) => p.w > 0);
    if (ps.length < 5) return null;
    const px = this.widthPx(pose) / L.w, base = this.opt.sigma * Math.max(0.6, px);
    let scale = 1e9, n = 0, rms = 0, H = null;
    const A = new Float64Array(36), g = new Float64Array(6), rs = new Float64Array(ps.length);
    for (let it = 0; it < iters; it++) {
      A.fill(0); g.fill(0);
      const res = ps.map((p, i) => {
        const x = R[0] * p.X + R[1] * p.Y, y = R[3] * p.X + R[4] * p.Y, z = R[6] * p.X + R[7] * p.Y, X = x + t[0], Y = y + t[1], Z = z + t[2];
        const ru = p.u - (f * X / Z + this.cx), rv = p.v - (f * Y / Z + this.cy); rs[i] = Math.hypot(ru, rv);
        return [x, y, z, X, Y, Z, ru, rv];
      });
      const med = [...rs].sort((a, b) => a - b)[rs.length >> 1];
      scale = Math.max(base, 1.2 * med);
      const cut = 3.2 * scale, s2 = 1 / (scale * scale); n = 0; rms = 0; let sw = 0;
      for (let i = 0; i < ps.length; i++) {
        const [x, y, z, X, Y, Z, ru, rv] = res[i], q = rs[i] / cut;
        ps[i].in = q < 1; if (q >= 1) continue;
        const rw = (1 - q * q) ** 2, w = ps[i].w * rw * s2, iz = f / Z, a = -X / Z, b = -Y / Z;
        n++; rms += rw * rs[i] * rs[i]; sw += rw;
        // d(u,v)/d(giro, traslación), giro en torno al centro del cuadro
        const Ju = [iz * a * y, iz * (z - a * x), -iz * y, iz, 0, iz * a], Jv = [iz * (b * y - z), -iz * b * x, iz * x, 0, iz, iz * b];
        for (let r = 0; r < 6; r++) { g[r] += w * (Ju[r] * ru + Jv[r] * rv); for (let c = 0; c <= r; c++) A[r * 6 + c] += w * (Ju[r] * Ju[c] + Jv[r] * Jv[c]); }
      }
      rms = Math.sqrt(rms / Math.max(1e-6, sw));
      if (n < 5) return null;
      for (let r = 0; r < 6; r++) for (let c = r + 1; c < 6; c++) A[r * 6 + c] = A[c * 6 + r];
      const M = A.slice(), b = g.slice();
      if (prior) {
        const e = logR(mul3(R, tr3(prior.R)));
        for (let r = 0; r < 6; r++) { const lam = 1 / (prior.s[r] * prior.s[r]); M[r * 7] += lam; b[r] -= lam * (r < 3 ? e[r] : t[r - 3] - prior.t[r - 3]); }
      } else for (let r = 0; r < 6; r++) M[r * 7] *= 1 + 1e-6;
      const dl = solve(M, b, 6);
      if (!dl) return null;
      R = ortho(mul3(expR(dl[0], dl[1], dl[2]), R)); t = [t[0] + dl[3], t[1] + dl[4], t[2] + dl[5]];
      H = M;
      if (Math.hypot(dl[0], dl[1], dl[2]) < 1e-5 && Math.hypot(dl[3], dl[4], dl[5]) < 1e-5) break;
    }
    if (!(t[2] > 0.2 && t[2] < 14) || R[8] < 0.12) return null;
    return { pose: { R, t }, n, total: ps.length, rms: rms / px, H };
  }

  /** Cuánto se corrió la imagen completa desde la anterior: si el cuadro se tapa o sale de la vista, la escena igual se queda en su pared */
  _drift() {
    // Votan 12 zonas por separado: una mano que pasa por delante no convence a la mayoría
    const { d, w, h } = this.pyr[3], q = this.prev, rx = 14, ry = 10, votes = []; let used = 0;
    const bw = Math.floor(w / 3), bh = Math.floor(h / 4);
    for (let k = 0; k < 12; k++) {
      const X0 = (k % 3) * bw, Y0 = Math.floor(k / 3) * bh;
      let b = 0, bb = 0, c = 0;
      for (let y = Y0; y < Y0 + bh; y++) for (let x = X0; x < X0 + bw; x++) { const v = q[y * w + x]; b += v; bb += v * v; c++; }
      if (bb - b * b / c < c * 2) continue; // pared lisa: no opina
      let best = -1, bx = 0, by = 0;
      const score = (i, j) => {
        const x0 = Math.max(X0, -i), x1 = Math.min(X0 + bw, w - i), y0 = Math.max(Y0, -j), y1 = Math.min(Y0 + bh, h - j);
        if ((x1 - x0) * (y1 - y0) < c * 0.5 || x1 <= x0) return -1;
        let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
        for (let y = y0; y < y1; y++) for (let x = x0 + (y & 1); x < x1; x += 2) { const v = q[y * w + x], u = d[(y + j) * w + x + i]; n++; a += u; b += v; aa += u * u; bb += v * v; ab += u * v; }
        const va = aa - a * a / n, vb = bb - b * b / n;
        return va < n || vb < n ? -1 : (ab - a * b / n) / Math.sqrt(va * vb);
      };
      for (let j = -ry; j <= ry; j++) for (let i = -rx; i <= rx; i++) { const z = score(i, j); if (z > best) { best = z; bx = i; by = j; } }
      used++;
      if (best < 0.75) continue;
      const sub = (l, r) => { const g = l + r - 2 * best; return g < -1e-6 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * g))) : 0; };
      votes.push([bx + sub(score(bx - 1, by), score(bx + 1, by)), by + sub(score(bx, by - 1), score(bx, by + 1))]);
    }
    let win = [];
    for (const v of votes) { const g = votes.filter((o) => Math.hypot(o[0] - v[0], o[1] - v[1]) < 1.3); if (g.length > win.length) win = g; }
    if (win.length < 3 || win.length < used * 0.5) return null;
    return [0, 1].map((i) => win.reduce((n, v) => n + v[i], 0) / win.length * 8);
  }
  /** Gira la pose como si solo se hubiera movido la mano */
  _turn({ R, t }, [du, dv]) {
    const C = expR(-dv / this.f, du / this.f, 0);
    return { R: ortho(mul3(C, R)), t: [C[0] * t[0] + C[1] * t[1] + C[2] * t[2], C[3] * t[0] + C[4] * t[1] + C[5] * t[2], C[6] * t[0] + C[7] * t[1] + C[8] * t[2]] };
  }

  /** Búsqueda ancha: corre todo el dibujo hasta donde mejor calza */
  _sweep(pose, reach) {
    const L = this.levels[this.levels.length - 1], w1 = this.widthPx(pose); let best = 0, bp = null;
    const step = 2.2 * w1 / L.w, n = Math.ceil(reach * w1 / step);
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      if (i * i + j * j > n * n) continue;
      const k = pose.t[2] / this.f, P = { R: pose.R, t: [pose.t[0] + i * step * k, pose.t[1] + j * step * k, pose.t[2]] };
      if (this._matchLevel(L, P, 0) < 6) continue;
      let s = 0, c = 0; for (const p of L.patches) if (p.seen) { s += Math.max(0, p.z); c++; }
      s /= c + 2; if (s > best) { best = s; bp = P; }
    }
    return best > 0.42 ? bp : null;
  }

  _refine(start, prior, fast) {
    const w = this.widthPx(start); let i0 = this.levels.findIndex((L) => L.w <= w * 1.3); if (i0 < 0) i0 = this.levels.length - 1;
    if (prior && i0 < this.levels.length - 2 && this.speed * 288 > this.opt.fast) i0++; // con la imagen corrida manda el nivel más grueso
    let P = start, last = null, rough = null;
    for (let i = this.levels.length - 1; i >= i0; i--) {
      if (fast && i > i0 + 1) continue;
      const L = this.levels[i], fine = i === i0;
      let r = null;
      for (let rep = 0; rep < (fine ? 2 : 1); rep++) {
        const seen = this._matchLevel(L, P, fine ? 6 : 8);
        // en niveles gruesos la memoria pesa más: solo acercan
        r = this._solve(L, P, prior || (fine ? null : { R: P.R, t: P.t, s: [0.12, 0.12, 0.2, 0.4, 0.4, 0.4] }));
        if (!r) break;
        P = r.pose; r.seen = seen; r.level = L.w;
        if (rep === 0 && fine && prior) { const m = Math.hypot(P.t[0] - start.t[0], P.t[1] - start.t[1]) / P.t[2] * this.f; if (m < 1.2) break; }
      }
      if (!r) continue;
      if (fine) last = r; else if (i === i0 + 1) rough = r;
    }
    if (last) last.q = last.n / Math.max(8, last.seen);
    if (!this._trust(last) && rough) { // muy movida para el detalle fino: sirve el nivel anterior
      rough.q = rough.n / Math.max(8, rough.seen);
      if (rough.n >= 14 && rough.q > 0.4 && rough.rms < 0.6) { rough.rough = true; return rough; }
    }
    return last;
  }

  /** ¿Es de verdad el cuadro? */
  _trust(r) { if (!r || r.n < 9) return false;
    if (r.rough) return true;
    if (r.q > 0.34 && r.rms < 0.75) return true;
    if (r.n >= 12 && r.q > 0.15 && r.rms < 0.45) return true; // medio tapado por un reflejo, pero lo que se ve calza perfecto
    // imagen movida: calza menos fino, pero calza entero
    return r.n >= 18 && r.q > 0.4 && r.rms < 1.5;
  }

  /** Parte (o retoma) desde una pose aproximada, sin memoria */
  seed(pose, pyr) {
    if (pyr) { const cur = this.pyr; this.pyr = pyr; const ok = this.seed(pose); this.pyr = cur; return ok; }
    let r = this._refine(pose, null);
    if (!this._trust(r)) { const s = this._sweep(pose, 0.22); r = s && this._refine(s, null); }
    if (!this._trust(r) || r.n < 12) return false;
    this.pose = r.pose; this.v = [0, 0, 0, 0, 0, 0]; this.bad = 0; this.good = 1; this.motion = 0.5; this.last = r;
    if (this.shown) this._ease(this.shown);
    return true;
  }

  _predict(damp) {
    const { R, t } = this.pose, v = this.v;
    return { R: ortho(mul3(expR(v[0] * damp, v[1] * damp, v[2] * damp), R)), t: [t[0] + v[3] * damp, t[1] + v[4] * damp, t[2] + v[5] * damp] };
  }

  /** Avanza una imagen (ya puesta con setFrame). Devuelve true si la pose es de fiar. dt en segundos */
  track(dt = 1 / 30) {
    if (!this.pose) return false;
    const o = this.opt, D = Math.PI / 180, k = Math.min(3, Math.max(0.5, dt * 30)), was = this.pose;
    const pred = this._predict(k * (this.bad ? 0.5 : 0.9));
    const m = this.motion, tilt = (o.tiltBase + o.tiltMove * m) * D * k;
    const prior = { R: pred.R, t: pred.t, s: [tilt, tilt, 8 * D * k, o.trans * 4 * pred.t[2] * k, o.trans * 4 * pred.t[2] * k, o.trans * pred.t[2] * k] };
    if (this.bad) { const g = 1 + this.bad; for (let i = 0; i < 6; i++) prior.s[i] *= g; }
    let r = this._refine(pred, prior, false);
    let held = null;
    if (!this._trust(r)) {
      const d = this._drift();
      if (d) { held = this._turn(was, d); r = this._refine(held, { ...prior, R: held.R, t: held.t }, false); }
    }
    if (!this._trust(r) && held && this._outside(held)) r = null;
    else if (!this._trust(r)) { const s = this._sweep(held || (this.bad ? was : pred), this.bad > 3 ? 0.3 : 0.2); if (s) r = this._refine(s, { ...prior, t: s.t }); }
    if (!this._trust(r)) { this.bad++; this.good = 0; this.v = this.v.map((x) => x * 0.5); this.last = r; if (held) this.pose = held; return false; }
    const w = logR(mul3(r.pose.R, tr3(was.R))), nv = [...w, r.pose.t[0] - was.t[0], r.pose.t[1] - was.t[1], r.pose.t[2] - was.t[2]].map((x) => x / k);
    const a = this.bad ? 0 : 0.6;
    for (let i = 0; i < 6; i++) { const ai = i < 2 ? a * 0.35 : a; this.v[i] += (nv[i] - this.v[i]) * ai; }
    // cuánto se mueve el celular, en % del ancho por imagen: abre o cierra la memoria
    const mv = 100 * (Math.hypot(nv[3], nv[4]) / r.pose.t[2] * 0.25 + Math.abs(nv[5]) / r.pose.t[2] * 0.6 + Math.hypot(nv[0], nv[1]) * 0.5);
    this.motion += (Math.min(6, mv) - this.motion) * 0.25;
    const wasBad = this.bad;
    this.speed += (Math.hypot(nv[3] , nv[4]) - this.speed) * 0.7;
    this.pose = r.pose; this.bad = 0; this.good++; this.last = r;
    // salto que la mano no pudo hacer (o vuelta de una pérdida): se corrige de a poco, no de golpe
    const gap = Math.hypot(pred.t[0] - r.pose.t[0], pred.t[1] - r.pose.t[1], (pred.t[2] - r.pose.t[2]) * 0.4) + 0.35 * Math.hypot(...logR(mul3(r.pose.R, tr3(pred.R))));
    if (wasBad || gap > o.gate) this._ease(wasBad ? this.shown : pred);
    return true;
  }

  _outside({ t }) { const x = this.f * t[0] / t[2], m = 0.45 * this.f / t[2]; return Math.abs(x) > this.w / 2 + m || Math.abs(this.f * t[1] / t[2]) > this.h / 2 + m; }

  _ease(from) {
    if (!from) { this.off = null; return; }
    const p = this.pose;
    this.off = [...logR(mul3(from.R, tr3(p.R))), from.t[0] - p.t[0], from.t[1] - p.t[1], from.t[2] - p.t[2]];
  }

  /** Lo que se dibuja: la pose medida, más lo que falte por corregir con suavidad */
  output(dt = 1 / 30) {
    if (!this.pose) return null;
    let p = this.pose;
    if (this.off) {
      const o = this.off, k = Math.exp(-dt / this.opt.ease);
      for (let i = 0; i < 6; i++) o[i] *= k;
      p = { R: mul3(expR(o[0], o[1], o[2]), p.R), t: [p.t[0] + o[3], p.t[1] + o[4], p.t[2] + o[5]] };
      if (Math.hypot(...o) < 1e-3) this.off = null;
    }
    return (this.shown = p);
  }
}
