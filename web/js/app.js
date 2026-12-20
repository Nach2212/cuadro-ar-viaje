import { JOURNEY_DATA } from "./memories.js?v=12";
import { ARExperience, toThumbSrc } from "./ar-scene.js?v=12";
import { GlobeExperience } from "./globe-scene.js?v=12";

// Arnés de cámara sintética SOLO en localhost (?testcam=1) para pruebas automatizadas reales de MindAR
(function installLocalTestCameraIfRequested() {
  const host = window.location.hostname;
  if (host !== "localhost" && host !== "127.0.0.1") return;
  const params = new URLSearchParams(window.location.search);
  if (params.get("testcam") !== "1") return;

  const cv = document.createElement("canvas");
  cv.width = 640;
  cv.height = 480;
  const ctx = cv.getContext("2d");
  const targetImg = new Image();
  targetImg.src = "./assets/target-cuadro.jpg";
  let frame = 0;

  function drawSyntheticCameraFrame() {
    frame += 1;
    ctx.fillStyle = "#26231f";
    ctx.fillRect(0, 0, 640, 480);

    if (targetImg.complete && targetImg.naturalWidth > 0) {
      // Micro-temblor de mano realista + destello/salto aislado cada 75 frames para probar el anti-saltos
      const spike = frame % 75 === 0 ? 14 : 0;
      const jx = Math.sin(frame * 0.23) * 2.2 + spike;
      const jy = Math.cos(frame * 0.19) * 1.8 - spike * 0.6;
      const w = 456;
      const h = 342;
      const x = (640 - w) * 0.5 + jx;
      const y = (480 - h) * 0.5 + jy;

      ctx.fillStyle = "#171513";
      ctx.fillRect(x - 10, y - 10, w + 20, h + 20);
      ctx.drawImage(targetImg, x, y, w, h);

      // Reflejo diagonal suave simulando el vidrio del marco
      const glare = ctx.createLinearGradient(x, y, x + w, y + h);
      glare.addColorStop(0, "rgba(255,255,255,0)");
      glare.addColorStop(0.48, "rgba(255,255,255,0.08)");
      glare.addColorStop(0.55, "rgba(255,255,255,0)");
      ctx.fillStyle = glare;
      ctx.fillRect(x, y, w, h);
    }
    requestAnimationFrame(drawSyntheticCameraFrame);
  }
  drawSyntheticCameraFrame();

  if (!navigator.mediaDevices) navigator.mediaDevices = {};
  navigator.mediaDevices.getUserMedia = async () => cv.captureStream(30);
})();

let arExperience = null;
let globeExperience = null;
let selectedGlobeStop = null;
let currentView = "landing"; // "landing" | "camera" | "preview" | "archive"
let targetLostTimer = null;
let targetLocked = false;
let archiveBuilt = false;

let lbItems = [];
let lbIndex = 0;

const landingView = document.getElementById("landingView");
const arHud = document.getElementById("arHud");
const arView = document.getElementById("arView");
const archiveView = document.getElementById("archiveView");

const globeStage = document.getElementById("globeStage");
const globeStopsNav = document.getElementById("globeStopsNav");
const globeStopCard = document.getElementById("globeStopCard");
const globeStopThumb = document.getElementById("globeStopThumb");
const globeStopCity = document.getElementById("globeStopCity");
const globeStopMeta = document.getElementById("globeStopMeta");
const globeStopCta = document.getElementById("globeStopCta");
const landingPrompt = document.getElementById("landingPrompt");

const btnArLetter = document.getElementById("btnArLetter");
const btnArPin = document.getElementById("btnArPin");
const arTrackBadge = document.getElementById("arTrackBadge");
const arTrackText = document.getElementById("arTrackText");
const scanGuide = document.getElementById("scanGuide");
const arBottomHint = document.getElementById("arBottomHint");
const arOrbitHint = document.getElementById("arOrbitHint");

const lightboxModal = document.getElementById("lightboxModal");
const lbImg = document.getElementById("lbImg");
const lbVideo = document.getElementById("lbVideo");
const lbDate = document.getElementById("lbDate");
const lbCounter = document.getElementById("lbCounter");

const letterModal = document.getElementById("letterModal");
const missingTargetModal = document.getElementById("missingTargetModal");

function initTexts() {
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

function initLandingGlobe() {
  const shortLabels = {
    bogota: "Bogotá",
    mexico: "México",
    hollywood: "Hollywood",
    tokio: "Tokio",
    rio: "Río"
  };

  globeStopsNav.innerHTML = "";
  JOURNEY_DATA.stops.forEach((stop) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "globe-stop-pill";
    btn.dataset.stopId = stop.id;
    btn.textContent = shortLabels[stop.id] || stop.city;
    btn.onclick = () => {
      if (selectedGlobeStop?.id === stop.id) {
        globeExperience?.focusStop(null);
      } else {
        globeExperience?.focusStop(stop.id);
      }
    };
    globeStopsNav.appendChild(btn);
  });

  globeStopCard.onclick = () => {
    if (selectedGlobeStop) {
      openLightbox(selectedGlobeStop.photos, 0);
    }
  };

  globeExperience = new GlobeExperience({
    container: globeStage,
    journeyData: JOURNEY_DATA,
    onSelectStop: (stop) => {
      selectedGlobeStop = stop;
      globeStopsNav.querySelectorAll(".globe-stop-pill").forEach((pill) => {
        pill.classList.toggle("active", pill.dataset.stopId === stop?.id);
      });

      if (stop) {
        const firstImg = stop.photos.find((p) => !p.src.toLowerCase().endsWith(".mp4")) || stop.photos[0];
        globeStopThumb.src = toThumbSrc(firstImg.src);
        globeStopThumb.alt = stop.city;
        globeStopCity.textContent = `${stop.city}, ${stop.country}`;
        globeStopMeta.textContent = stop.dateRange;
        globeStopCta.textContent = `Ver ${stop.photos.length} recuerdos →`;
        globeStopCard.classList.remove("hidden");
        landingPrompt.classList.add("hidden");
      } else {
        globeStopCard.classList.add("hidden");
        landingPrompt.classList.remove("hidden");
      }
    }
  });

  globeExperience.init();
}

/* --- ARCHIVO FOTOGRÁFICO MOBILE-FIRST --- */
function buildArchiveLookbook() {
  const nav = document.getElementById("archiveNav");
  const container = document.getElementById("archiveChapters");
  nav.innerHTML = "";
  container.innerHTML = "";

  JOURNEY_DATA.stops.forEach((stop) => {
    const link = document.createElement("a");
    link.href = `#chapter-${stop.id}`;
    link.textContent = stop.city;
    link.onclick = (e) => {
      e.preventDefault();
      document.getElementById(`chapter-${stop.id}`)?.scrollIntoView({ behavior: "smooth" });
    };
    nav.appendChild(link);

    const chapter = document.createElement("article");
    chapter.className = "chapter";
    chapter.id = `chapter-${stop.id}`;
    chapter.innerHTML = `
      <div class="chapter-header">
        <h2 class="chapter-city serif">${stop.city}</h2>
        <span class="chapter-date">${stop.dateRange}</span>
      </div>
      <div class="chapter-masonry"></div>
    `;

    const masonry = chapter.querySelector(".chapter-masonry");
    stop.photos.forEach((item, idx) => {
      const wrap = document.createElement("div");
      wrap.className = "chapter-media";
      const isVideo = item.type === "video" || item.src.toLowerCase().endsWith(".mp4");

      if (isVideo) {
        const vid = document.createElement("video");
        vid.src = item.src;
        vid.controls = true;
        vid.playsInline = true;
        // Evitar descarga de decenas de MB de video hasta que el usuario pulse reproducir
        vid.preload = "none";
        if (stop.photos[0]?.src && !stop.photos[0].src.toLowerCase().endsWith(".mp4")) {
          vid.poster = stop.photos[0].src;
        }
        wrap.appendChild(vid);
      } else {
        const img = document.createElement("img");
        img.src = item.src;
        img.alt = stop.city;
        img.loading = "lazy";
        img.decoding = "async";
        img.onclick = () => openLightbox(stop.photos, idx);
        wrap.appendChild(img);
      }
      masonry.appendChild(wrap);
    });

    container.appendChild(chapter);
  });

  const letterLink = document.createElement("a");
  letterLink.href = "#chapter-carta";
  letterLink.textContent = "Carta";
  letterLink.onclick = (e) => {
    e.preventDefault();
    document.getElementById("chapter-carta")?.scrollIntoView({ behavior: "smooth" });
  };
  nav.appendChild(letterLink);
}

/* --- LIGHTBOX --- */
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
    lbImg.alt = item.date || "";
  }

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

function setPinButtonState(pinned) {
  btnArPin.textContent = pinned ? "Soltar vista" : "Fijar vista";
  btnArPin.classList.toggle("active", pinned);
  if (currentView === "camera") {
    arTrackBadge.classList.toggle("locked", pinned || targetLocked);
    arTrackText.textContent = pinned ? "Vista fijada" : targetLocked ? "Cuadro fijado" : "Buscando cuadro";
  }
}

function setTrackBadgeState(locked) {
  targetLocked = locked;
  if (currentView !== "camera") {
    arTrackBadge.classList.add("hidden");
    return;
  }
  const pinned = Boolean(arExperience?.isViewPinned());
  arTrackBadge.classList.remove("hidden");
  arTrackBadge.classList.toggle("locked", locked || pinned);
  arTrackText.textContent = pinned ? "Vista fijada" : locked ? "Cuadro fijado" : "Buscando cuadro";
}

function updateBottomBar() {
  if (currentView !== "camera" && currentView !== "preview") {
    arBottomHint.classList.add("hidden");
    return;
  }
  arBottomHint.classList.remove("hidden");

  if (currentView === "camera") {
    btnArPin.classList.remove("hidden");
    arOrbitHint.classList.add("hidden");
  } else {
    btnArPin.classList.add("hidden");
    arOrbitHint.classList.remove("hidden");
  }
}

/* --- NAVEGACIÓN --- */
function hideAllViews() {
  if (targetLostTimer) {
    clearTimeout(targetLostTimer);
    targetLostTimer = null;
  }
  targetLocked = false;
  landingView.classList.add("hidden");
  arHud.classList.add("hidden");
  arTrackBadge.classList.add("hidden");
  arView.classList.add("hidden");
  archiveView.classList.add("hidden");
  scanGuide.classList.add("hidden");
  arBottomHint.classList.add("hidden");
  arExperience?.stop();
  globeExperience?.pause();
  document.body.style.overflow = "";
}

function showLanding() {
  hideAllViews();
  currentView = "landing";
  landingView.classList.remove("hidden");
  requestAnimationFrame(() => globeExperience?.resume());
}

function showArchive() {
  hideAllViews();
  if (!archiveBuilt) {
    buildArchiveLookbook();
    archiveBuilt = true;
  }
  currentView = "archive";
  archiveView.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "instant" });
}

function ensureARInstance() {
  if (arExperience) return arExperience;
  arExperience = new ARExperience({
    container: document.getElementById("ar-container"),
    journeyData: JOURNEY_DATA,
    onOpenGallery: (stopId, photoIndex = 0) => {
      const stop = JOURNEY_DATA.stops.find((s) => s.id === stopId);
      if (stop) openLightbox(stop.photos, photoIndex);
    },
    onOpenLetter: () => letterModal.classList.remove("hidden"),
    onTargetFound: () => {
      if (targetLostTimer) {
        clearTimeout(targetLostTimer);
        targetLostTimer = null;
      }
      setTrackBadgeState(true);
      scanGuide.classList.add("hidden");
      updateBottomBar();
    },
    onTargetLost: () => {
      if (targetLostTimer) clearTimeout(targetLostTimer);
      targetLostTimer = setTimeout(() => {
        if (currentView === "camera") {
          setTrackBadgeState(false);
          scanGuide.classList.remove("hidden");
          updateBottomBar();
        }
      }, 420);
    },
    onPinStateChange: (pinned) => {
      setPinButtonState(pinned);
      if (pinned) scanGuide.classList.add("hidden");
    }
  });
  return arExperience;
}

async function startAR(mode) {
  hideAllViews();
  currentView = mode; // "camera" | "preview"
  document.body.style.overflow = "hidden";
  arView.classList.remove("hidden");
  arHud.classList.remove("hidden");
  setPinButtonState(false);

  if (mode === "camera") {
    setTrackBadgeState(false);
    scanGuide.classList.remove("hidden");
    updateBottomBar();
  } else {
    arTrackBadge.classList.add("hidden");
    updateBottomBar();
  }

  const engine = ensureARInstance();
  try {
    await engine.start(mode);
  } catch (err) {
    console.error("Error al iniciar escena AR:", err);
    if (mode === "camera") {
      await startAR("preview");
    }
  }
}

/* --- EVENTOS --- */
document.getElementById("btnStartAR").onclick = () => startAR("camera");
document.getElementById("btnStartSimAR").onclick = () => startAR("preview");
document.getElementById("btnOpenArchive").onclick = showArchive;
document.getElementById("btnLandingLetter").onclick = () => letterModal.classList.remove("hidden");

document.getElementById("btnArBack").onclick = showLanding;
document.getElementById("btnArchiveBack").onclick = showLanding;
document.getElementById("btnArchiveToAR").onclick = () => startAR("camera");

btnArPin.onclick = () => {
  arExperience?.togglePinView();
};

btnArLetter.onclick = () => {
  if (currentView === "camera" && !targetLocked && !arExperience?.isViewPinned()) {
    arExperience?.setPinView(true);
  }
  if (arExperience) {
    arExperience.triggerOpenLetter();
  } else {
    letterModal.classList.remove("hidden");
  }
};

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
  startAR("preview");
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

initTexts();
initLandingGlobe();

// Pre-cargar target.mind y miniaturas en segundo plano sin bloquear el globo 3D
const scheduleWarmup = window.requestIdleCallback || ((cb) => setTimeout(cb, 800));
scheduleWarmup(() => {
  ARExperience.preloadAssets(JOURNEY_DATA);
});
