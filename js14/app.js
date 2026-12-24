import { JOURNEY_DATA } from "./memories.js?v=14";
import { ARExperience, preloadAR, hasWebGL } from "./ar-scene.js?v=14";
import { GlobeExperience } from "./globe-scene.js?v=14";
import { music } from "./audio.js?v=14";
import { myPhotos, driveOn } from "./mis-fotos.js?v=14";

const $ = (id) => document.getElementById(id);
const show = (el, on = true) => (typeof el === "string" ? $(el) : el).classList.toggle("hidden", !on);
const SHORT = { bogota: "Bogotá", mexico: "México", hollywood: "Los Ángeles", tokio: "Tokio", rio: "Río" };
const stops = JOURNEY_DATA.stops;
const stopOf = (id) => stops.find((s) => s.id === id);
const isVideo = (p) => p.type === "video" || /\.mp4$/i.test(p.src || "");
const thumbSrc = (p) => p.thumb || p.poster || (p.src?.startsWith("./photos/") ? p.src.replace("./photos/", "./photos/thumbs/") : p.src);
const photosOf = (id) => [...stopOf(id).photos, ...myPhotos.of(id)];
const webgl = hasWebGL();

/* ================= Volver: siempre el mismo botón, y también el del teléfono ================= */
const stack = []; // capas abiertas, cada una con su cierre
function open(name, close, quiet = false) { // quiet: aviso corto, sin paso propio en el historial
  stack.push({ name, close, quiet });
  if (!quiet) try { history.pushState({ d: stack.length }, ""); } catch { /* sin historial */ }
  paintChrome();
}
function closeTop() {
  const top = stack.pop();
  top?.close();
  paintChrome();
}
let ignorePop = 0;
function back() {
  if (!stack.length) return;
  const { quiet } = stack[stack.length - 1];
  closeTop();
  if (quiet) return;
  ignorePop += 1;
  try { history.back(); } catch { ignorePop = 0; }
  setTimeout(() => { ignorePop = 0; }, 400);
}
window.addEventListener("popstate", () => {
  if (ignorePop > 0) { ignorePop -= 1; return; }
  if (!stack.length) return;
  const { quiet } = stack[stack.length - 1];
  closeTop();
  if (quiet && stack.length) try { history.pushState({ d: stack.length }, ""); } catch { /* sin historial */ }
});
const top = () => stack[stack.length - 1]?.name;
const has = (name) => stack.some((s) => s.name === name);
function paintChrome() {
  show("btnBack", stack.length > 0);
  show("btnSound", top() === "ar" && !$("pLoad").offsetParent);
  document.body.style.overflow = stack.length && top() !== "archive" ? "hidden" : "";
  ar?.setHold(has("ar") && top() !== "ar");
}
$("btnBack").onclick = back;

/* ================= Aviso con una o dos respuestas ================= */
function ask({ title, text, yes, no }) {
  return new Promise((done) => {
    $("askTitle").textContent = title; $("askText").textContent = text;
    $("askYes").textContent = yes; $("askNo").textContent = no || ""; show("askNo", Boolean(no));
    show("askModal");
    let answer = false;
    open("ask", () => { show("askModal", false); done(answer); }, true);
    $("askYes").onclick = () => { answer = true; back(); };
    $("askNo").onclick = back;
  });
}

/* ================= Portada ================= */
let globe = null, picked = null;
function placeButtons(nav, onTap) {
  nav.innerHTML = "";
  stops.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.id = s.id; b.textContent = SHORT[s.id] || s.city;
    b.onclick = () => onTap(s);
    nav.appendChild(b);
  });
}
function pickPlace(stop) {
  picked = stop;
  $("globeStopsNav").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.id === stop?.id));
  show("globeStopCard", Boolean(stop)); show("landingPrompt", !stop);
  if (!stop) return;
  $("globeStopThumb").src = thumbSrc(stop.photos[0]);
  $("globeStopCity").textContent = stop.city;
  $("globeStopMeta").textContent = stop.dateRange;
}
function initLanding() {
  placeButtons($("globeStopsNav"), (s) => {
    if (!globe) return pickPlace(picked?.id === s.id ? null : s);
    globe.focusStop(picked?.id === s.id ? null : s.id);
  });
  $("globeStopCard").onclick = () => picked && openPhoto(picked.id, 0);
  const flat = () => {
    globe = null;
    $("globeStage").classList.add("flat");
    $("globeStage").innerHTML = '<img src="./assets/cuadro.jpg" alt="El cuadro del viaje" />';
  };
  if (!webgl) return flat();
  try {
    globe = new GlobeExperience({ container: $("globeStage"), journeyData: JOURNEY_DATA, onSelectStop: pickPlace });
    globe.init();
  } catch (e) { console.warn("Globo no disponible", e); flat(); }
}

/* ================= El cuadro ================= */
let ar = null, mode = null, scanTimer = 0, toastTimer = 0, wake = null;
const panels = ["pLoad", "pScan", "pStory", "pEnd"];
function panel(id) { panels.forEach((p) => show(p, p === id)); show("scanFrame", id === "pScan"); paintChrome(); }
function toast(text, ms = 5200) {
  clearTimeout(toastTimer);
  $("arToast").textContent = text || "";
  show("arToast", Boolean(text));
  if (text) toastTimer = setTimeout(() => show("arToast", false), ms);
}
function scanning() {
  $("scanTitle").textContent = "Apunta a este cuadro";
  $("scanText").textContent = "Que se vea entero en la pantalla.";
  show("btnScanSkip", false);
  panel("pScan");
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    $("scanTitle").textContent = "¿No lo encuentra?";
    $("scanText").textContent = "Acércate un poco y muévete a un lado si el vidrio brilla.";
    show("btnScanSkip");
  }, 13000);
}
function engine() {
  ar ||= new ARExperience({
    container: $("ar-container"), journeyData: JOURNEY_DATA, getPhotos: photosOf, thumbSrc,
    onOpenGallery: openPhoto,
    onOpenLetter: openLetter,
    onTargetFound: () => {
      clearTimeout(scanTimer);
      if (!$("pScan").classList.contains("hidden")) { panel("pStory"); navigator.vibrate?.(40); }
    },
    onFloating: (on) => toast(on ? (ar.finished ? "" : "Cuando quieras, apunta otra vez al cuadro. El viaje sigue aquí.") : ""),
    onLook: (d) => toast(d ? `Mueve el celular hacia la ${d < 0 ? "izquierda" : "derecha"}, o aléjate un poco.` : "", 9000),
    onProgress: (i) => {
      const s = stops[Math.max(0, Math.min(4, i))];
      const intro = i < 0, end = i > 4;
      $("storyCity").textContent = intro ? "Aquí empieza el viaje" : end ? "De vuelta a casa" : s.city;
      $("storyDate").textContent = intro || end ? "" : s.dateRange;
      [...$("storyBar").children].forEach((b, k) => b.classList.toggle("on", k <= i));
      $("btnPause").textContent = "Pausar";
      music.track(intro ? 0 : end ? 5 : i);
    },
    onFinished: () => { panel("pEnd"); music.track(5); }
  });
  return ar;
}
async function startAR(want) {
  mode = want;
  music.unlock();
  if (!webgl) {
    const go = await ask({ title: "Este celular no puede mostrar el cuadro en 3D", text: "Igual puedes ver todas las fotos y la carta.", yes: "Ver las fotos", no: "Volver" });
    if (go) openArchive();
    return;
  }
  if (!has("ar")) {
    globe?.pause();
    show("landingView", false); show("arView");
    open("ar", () => {
      clearTimeout(scanTimer); toast("");
      ar?.stop(); music.track(-1);
      wake?.release?.().catch(() => {}); wake = null;
      show("arView", false); show("landingView");
      requestAnimationFrame(() => globe?.resume());
    });
  }
  $("arView").classList.toggle("wall", want === "preview");
  $("pLoadText").textContent = want === "camera" ? "Abriendo la cámara…" : "Preparando el cuadro…";
  panel("pLoad");
  navigator.wakeLock?.request?.("screen").then((w) => { wake = w; }).catch(() => {});
  try {
    const ok = await engine().start(want);
    if (!ok || top() !== "ar") return;
    if (want === "camera") { if (ar.isTrackingTarget) panel("pStory"); else scanning(); } else panel("pStory");
  } catch (err) {
    console.warn("No se pudo iniciar", err);
    if (!has("ar")) return;
    if (want === "camera") await cameraFailed(err); else { back(); }
  }
}
async function cameraFailed(err) {
  const denied = /NotAllowed|Permission|denied/i.test(`${err?.name || ""} ${err?.message || err || ""}`);
  const seen = await ask({
    title: "No pudimos abrir la cámara",
    text: denied || err === undefined
      ? "El celular la tiene bloqueada para esta página. Puedes ver el cuadro sin la cámara, o cerrar la página, abrirla otra vez y tocar “Permitir”."
      : "Puede que otra aplicación la esté usando. Puedes ver el cuadro sin la cámara.",
    yes: "Verlo sin la cámara", no: "Intentar de nuevo"
  });
  if (!has("ar")) return;
  startAR(seen ? "preview" : "camera");
}
$("btnStartAR").onclick = async () => {
  music.unlock();
  let known = false;
  try { known = localStorage.getItem("cuadro-camara") === "1"; } catch { /* sin almacenamiento */ }
  try { known ||= (await navigator.permissions?.query({ name: "camera" }))?.state === "granted"; } catch { /* no soportado */ }
  if (!known) {
    const ok = await ask({ title: "Vamos a usar la cámara", text: "Tu celular te va a preguntar si la página puede usarla. Toca “Permitir”.", yes: "Ya, vamos", no: "Mejor sin la cámara" });
    if (ok) { try { localStorage.setItem("cuadro-camara", "1"); } catch { /* sin almacenamiento */ } }
    await new Promise((r) => setTimeout(r, 60));
    return startAR(ok ? "camera" : "preview");
  }
  startAR("camera");
};
$("btnStartSimAR").onclick = () => startAR("preview");
$("btnScanSkip").onclick = () => startAR("preview");
$("btnPause").onclick = () => { $("btnPause").textContent = ar.togglePlay() ? "Pausar" : "Seguir"; };
$("btnNext").onclick = () => { $("btnPause").textContent = "Pausar"; ar.next(); };
$("btnReplay").onclick = () => { panel("pStory"); ar.replay(); };
$("btnArLetter").onclick = openLetter;
function paintSound() { $("btnSound").textContent = music.muted ? "Sin sonido" : "Con sonido"; $("btnSound").setAttribute("aria-pressed", String(!music.muted)); }
$("btnSound").onclick = () => { music.toggle(); paintSound(); };

/* ================= Fotos ================= */
let archiveStale = true;
function buildArchive() {
  archiveStale = false;
  placeButtons($("archiveNav"), (s) => document.getElementById(`chapter-${s.id}`)?.scrollIntoView({ behavior: "smooth" }));
  const box = $("archiveChapters");
  box.innerHTML = "";
  stops.forEach((stop) => {
    const ch = document.createElement("article");
    ch.className = "chapter"; ch.id = `chapter-${stop.id}`;
    const hd = document.createElement("header"), h = document.createElement("h2"), d = document.createElement("span");
    h.className = "serif"; h.textContent = stop.city; d.textContent = stop.dateRange; hd.append(h, d);
    const grid = document.createElement("div");
    grid.className = "grid";
    photosOf(stop.id).forEach((p, i) => {
      const b = document.createElement("button"), im = document.createElement("img");
      b.type = "button";
      b.className = `shot${(p.aspect || 1) > 1.1 ? " wide" : ""}${isVideo(p) ? " video" : ""}`;
      b.setAttribute("aria-label", `${isVideo(p) ? "Video" : "Foto"} ${i + 1} de ${stop.city}`);
      im.loading = "lazy"; im.decoding = "async"; im.alt = ""; im.src = thumbSrc(p);
      b.append(im); b.onclick = () => openPhoto(stop.id, i);
      grid.append(b);
    });
    const add = document.createElement("label"), input = fileInput(stop.id);
    add.className = "shot plus";
    add.innerHTML = "<b>+</b><span>Agregar fotos</span>";
    add.append(input);
    grid.append(add);
    ch.append(hd, grid);
    box.append(ch);
  });
}
function openArchive(stopId, last = false, reuse = false) {
  if (archiveStale || !$("archiveChapters").childElementCount) buildArchive();
  if (!has("archive")) {
    globe?.pause();
    show("landingView", false); show("archiveView");
    open("archive", () => { show("archiveView", false); show("landingView"); window.scrollTo(0, 0); requestAnimationFrame(() => globe?.resume()); }, reuse);
    if (reuse) stack[stack.length - 1].quiet = false; // hereda el paso de la pantalla que se cerró
  }
  window.scrollTo(0, 0);
  if (typeof stopId === "string") requestAnimationFrame(() => {
    const ch = document.getElementById(`chapter-${stopId}`);
    if (last) ch?.querySelector(".shot:nth-last-child(2)")?.scrollIntoView({ block: "center" }); else ch?.scrollIntoView();
  });
}
$("btnOpenArchive").onclick = () => openArchive();

/* ================= Foto en grande ================= */
let lb = { stop: null, items: [], i: 0 };
function paintPhoto() {
  const p = lb.items[lb.i];
  if (!p) return;
  const v = $("lbVideo"), im = $("lbImg");
  v.pause(); v.removeAttribute("src"); v.load();
  const vid = isVideo(p);
  show(v, vid); show(im, !vid);
  if (vid) { v.poster = thumbSrc(p); v.src = p.src; music.duck(true); v.play().catch(() => {}); } else { im.src = p.src; im.alt = p.caption || `Foto de ${lb.stop.city}`; music.duck(false); }
  $("lbCaption").textContent = p.caption || "";
  $("lbPlace").textContent = `${lb.stop.city} · ${p.user ? "Foto tuya" : p.date || ""}`;
  $("lbCounter").textContent = `${lb.i + 1} de ${lb.items.length}`;
  show("btnRemovePhoto", Boolean(p.user)); show("lbNav", lb.items.length > 1);
  const nx = lb.items[(lb.i + 1) % lb.items.length];
  if (nx && !isVideo(nx)) new Image().src = nx.src;
}
function openPhoto(stopId, i = 0) {
  lb = { stop: stopOf(stopId), items: photosOf(stopId), i };
  show("lightboxModal");
  if (!has("photo")) open("photo", () => { const v = $("lbVideo"); v.pause(); v.removeAttribute("src"); v.load(); music.duck(false); show("lightboxModal", false); });
  paintPhoto();
}
const step = (d) => { lb.i = (lb.i + d + lb.items.length) % lb.items.length; paintPhoto(); };
$("btnPrevPhoto").onclick = () => step(-1);
$("btnNextPhoto").onclick = () => step(1);
{
  let x0 = null, y0 = 0;
  const st = $("lbStage");
  st.addEventListener("touchstart", (e) => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; y0 = e.touches[0].clientY; }, { passive: true });
  st.addEventListener("touchend", (e) => {
    if (x0 === null || lb.items.length < 2 || (window.visualViewport?.scale || 1) > 1.05) return;
    const t = e.changedTouches[0], dx = t.clientX - x0;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(t.clientY - y0) * 1.4) step(dx < 0 ? 1 : -1);
    x0 = null;
  }, { passive: true });
}
$("btnRemovePhoto").onclick = async () => {
  const p = lb.items[lb.i];
  const ok = await ask({ title: "¿Quitar esta foto del cuadro?", text: driveOn() ? "Se deja de ver aquí. La copia guardada no se borra." : "Se quita del cuadro. En la galería de tu celular sigue estando.", yes: "Sí, quitarla", no: "No, dejarla" });
  if (!ok) return;
  await myPhotos.remove(p.id);
  lb.items = photosOf(lb.stop.id);
  lb.i = Math.min(lb.i, lb.items.length - 1);
  paintPhoto();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && stack.length) back();
  if (top() !== "photo") return;
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
});

/* ================= Carta ================= */
const L = JOURNEY_DATA.christmasLetter;
let voice = null;
function initLetter() {
  $("modalLetterTitle").textContent = L.title;
  $("modalLetterSign").textContent = L.signature;
  L.paragraphs.forEach((t) => { const p = document.createElement("p"); p.textContent = t; $("modalLetterBody").append(p); });
  if (!L.voice) return;
  voice = new Audio(L.voice);
  voice.preload = "none";
  const paint = () => { $("btnVoice").textContent = voice.paused ? "Escuchar la carta" : "Pausar"; music.duck(!voice.paused); };
  voice.addEventListener("play", paint); voice.addEventListener("pause", paint); voice.addEventListener("ended", paint);
  voice.addEventListener("error", () => show("btnVoice", false));
  $("btnVoice").onclick = () => (voice.paused ? voice.play().catch(() => {}) : voice.pause());
  show("btnVoice");
}
function openLetter() {
  music.unlock();
  const quiet = !has("ar");
  if (quiet) music.track(5);
  show("letterModal");
  $("letterModal").scrollTop = 0;
  open("letter", () => { voice?.pause(); show("letterModal", false); if (quiet) music.track(-1); });
}
$("btnLandingLetter").onclick = openLetter;

/* ================= Agregar fotos ================= */
let add = { stop: null, ready: [] };
const addStep = (id) => { ["addPick", "addPreview", "addDone"].forEach((s) => show(s, s === id)); $("addModal").scrollTop = 0; };
function fileInput(stopId) {
  const i = document.createElement("input");
  i.type = "file"; i.accept = "image/*"; i.multiple = true;
  i.setAttribute("aria-label", `Agregar fotos de ${stopOf(stopId).city}`);
  i.onchange = () => { const f = [...i.files]; i.value = ""; if (f.length) preview(stopId, f); };
  return i;
}
function openAdd(stepId) {
  if (!has("add")) { show("addModal"); open("add", () => { show("addModal", false); add = { stop: null, ready: [] }; }); }
  addStep(stepId);
}
function initAdd() {
  stops.forEach((s) => {
    const l = document.createElement("label"), im = document.createElement("img"), t = document.createElement("span");
    im.src = thumbSrc(s.photos[0]); im.alt = ""; im.loading = "lazy"; t.textContent = s.city;
    l.append(im, t, fileInput(s.id));
    $("addPlaces").append(l);
  });
}
const plural = (n) => (n === 1 ? "1 foto" : `${n} fotos`);
const gridClass = (n) => `add-grid${n === 1 ? " one" : n === 2 ? " few" : ""}`;
async function preview(stopId, files) {
  const stop = stopOf(stopId), run = {};
  files = files.slice(0, 20);
  add = { stop, ready: [], run };
  openAdd("addPreview");
  $("addTitle").textContent = stop.city;
  const grid = $("addGrid"), save = $("btnAddSave");
  grid.className = gridClass(files.length); grid.innerHTML = "";
  show("addNote", false);
  save.disabled = true; save.textContent = "Preparando…";
  const cells = files.map(() => { const d = document.createElement("div"); d.className = "wait"; grid.append(d); return d; });
  let bad = 0;
  for (let i = 0; i < files.length; i++) {
    try {
      const r = await myPhotos.prepare(files[i]);
      if (add.run !== run) return;
      const im = document.createElement("img");
      im.src = r.preview; im.alt = "";
      cells[i].className = ""; cells[i].append(im);
      add.ready.push(r);
    } catch { if (add.run !== run) return; cells[i].remove(); bad += 1; }
  }
  const n = add.ready.length;
  grid.className = gridClass(n);
  if (bad) {
    $("addNote").textContent = n ? `${bad === 1 ? "Una no se pudo abrir" : `${bad} no se pudieron abrir`}. Las demás están listas.` : "No se pudieron abrir. Prueba con otras fotos de tu galería.";
    show("addNote");
  }
  show(save, n > 0);
  save.disabled = false; save.textContent = `Guardar ${plural(n)}`;
}
$("addMore").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length && add.stop) preview(add.stop.id, f); };
$("btnAddSave").onclick = async () => {
  const { stop, ready } = add, save = $("btnAddSave");
  if (!ready.length) return;
  save.disabled = true; save.textContent = "Guardando…";
  const where = await myPhotos.save(stop.id, ready);
  archiveStale = true;
  if (has("ar")) ar?.refreshPhotos();
  $("doneTitle").textContent = `¡Listo! ${ready.length === 1 ? "Tu foto ya está" : "Tus fotos ya están"} en ${stop.city}.`;
  $("doneText").textContent = where === "perdida" ? "Este celular no dejó guardarlas: se verán solo hasta que cierres la página." : "También van a aparecer cuando mires el cuadro.";
  const g = $("doneGrid");
  g.className = gridClass(ready.length); g.innerHTML = "";
  ready.forEach((r) => { const d = document.createElement("div"), im = document.createElement("img"); im.src = r.preview; im.alt = ""; d.append(im); g.append(d); });
  addStep("addDone");
};
$("btnDoneMore").onclick = () => addStep("addPick");
$("btnDoneSee").onclick = () => {
  const id = add.stop.id;
  if (has("archive")) { back(); openArchive(id, true); return; }
  closeTop();
  openArchive(id, true, true);
};
$("btnAddPhotos").onclick = () => openAdd("addPick");
$("btnArchiveAdd").onclick = () => openAdd("addPick");

myPhotos.onChange(() => {
  archiveStale = true;
  if (has("archive") && !has("photo") && !has("add")) { const y = scrollY; buildArchive(); window.scrollTo(0, y); }
});

/* ================= Partida ================= */
try { history.replaceState({ d: 0 }, ""); } catch { /* sin historial */ }
initLetter(); initLanding(); initAdd(); paintSound();
myPhotos.load();
(window.requestIdleCallback || ((f) => setTimeout(f, 700)))(() => { if (webgl) preloadAR(); import("mind-ar-image-three").catch(() => {}); });
// ?medir: números del seguimiento, para revisar en un celular
if (/[?&]medir/.test(location.search)) {
  const o = document.createElement("div");
  o.style.cssText = "position:fixed;left:8px;top:76px;z-index:99;font:12px/1.4 monospace;background:#0009;color:#fff;padding:6px 8px;border-radius:6px;white-space:pre;pointer-events:none";
  document.body.appendChild(o);
  let n = 0, t = performance.now();
  const f = () => { n++; const e = ar?.eye; if (performance.now() - t > 600) { const r = e?.seg?.last; o.textContent = `${Math.round(n * 1000 / (performance.now() - t))} fps  ${e?.vw || 0}x${e?.vh || 0}\nmedir ${e?.ms?.toFixed(1) || "-"} ms  max ${e?.seg?.opt.max ?? "-"}\npuntos ${e?.measured ? `${r?.n}/${r?.seen}  error ${r?.rms.toFixed(2)}` : "buscando"}`; n = 0; t = performance.now(); } requestAnimationFrame(f); };
  f();
}
window.__cuadro = { get ar() { return ar; }, music, myPhotos };
