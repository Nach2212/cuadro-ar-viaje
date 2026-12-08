import { JOURNEY_DATA } from "./memories.js";
import { ARExperience } from "./ar-scene.js";

let arExperience = null;
let currentView = "landing"; // "landing" | "ar" | "sim" | "archive"

// Estado del recorrido guiado en simulación AR
let simTourRunning = false;
let simTourPhase = "idle"; // "idle" | "dwell" | "glide" | "toPlane"
let simTourIndex = 0;
let simTourRaf = null;
let simTourLastTime = 0;
let simTourTimer = 0;
let simActiveStopId = null;

// Estado del lightbox pantalla completa
let lbItems = [];
let lbIndex = 0;

// Elementos principales
const landingView = document.getElementById("landingView");
const arHud = document.getElementById("arHud");
const arView = document.getElementById("arView");
const simArView = document.getElementById("simArView");
const archiveView = document.getElementById("archiveView");

const btnArTour = document.getElementById("btnArTour");
const scanGuide = document.getElementById("scanGuide");

// Simulación AR
const simStage = document.getElementById("simStage");
const simShowcase = document.getElementById("simShowcase");
const simShowcaseImg = document.getElementById("simShowcaseImg");
const simShowcaseDate = document.getElementById("simShowcaseDate");
const simShowcaseTitle = document.getElementById("simShowcaseTitle");
const simShowcaseAction = document.getElementById("simShowcaseAction");

// Lightbox
const lightboxModal = document.getElementById("lightboxModal");
const lbImg = document.getElementById("lbImg");
const lbVideo = document.getElementById("lbVideo");
const lbCaption = document.getElementById("lbCaption");
const lbDate = document.getElementById("lbDate");
const lbCounter = document.getElementById("lbCounter");

// Carta modal y aviso target
const letterModal = document.getElementById("letterModal");
const missingTargetModal = document.getElementById("missingTargetModal");

function initEditorialTexts() {
  document.getElementById("welcomeTitle").textContent = JOURNEY_DATA.meta.title;
  document.getElementById("welcomeSubtitle").textContent = JOURNEY_DATA.meta.subtitle;

  const letter = JOURNEY_DATA.christmasLetter;
  document.getElementById("archiveLetterTitle").textContent = letter.title;
  document.getElementById("archiveLetterSign").textContent = letter.signature;
  document.getElementById("modalLetterTitle").textContent = letter.title;
  document.getElementById("modalLetterSign").textContent = letter.signature;

  ["archiveLetterBody", "modalLetterBody"].forEach((id) => {
    const el = document.getElementById(id);
    el.innerHTML = "";
    letter.paragraphs.forEach((txt) => {
      const p = document.createElement("p");
      p.textContent = txt;
      el.appendChild(p);
    });
  });
}

/* --- ARCHIVO DEL VIAJE (LOOKBOOK SEPARADO) --- */
function buildArchiveLookbook() {
  const container = document.getElementById("archiveChapters");
  container.innerHTML = "";

  JOURNEY_DATA.stops.forEach((stop) => {
    const chapter = document.createElement("article");
    chapter.className = "chapter";

    chapter.innerHTML = `
      <div class="chapter-head">
        <div>
          <div class="chapter-kicker">0${stop.number} — ${stop.country}</div>
          <h3 class="chapter-title serif">${stop.city}</h3>
        </div>
        <p class="chapter-summary">${stop.summary}</p>
      </div>
      <div class="chapter-grid"></div>
    `;

    const grid = chapter.querySelector(".chapter-grid");
    stop.photos.forEach((item, idx) => {
      const card = document.createElement("div");
      card.className = `chapter-item ${idx === 0 ? "hero" : ""}`;
      const isVideo = item.type === "video" || item.src.toLowerCase().endsWith(".mp4");

      if (isVideo) {
        const vid = document.createElement("video");
        vid.src = item.src;
        vid.controls = true;
        vid.playsInline = true;
        vid.preload = "metadata";
        card.appendChild(vid);
      } else {
        const img = document.createElement("img");
        img.src = item.src;
        img.alt = item.caption || stop.city;
        img.loading = "lazy";
        img.onclick = () => openLightbox(stop.photos, idx);
        card.appendChild(img);
      }

      const cap = document.createElement("div");
      cap.className = "chapter-caption";
      cap.innerHTML = `
        <span class="chapter-caption-text serif">${item.caption || ""}</span>
        <span class="chapter-caption-date">${item.date || ""}</span>
      `;
      card.appendChild(cap);
      grid.appendChild(card);
    });

    container.appendChild(chapter);
  });
}

/* --- SIMULACIÓN AR SOBRE OBSIDIANA --- */
function buildSimScene() {
  const routeLayer = document.getElementById("simRouteLayer");
  const beaconsLayer = document.getElementById("simBeaconsLayer");
  routeLayer.innerHTML = "";
  beaconsLayer.innerHTML = "";

  const pts = [
    ...JOURNEY_DATA.stops.map((s) => ({ x: s.u * 100, y: s.v * 100 })),
    { x: JOURNEY_DATA.christmasLetter.u * 100, y: JOURNEY_DATA.christmasLetter.v * 100 }
  ];

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = Math.min(pts[i].y, pts[i + 1].y) - 7;
    d += ` Q ${mx} ${my} ${pts[i + 1].x} ${pts[i + 1].y}`;
  }

  routeLayer.innerHTML = `
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%;overflow:visible;">
      <path d="${d}" fill="none" stroke="#B5945B" stroke-width="0.35" opacity="0.65" />
    </svg>
    <div id="simTraveler" class="sim-traveler hidden"></div>
  `;

  JOURNEY_DATA.stops.forEach((stop) => {
    const btn = document.createElement("button");
    btn.className = "sim-beacon";
    btn.dataset.stopId = stop.id;
    btn.style.left = `${stop.u * 100}%`;
    btn.style.top = `${stop.v * 100}%`;
    btn.title = stop.city;
    btn.innerHTML = `<span class="sim-beacon-ring"></span><span class="sim-beacon-core"></span>`;
    btn.onclick = () => {
      stopSimTour();
      openSimShowcase(stop);
    };
    beaconsLayer.appendChild(btn);
  });

  const letter = JOURNEY_DATA.christmasLetter;
  const planeBtn = document.createElement("button");
  planeBtn.className = "sim-beacon";
  planeBtn.style.left = `${letter.u * 100}%`;
  planeBtn.style.top = `${letter.v * 100}%`;
  planeBtn.title = "Carta de Navidad";
  planeBtn.innerHTML = `<span class="sim-beacon-ring"></span><span class="sim-beacon-core"></span>`;
  planeBtn.onclick = () => {
    stopSimTour();
    closeSimShowcase();
    letterModal.classList.remove("hidden");
  };
  beaconsLayer.appendChild(planeBtn);
}

function openSimShowcase(stop) {
  if (!stop) return;
  simActiveStopId = stop.id;
  const firstPhoto = stop.photos?.[0];
  simShowcaseImg.src = firstPhoto?.src || "";
  simShowcaseImg.alt = stop.city;
  simShowcaseDate.textContent = (firstPhoto?.date || stop.country).toUpperCase();
  simShowcaseTitle.textContent = `0${stop.number}  ${stop.city}`;

  document.querySelectorAll(".sim-beacon[data-stop-id]").forEach((b) => {
    b.classList.toggle("active", b.dataset.stopId === stop.id);
  });

  simShowcase.classList.remove("hidden");
  // Re-disparar animación elegante de vitrina
  simShowcase.style.animation = "none";
  void simShowcase.offsetWidth;
  simShowcase.style.animation = "";
}

function closeSimShowcase() {
  simActiveStopId = null;
  simShowcase.classList.add("hidden");
  document.querySelectorAll(".sim-beacon.active").forEach((b) => b.classList.remove("active"));
}

function setTourButtonState(running) {
  btnArTour.textContent = running ? "Detener" : "Recorrer";
  btnArTour.classList.toggle("active", running);
}

function startSimTour() {
  const traveler = document.getElementById("simTraveler");
  if (!traveler) return;

  const stops = JOURNEY_DATA.stops;
  const pts = [
    ...stops.map((s) => ({ x: s.u * 100, y: s.v * 100 })),
    { x: JOURNEY_DATA.christmasLetter.u * 100, y: JOURNEY_DATA.christmasLetter.v * 100 }
  ];

  simTourRunning = true;
  simTourIndex = 0;
  simTourPhase = "dwell";
  simTourTimer = 0;
  simTourLastTime = performance.now();
  setTourButtonState(true);

  traveler.style.left = `${pts[0].x}%`;
  traveler.style.top = `${pts[0].y}%`;
  traveler.classList.remove("hidden");
  openSimShowcase(stops[0]);

  function tick(now) {
    if (!simTourRunning || currentView !== "sim") return;
    const dt = Math.max(0, Math.min((now - simTourLastTime) / 1000, 0.05));
    simTourLastTime = now;
    simTourTimer += dt;

    if (simTourPhase === "dwell") {
      if (simTourTimer >= 3.2) {
        simTourTimer = 0;
        closeSimShowcase();
        simTourPhase = simTourIndex < stops.length - 1 ? "glide" : "toPlane";
      }
    } else if (simTourPhase === "glide") {
      const p0 = pts[simTourIndex];
      const p1 = pts[simTourIndex + 1];
      const mx = (p0.x + p1.x) / 2;
      const my = Math.min(p0.y, p1.y) - 7;
      const u = Math.min(simTourTimer / 1.15, 1);
      const e = u * u * (3 - 2 * u);
      const inv = 1 - e;
      const x = inv * inv * p0.x + 2 * inv * e * mx + e * e * p1.x;
      const y = inv * inv * p0.y + 2 * inv * e * my + e * e * p1.y;
      traveler.style.left = `${x}%`;
      traveler.style.top = `${y}%`;

      if (u >= 1) {
        simTourIndex += 1;
        simTourPhase = "dwell";
        simTourTimer = 0;
        openSimShowcase(stops[simTourIndex]);
      }
    } else if (simTourPhase === "toPlane") {
      const p0 = pts[pts.length - 2];
      const p1 = pts[pts.length - 1];
      const mx = (p0.x + p1.x) / 2;
      const my = Math.min(p0.y, p1.y) - 7;
      const u = Math.min(simTourTimer / 1.2, 1);
      const e = u * u * (3 - 2 * u);
      const inv = 1 - e;
      const x = inv * inv * p0.x + 2 * inv * e * mx + e * e * p1.x;
      const y = inv * inv * p0.y + 2 * inv * e * my + e * e * p1.y;
      traveler.style.left = `${x}%`;
      traveler.style.top = `${y}%`;

      if (u >= 1) {
        stopSimTour();
        letterModal.classList.remove("hidden");
        return;
      }
    }

    simTourRaf = requestAnimationFrame(tick);
  }

  simTourRaf = requestAnimationFrame(tick);
}

function stopSimTour() {
  simTourRunning = false;
  simTourPhase = "idle";
  if (simTourRaf) {
    cancelAnimationFrame(simTourRaf);
    simTourRaf = null;
  }
  const traveler = document.getElementById("simTraveler");
  if (traveler) traveler.classList.add("hidden");
  setTourButtonState(false);
}

simArView.addEventListener("pointermove", (e) => {
  if (currentView !== "sim") return;
  const rect = simArView.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / rect.width - 0.5;
  const ny = (e.clientY - rect.top) / rect.height - 0.5;
  simStage.style.transform = `rotateY(${(nx * 7).toFixed(2)}deg) rotateX(${(-ny * 7).toFixed(2)}deg)`;
});
simArView.addEventListener("pointerleave", () => {
  simStage.style.transform = "rotateY(0deg) rotateX(0deg)";
});

/* --- LIGHTBOX PANTALLA COMPLETA --- */
function stopLbVideo() {
  lbVideo.pause();
  lbVideo.removeAttribute("src");
  lbVideo.load();
}

function renderLightbox() {
  if (!lbItems.length) return;
  const item = lbItems[lbIndex % lbItems.length];
  const isVideo = item.type === "video" || item.src.toLowerCase().endsWith(".mp4");

  stopLbVideo();

  if (isVideo) {
    lbImg.classList.add("hidden");
    lbVideo.classList.remove("hidden");
    lbVideo.src = item.src;
  } else {
    lbVideo.classList.add("hidden");
    lbImg.classList.remove("hidden");
    lbImg.src = item.src;
    lbImg.alt = item.caption || "";
  }

  lbCaption.textContent = item.caption || "";
  lbDate.textContent = item.date || "";
  lbCounter.textContent = `${lbIndex + 1} / ${lbItems.length}`;
}

function openLightbox(items, startIndex = 0) {
  if (!items?.length) return;
  lbItems = items;
  lbIndex = startIndex;
  renderLightbox();
  lightboxModal.classList.remove("hidden");
}

function closeLightbox() {
  stopLbVideo();
  lightboxModal.classList.add("hidden");
}

/* --- NAVEGACIÓN ENTRE VISTAS --- */
function hideAllViews() {
  landingView.classList.add("hidden");
  arHud.classList.add("hidden");
  arView.classList.add("hidden");
  simArView.classList.add("hidden");
  archiveView.classList.add("hidden");
  closeSimShowcase();
  stopSimTour();
  arExperience?.stop();
  document.body.style.overflow = "";
}

function showLanding() {
  hideAllViews();
  currentView = "landing";
  landingView.classList.remove("hidden");
}

function showArchive() {
  hideAllViews();
  currentView = "archive";
  archiveView.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "instant" });
}

function showSimAR() {
  hideAllViews();
  currentView = "sim";
  document.body.style.overflow = "hidden";
  simArView.classList.remove("hidden");
  arHud.classList.remove("hidden");
  setTourButtonState(false);
}

async function showRealAR() {
  try {
    const check = await fetch("./assets/target.mind", { method: "HEAD" });
    if (!check.ok) {
      missingTargetModal.classList.remove("hidden");
      return;
    }
  } catch {
    missingTargetModal.classList.remove("hidden");
    return;
  }

  hideAllViews();
  currentView = "ar";
  document.body.style.overflow = "hidden";
  arView.classList.remove("hidden");
  arHud.classList.remove("hidden");
  scanGuide.classList.remove("hidden");
  setTourButtonState(false);

  if (!arExperience) {
    arExperience = new ARExperience({
      container: document.getElementById("ar-container"),
      journeyData: JOURNEY_DATA,
      onOpenGallery: (stopId) => {
        const stop = JOURNEY_DATA.stops.find((s) => s.id === stopId);
        if (stop) openLightbox(stop.photos, 0);
      },
      onOpenLetter: () => letterModal.classList.remove("hidden"),
      onTargetFound: () => scanGuide.classList.add("hidden"),
      onTargetLost: () => scanGuide.classList.remove("hidden"),
      onTourStateChange: (running) => setTourButtonState(running)
    });
  }

  try {
    await arExperience.start();
  } catch (err) {
    console.error("Error al iniciar cámara AR:", err);
    showSimAR();
  }
}

/* --- EVENTOS --- */
document.getElementById("btnStartAR").onclick = showRealAR;
document.getElementById("btnOpenArchive").onclick = showArchive;
document.getElementById("btnStartSimAR").onclick = showSimAR;

document.getElementById("btnArBack").onclick = showLanding;
document.getElementById("btnArchiveBack").onclick = showLanding;
document.getElementById("btnArchiveToAR").onclick = showRealAR;

btnArTour.onclick = () => {
  if (currentView === "ar") {
    arExperience?.toggleTour();
  } else if (currentView === "sim") {
    if (simTourRunning) {
      stopSimTour();
      closeSimShowcase();
    } else {
      startSimTour();
    }
  }
};

document.getElementById("simShowcaseClose").onclick = (e) => {
  e.stopPropagation();
  stopSimTour();
  closeSimShowcase();
};

simShowcaseAction.onclick = (e) => {
  e.stopPropagation();
  const stop = JOURNEY_DATA.stops.find((s) => s.id === simActiveStopId);
  if (stop) {
    stopSimTour();
    openLightbox(stop.photos, 0);
  }
};
simShowcaseImg.onclick = simShowcaseAction.onclick;

document.getElementById("btnCloseLightbox").onclick = closeLightbox;
document.getElementById("btnPrevPhoto").onclick = () => {
  if (!lbItems.length) return;
  lbIndex = (lbIndex - 1 + lbItems.length) % lbItems.length;
  renderLightbox();
};
document.getElementById("btnNextPhoto").onclick = () => {
  if (!lbItems.length) return;
  lbIndex = (lbIndex + 1) % lbItems.length;
  renderLightbox();
};

document.getElementById("btnCloseLetter").onclick = () => letterModal.classList.add("hidden");
document.getElementById("btnCloseMissing").onclick = () => missingTargetModal.classList.add("hidden");
document.getElementById("btnFallbackToSim").onclick = () => {
  missingTargetModal.classList.add("hidden");
  showSimAR();
};

[lightboxModal, letterModal, missingTargetModal].forEach((overlay) => {
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) {
      if (overlay === lightboxModal) stopLbVideo();
      overlay.classList.add("hidden");
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (lightboxModal.classList.contains("hidden")) return;
  if (e.key === "Escape") closeLightbox();
  if (e.key === "ArrowLeft") document.getElementById("btnPrevPhoto").click();
  if (e.key === "ArrowRight") document.getElementById("btnNextPhoto").click();
});

// Inicializar
initEditorialTexts();
buildArchiveLookbook();
buildSimScene();
