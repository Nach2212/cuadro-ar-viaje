import { DRIVE_ENDPOINT } from "./config.js?v=13";

/**
 * Fotos que agrega la mamá.
 * 1) Se achican en el celular y se guardan ahí mismo (IndexedDB): funciona sin señal.
 * 2) Si hay Drive configurado y el celular tiene la llave, además se copian a la carpeta privada de Drive
 *    y se traen las que falten. La página nunca puede borrar nada en Drive.
 */
const DB = "cuadro-fotos", KEY = "cuadro-llave";
const MAX_SIDE = 1600, THUMB_SIDE = 512;
let dbp = null, cache = [], key = "";
const listeners = new Set();

(function readKey() {
  const m = /[#&]k=([A-Za-z0-9_-]{16,80})/.exec(location.hash);
  try { key = m ? m[1] : localStorage.getItem(KEY) || ""; if (m) localStorage.setItem(KEY, key); } catch { key = m ? m[1] : ""; }
  if (m) history.replaceState(history.state, "", location.pathname + location.search);
})();

export const driveOn = () => Boolean(DRIVE_ENDPOINT && key);

function db() {
  dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("fotos", { keyPath: "id" });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction("fotos", mode), rq = fn(t.objectStore("fotos"));
    t.oncomplete = () => ok(rq?.result);
    t.onerror = t.onabort = () => no(t.error || new Error("db"));
  });
}
const url = (buf) => URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
const toItem = (r) => ({ id: r.id, stop: r.stop, src: url(r.full), thumb: url(r.thumb), aspect: r.aspect, date: "", caption: "", user: true, at: r.at });
const changed = () => listeners.forEach((f) => f());

export const myPhotos = {
  onChange(f) { listeners.add(f); },
  of(stop) { return cache.filter((p) => p.stop === stop); },
  get count() { return cache.length; },

  async load() {
    try {
      const rows = (await tx("readonly", (s) => s.getAll())) || [];
      cache = rows.filter((r) => !r.hidden).sort((a, b) => a.at - b.at).map(toItem);
      if (cache.length) changed();
    } catch { cache = []; }
    sync();
  },

  /** Prepara una foto elegida: la abre, la endereza y la achica */
  async prepare(file) {
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) throw new Error("tipo");
    if (file.size > 60e6) throw new Error("tamaño");
    const src = await decode(file);
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    if (!w || !h) throw new Error("lectura");
    const full = await shrink(src, w, h, MAX_SIDE, 0.84), thumb = await shrink(src, w, h, THUMB_SIDE, 0.8);
    src.close?.();
    return { id: newId(), full, thumb, aspect: w / h, preview: url(thumb) };
  },

  async save(stop, prepared) {
    const at = Date.now();
    const rows = prepared.map((p, i) => ({ id: p.id, stop, full: p.full, thumb: p.thumb, aspect: p.aspect, at: at + i, sent: false }));
    let kept = true;
    try {
      await tx("readwrite", (s) => { rows.forEach((r) => s.put(r)); });
      navigator.storage?.persist?.().catch(() => {});
    } catch { kept = false; }
    cache.push(...rows.map(toItem));
    changed();
    if (driveOn()) {
      if (kept) sync(); else { for (const r of rows) if (!(await send(r))) return "perdida"; return "drive"; }
    }
    return kept ? (driveOn() ? "drive" : "celular") : "perdida";
  },

  /** Quita la foto de este celular. En Drive el original se queda. */
  async remove(id) {
    cache = cache.filter((p) => p.id !== id);
    changed();
    try {
      const r = await tx("readonly", (s) => s.get(id));
      if (!r) return;
      if (driveOn() || r.sent) await tx("readwrite", (s) => s.put({ id, stop: r.stop, at: r.at, hidden: true, sent: true, full: null, thumb: null }));
      else await tx("readwrite", (s) => s.delete(id));
    } catch { /* ya no se muestra */ }
  }
};

function newId() {
  const a = crypto.getRandomValues(new Uint8Array(9));
  return "f" + Date.now().toString(36) + [...a].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 12);
}
async function decode(file) {
  if (window.createImageBitmap) { try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* se intenta con <img> */ } }
  const u = URL.createObjectURL(file);
  try {
    const im = new Image();
    im.src = u;
    await im.decode();
    return im;
  } catch { throw new Error("lectura"); } finally { setTimeout(() => URL.revokeObjectURL(u), 4000); }
}
async function shrink(src, w, h, side, q) {
  const k = Math.min(1, side / Math.max(w, h)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const x = c.getContext("2d");
  x.imageSmoothingQuality = "high";
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(src, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", q));
  c.width = c.height = 0;
  if (!blob) throw new Error("lectura");
  return blob.arrayBuffer();
}

/* ---------- Drive ---------- */
const b64 = (buf) => { const a = new Uint8Array(buf); let s = ""; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

async function send(r) {
  try {
    const res = await fetch(DRIVE_ENDPOINT, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ k: key, lugar: r.stop, id: r.id, foto: b64(r.full) }) });
    return Boolean((await res.json()).ok);
  } catch { return false; }
}
const ask = async (q) => (await fetch(`${DRIVE_ENDPOINT}?${new URLSearchParams({ k: key, ...q })}`)).json();

let syncing = false;
async function sync() {
  if (!driveOn() || syncing || navigator.onLine === false) return;
  syncing = true;
  try {
    const rows = (await tx("readonly", (s) => s.getAll())) || [];
    for (const r of rows) if (!r.sent && !r.hidden && (await send(r))) await tx("readwrite", (s) => s.put({ ...r, sent: true }));
    const have = new Set(rows.map((r) => r.id));
    const list = await ask({ a: "lista" });
    if (list.ok) for (const f of list.fotos) {
      if (have.has(f.id)) continue;
      const one = await ask({ a: "foto", id: f.id });
      if (!one.ok) continue;
      const full = unb64(one.foto), src = await decode(new Blob([full], { type: "image/jpeg" }));
      const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
      const row = { id: f.id, stop: f.lugar, full, thumb: await shrink(src, w, h, THUMB_SIDE, 0.8), aspect: w / h, at: f.fecha || Date.now(), sent: true };
      try { await tx("readwrite", (s) => s.put(row)); } catch { /* sin espacio: se muestra igual */ }
      cache.push(toItem(row));
      cache.sort((a, b) => a.at - b.at);
      changed();
    }
  } catch { /* sin señal: se reintenta después */ } finally { syncing = false; }
}
window.addEventListener("online", sync);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
