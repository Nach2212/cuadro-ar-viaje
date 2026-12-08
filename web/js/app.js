import { JOURNEY_DATA } from "./memories.js";
import { ARExperience } from "./ar-scene.js";

let arExperience = null;
let currentMode = "welcome"; // "welcome" | "ar" | "gallery"

const visitedStops = new Set();
let tourRaf = null;
let tourStartTime = 0;

let activeStop = null;
let activeSubIndex = 0;
let activePhotoIndex = 0;

const welcomeScreen = document.getElementById("welcomeScreen");
const hudTop = document.getElementById("hudTop");
const arView = document.getElementById("arView");
const galleryView = document.getElementById("galleryView");
const quickStrip = document.getElementById("quickStrip");

const statusPill = document.getElementById("statusPill");
const statusDot = document.getElementById("statusDot");
const statusText = document.getElementById("statusText");
const scanGuide = document.getElementById("scanGuide");
const passportPill = document.getElementById("passportPill");
const passportToast = document.getElementById("passportToast");
const btnFlyRoute = document.getElementById("btnFlyRoute");

const memoryModal = document.getElementById("memoryModal");
const modalBadge = document.getElementById("modalBadge");
const modalTitle = document.getElementById("modalTitle");
const modalSummary = document.getElementById("modalSummary");
const tokyoSubPills = document.getElementById("tokyoSubPills");
const polaroidImg = document.getElementById("polaroidImg");
const polaroidVideo = document.getElementById("polaroidVideo");
const polaroidCaption = document.getElementById("polaroidCaption");
const polaroidDate = document.getElementById("polaroidDate");
const photoCounter = document.getElementById("photoCounter");
const thumbStrip = document.getElementById("thumbStrip");

const letterModal = document.getElementById("letterModal");
const missingTargetModal = document.getElementById("missingTargetModal");

function makeMonogramSvg(label, indexNum = "") {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
      <rect width="800" height="600" fill="#F3EDE2"/>
      <rect x="34" y="34" width="732" height="532" fill="none" stroke="#1D2D44" stroke-opacity="0.16" stroke-width="2"/>
      <circle cx="400" cy="240" r="64" fill="#B84A39" opacity="0.12"/>
      <text x="400" y="252" text-anchor="middle" font-family="Georgia, serif" font-size="30" fill="#B84A39">${indexNum}</text>
      <text x="400" y="330" text-anchor="middle" font-family="Georgia, serif" font-style="italic" font-size="36" fill="#1D2D44">${label}</text>
      <text x="400" y="376" text-anchor="middle" font-family="sans-serif" font-size="14" letter-spacing="3" fill="#5B697D">CARGA TUS FOTOS EN EDITOR.HTML</text>
    </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function initTexts() {
  document.getElementById("welcomeTitle").textContent = JOURNEY_DATA.meta.title;
  document.getElementById("welcomeSubtitle").textContent = JOURNEY_DATA.meta.subtitle;
  document.getElementById("welcomeText").textContent = JOURNEY_DATA.meta.welcomeMessage;

  const letter = JOURNEY_DATA.christmasLetter;
  document.getElementById("letterTitle").textContent = letter.title;
  document.getElementById("letterSignature").textContent = letter.signature;

  const bodyEl = document.getElementById("letterBody");
  bodyEl.innerHTML = "";
  letter.paragraphs.forEach((p) => {
    const el = document.createElement("p");
    el.textContent = p;
    bodyEl.appendChild(el);
  });
}

function updatePassportUI() {
  const count = visitedStops.size;
  const total = JOURNEY_DATA.stops.length;
  passportPill.textContent = `${count} / ${total} descubiertos`;

  document.querySelectorAll(".beacon[data-stop-id]").forEach((btn) => {
    btn.classList.toggle("stamped", visitedStops.has(btn.dataset.stopId));
  });

  document.querySelectorAll(".quick-chip[data-stop-id]").forEach((chip) => {
    const id = chip.dataset.stopId;
    const stop = JOURNEY_DATA.stops.find((s) => s.id === id);
    if (!stop) return;
    const isStamped = visitedStops.has(id);
    chip.classList.toggle("stamped", isStamped);
    chip.textContent = isStamped ? `✓ ${stop.city}` : stop.city;
  });

  if (count === total) {
    passportToast.classList.remove("hidden");
  }
}

function markStopVisited(id) {
  if (!JOURNEY_DATA.stops.some((s) => s.id === id)) return;
  visitedStops.add(id);
  updatePassportUI();
  arExperience?.markStopVisited(id);
}

function buildQuickStrip() {
  quickStrip.innerHTML = "";
  JOURNEY_DATA.stops.forEach((stop) => {
    const btn = document.createElement("button");
    btn.className = "quick-chip";
    btn.dataset.stopId = stop.id;
    btn.textContent = stop.city;
    btn.onclick = () => openStopById(stop.id);
    quickStrip.appendChild(btn);
  });

  const planeBtn = document.createElement("button");
  planeBtn.className = "quick-chip plane";
  planeBtn.textContent = "Carta de Navidad";
  planeBtn.onclick = openChristmasLetter;
  quickStrip.appendChild(planeBtn);
}

function buildGalleryOverlay() {
  const flightLayer = document.getElementById("galleryFlightLayer");
  const effectsLayer = document.getElementById("galleryEffectsLayer");
  const hotspotsEl = document.getElementById("galleryHotspots");
  const postcardsEl = document.getElementById("galleryPostcards");

  flightLayer.innerHTML = "";
  effectsLayer.innerHTML = "";
  hotspotsEl.innerHTML = "";
  postcardsEl.innerHTML = "";

  // Arco SVG fino entre las 5 paradas y el avión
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

  flightLayer.innerHTML = `
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%;overflow:visible;">
      <path d="${d}" fill="none" stroke="#C98A3A" stroke-width="0.4" stroke-dasharray="1.2 1.2" stroke-linecap="round" opacity="0.85" />
    </svg>
    <div id="tourPlane" class="tour-plane hidden">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="#FAF7F2" stroke="#1D2D44" stroke-width="1.5" stroke-linejoin="round">
        <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/>
      </svg>
    </div>
  `;

  // Orbes bokeh cálidos y hojas SVG momiji sobre Tokio (cero emojis)
  [54, 60, 66, 70].forEach((bx, idx) => {
    const orb = document.createElement("div");
    orb.className = "bokeh-orb";
    const size = 26 + (idx % 2) * 14;
    orb.style.width = `${size}px`;
    orb.style.height = `${size}px`;
    orb.style.left = `${bx}%`;
    orb.style.top = `${42 + (idx % 2) * 8}%`;
    orb.style.animationDelay = `${idx * 0.9}s`;
    effectsLayer.appendChild(orb);
  });

  const leafColors = ["#B84A39", "#C98A3A", "#A23E30"];
  for (let i = 0; i < 6; i++) {
    const leaf = document.createElement("div");
    leaf.className = "svg-leaf";
    leaf.style.left = `${53 + Math.random() * 19}%`;
    leaf.style.top = "14%";
    leaf.style.animationDuration = `${5 + Math.random() * 3.5}s`;
    leaf.style.animationDelay = `${-Math.random() * 4}s`;
    leaf.innerHTML = `<svg viewBox="0 0 24 24" fill="${leafColors[i % leafColors.length]}" opacity="0.85"><path d="M12 2L14 8L20 6L16 11L21 15L15 15L16 20L12 17L8 20L9 15L3 15L8 11L4 6L10 8Z"/></svg>`;
    effectsLayer.appendChild(leaf);
  }

  // Puntos de luz delicados + mini-postales 3D flotando sobre cada parada
  JOURNEY_DATA.stops.forEach((stop, idx) => {
    const beacon = document.createElement("button");
    beacon.className = "beacon";
    beacon.dataset.stopId = stop.id;
    beacon.style.left = `${stop.u * 100}%`;
    beacon.style.top = `${stop.v * 100}%`;
    beacon.title = stop.city;
    beacon.innerHTML = `<span class="beacon-ring"></span><span class="beacon-core"></span>`;
    beacon.onclick = () => openStopById(stop.id);
    hotspotsEl.appendChild(beacon);

    // Mini-postal 3D flotante con foto real (o monograma editorial)
    const firstPhoto = stop.subChapters?.length
      ? stop.subChapters[0].photos?.[0]?.src
      : stop.photos?.[0]?.src;

    const postcard = document.createElement("button");
    postcard.type = "button";
    postcard.className = "mini-postcard";
    postcard.dataset.stopId = stop.id;
    const clampedLeft = Math.min(Math.max(stop.u * 100, 10), 88);
    const tilt = idx % 2 === 0 ? "-2.5deg" : "2.5deg";
    postcard.style.left = `${clampedLeft}%`;
    postcard.style.top = `${Math.max(stop.v * 100 - 15, 16)}%`;
    postcard.style.transform = `translate(-50%, -50%) rotate(${tilt})`;
    postcard.style.animationDelay = `${idx * 0.65}s`;

    const imgEl = document.createElement("img");
    imgEl.className = "mini-postcard-img";
    imgEl.alt = stop.city;
    imgEl.onerror = () => {
      imgEl.onerror = null;
      imgEl.src = makeMonogramSvg(stop.city, `0${stop.number}`);
    };
    imgEl.src = firstPhoto || makeMonogramSvg(stop.city, `0${stop.number}`);

    const labelEl = document.createElement("div");
    labelEl.className = "mini-postcard-label";
    labelEl.textContent = stop.city;

    postcard.appendChild(imgEl);
    postcard.appendChild(labelEl);
    postcard.onclick = () => openStopById(stop.id);
    postcardsEl.appendChild(postcard);
  });

  // Punto de luz dorado sobre el avión (Carta de Navidad)
  const letter = JOURNEY_DATA.christmasLetter;
  const planeBeacon = document.createElement("button");
  planeBeacon.className = "beacon plane-beacon";
  planeBeacon.style.left = `${letter.u * 100}%`;
  planeBeacon.style.top = `${letter.v * 100}%`;
  planeBeacon.title = "Carta de Navidad";
  planeBeacon.innerHTML = `<span class="beacon-ring"></span><span class="beacon-core"></span>`;
  planeBeacon.onclick = openChristmasLetter;
  hotspotsEl.appendChild(planeBeacon);
}

function playGalleryTour() {
  if (tourRaf) cancelAnimationFrame(tourRaf);
  const planeEl = document.getElementById("tourPlane");
  if (!planeEl) return;

  const waypoints = [
    ...JOURNEY_DATA.stops.map((s) => ({ x: s.u * 100, y: s.v * 100, stop: s })),
    { x: JOURNEY_DATA.christmasLetter.u * 100, y: JOURNEY_DATA.christmasLetter.v * 100, stop: null }
  ];

  const duration = 5600;
  tourStartTime = performance.now();
  planeEl.classList.remove("hidden");
  let lastStopIndex = -1;

  function step(now) {
    const t = Math.max(0, Math.min((now - tourStartTime) / duration, 1));
    const totalSegs = waypoints.length - 1;
    const scaled = t * totalSegs;
    const seg = Math.min(Math.floor(scaled), totalSegs - 1);
    const localT = scaled - seg;

    const p0 = waypoints[seg];
    const p1 = waypoints[seg + 1];
    const mx = (p0.x + p1.x) / 2;
    const my = Math.min(p0.y, p1.y) - 7;

    const inv = 1 - localT;
    const x = inv * inv * p0.x + 2 * inv * localT * mx + localT * localT * p1.x;
    const y = inv * inv * p0.y + 2 * inv * localT * my + localT * localT * p1.y;
    const dx = 2 * inv * (mx - p0.x) + 2 * localT * (p1.x - mx);
    const dy = 2 * inv * (my - p0.y) + 2 * localT * (p1.y - my);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI + 45;

    planeEl.style.left = `${x}%`;
    planeEl.style.top = `${y}%`;
    planeEl.style.transform = `translate(-50%, -50%) rotate(${angle.toFixed(1)}deg)`;

    if (seg !== lastStopIndex && p0.stop) {
      lastStopIndex = seg;
      document.querySelectorAll(".mini-postcard").forEach((pc) => {
        pc.classList.toggle("active-highlight", pc.dataset.stopId === p0.stop.id);
      });
    }

    if (t < 1 && currentMode === "gallery") {
      tourRaf = requestAnimationFrame(step);
    } else {
      planeEl.classList.add("hidden");
      document.querySelectorAll(".mini-postcard").forEach((pc) => pc.classList.remove("active-highlight"));
      tourRaf = null;
    }
  }

  tourRaf = requestAnimationFrame(step);
}

const galleryStage = document.querySelector(".gallery-stage");
galleryView.addEventListener("pointermove", (e) => {
  if (currentMode !== "gallery" || !galleryStage) return;
  const rect = galleryView.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / rect.width - 0.5;
  const ny = (e.clientY - rect.top) / rect.height - 0.5;
  galleryStage.style.transform = `rotateY(${(nx * 9).toFixed(2)}deg) rotateX(${(-ny * 9).toFixed(2)}deg)`;
});
galleryView.addEventListener("pointerleave", () => {
  if (galleryStage) galleryStage.style.transform = "rotateY(0deg) rotateX(0deg)";
});

function stopViewerVideo() {
  if (!polaroidVideo) return;
  polaroidVideo.pause();
  polaroidVideo.removeAttribute("src");
  polaroidVideo.load();
}

function renderPolaroid() {
  if (!activeStop) return;

  let photos = activeStop.photos || [];
  let label = activeStop.city;

  if (activeStop.subChapters?.length) {
    const sub = activeStop.subChapters[activeSubIndex];
    photos = sub.photos;
    label = sub.title;
  }

  if (!photos.length) return;
  const item = photos[activePhotoIndex % photos.length];
  const isVideo = item.type === "video" || item.src.toLowerCase().endsWith(".mp4");

  stopViewerVideo();

  if (isVideo) {
    polaroidImg.classList.add("hidden");
    polaroidVideo.classList.remove("hidden");
    polaroidVideo.src = item.src;
  } else {
    polaroidVideo.classList.add("hidden");
    polaroidImg.classList.remove("hidden");
    polaroidImg.onerror = () => {
      polaroidImg.onerror = null;
      polaroidImg.src = makeMonogramSvg(label, `0${activeStop.number}`);
    };
    polaroidImg.src = item.src;
  }

  polaroidCaption.textContent = item.caption || "";
  polaroidDate.textContent = item.date || "";
  photoCounter.textContent = `${activePhotoIndex + 1} / ${photos.length}`;

  // Tira de miniaturas
  thumbStrip.innerHTML = "";
  photos.forEach((p, idx) => {
    const btn = document.createElement("button");
    btn.className = `thumb-item ${idx === activePhotoIndex ? "active" : ""}`;
    const thumbIsVideo = p.type === "video" || p.src.toLowerCase().endsWith(".mp4");
    if (thumbIsVideo) {
      btn.innerHTML = `<span class="thumb-video"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>`;
    } else {
      const tImg = document.createElement("img");
      tImg.onerror = () => {
        tImg.onerror = null;
        tImg.src = makeMonogramSvg(label, `0${idx + 1}`);
      };
      tImg.src = p.src;
      btn.appendChild(tImg);
    }
    btn.onclick = () => {
      activePhotoIndex = idx;
      renderPolaroid();
    };
    thumbStrip.appendChild(btn);
  });
}

function openStopById(id) {
  if (id === JOURNEY_DATA.christmasLetter.id) {
    openChristmasLetter();
    return;
  }

  const stop = JOURNEY_DATA.stops.find((s) => s.id === id);
  if (!stop) return;

  markStopVisited(id);

  activeStop = stop;
  activeSubIndex = 0;
  activePhotoIndex = 0;

  modalBadge.textContent = stop.badge;
  modalTitle.textContent = `${stop.city}, ${stop.country}`;
  modalSummary.textContent = stop.summary;

  if (stop.subChapters?.length) {
    tokyoSubPills.classList.remove("hidden");
    tokyoSubPills.innerHTML = "";
    stop.subChapters.forEach((sub, idx) => {
      const btn = document.createElement("button");
      btn.className = `sub-tab ${idx === 0 ? "active" : ""}`;
      btn.textContent = sub.label;
      btn.onclick = () => {
        activeSubIndex = idx;
        activePhotoIndex = 0;
        tokyoSubPills.querySelectorAll(".sub-tab").forEach((b, i) => {
          b.classList.toggle("active", i === idx);
        });
        renderPolaroid();
      };
      tokyoSubPills.appendChild(btn);
    });
  } else {
    tokyoSubPills.classList.add("hidden");
  }

  renderPolaroid();
  memoryModal.classList.remove("hidden");
}

function openChristmasLetter() {
  letterModal.classList.remove("hidden");
}

async function enterGalleryMode() {
  if (arExperience) arExperience.stop();
  currentMode = "gallery";
  welcomeScreen.classList.add("hidden");
  arView.classList.add("hidden");
  galleryView.classList.remove("hidden");
  hudTop.classList.remove("hidden");
  quickStrip.classList.remove("hidden");
  statusPill.classList.add("hidden");

  setTimeout(() => {
    if (currentMode === "gallery") playGalleryTour();
  }, 350);
}

async function enterARMode() {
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

  currentMode = "ar";
  welcomeScreen.classList.add("hidden");
  galleryView.classList.add("hidden");
  arView.classList.remove("hidden");
  hudTop.classList.remove("hidden");
  quickStrip.classList.remove("hidden");
  statusPill.classList.remove("hidden");

  statusDot.classList.remove("found");
  statusText.textContent = "Buscando cuadro…";
  scanGuide.classList.remove("hidden");

  if (!arExperience) {
    arExperience = new ARExperience({
      container: document.getElementById("ar-container"),
      journeyData: JOURNEY_DATA,
      onSelectPin: (id) => openStopById(id),
      onTargetFound: () => {
        statusDot.classList.add("found");
        statusText.textContent = "Cuadro activo · Toca una postal";
        scanGuide.classList.add("hidden");
      },
      onTargetLost: () => {
        statusDot.classList.remove("found");
        statusText.textContent = "Buscando cuadro…";
        scanGuide.classList.remove("hidden");
      }
    });
  }

  try {
    await arExperience.start();
  } catch (err) {
    console.error("Error al iniciar cámara AR:", err);
    await enterGalleryMode();
  }
}

function goHome() {
  if (arExperience) arExperience.stop();
  if (tourRaf) cancelAnimationFrame(tourRaf);
  stopViewerVideo();
  currentMode = "welcome";
  hudTop.classList.add("hidden");
  arView.classList.add("hidden");
  galleryView.classList.add("hidden");
  quickStrip.classList.add("hidden");
  memoryModal.classList.add("hidden");
  letterModal.classList.add("hidden");
  passportToast.classList.add("hidden");
  welcomeScreen.classList.remove("hidden");
}

document.getElementById("btnStartAR").onclick = enterARMode;
document.getElementById("btnStartGallery").onclick = enterGalleryMode;
document.getElementById("btnBackHome").onclick = goHome;

btnFlyRoute.onclick = () => {
  if (currentMode === "ar") {
    arExperience?.playFlightTour();
  } else {
    playGalleryTour();
  }
};

document.getElementById("btnCloseMemory").onclick = () => {
  stopViewerVideo();
  memoryModal.classList.add("hidden");
};
document.getElementById("btnCloseLetter").onclick = () => letterModal.classList.add("hidden");
document.getElementById("btnCloseMissing").onclick = () => missingTargetModal.classList.add("hidden");
document.getElementById("btnFallbackToGallery").onclick = () => {
  missingTargetModal.classList.add("hidden");
  enterGalleryMode();
};

document.getElementById("btnPrevPhoto").onclick = () => {
  if (!activeStop) return;
  const photos = activeStop.subChapters?.length
    ? activeStop.subChapters[activeSubIndex].photos
    : activeStop.photos;
  activePhotoIndex = (activePhotoIndex - 1 + photos.length) % photos.length;
  renderPolaroid();
};

document.getElementById("btnNextPhoto").onclick = () => {
  if (!activeStop) return;
  const photos = activeStop.subChapters?.length
    ? activeStop.subChapters[activeSubIndex].photos
    : activeStop.photos;
  activePhotoIndex = (activePhotoIndex + 1) % photos.length;
  renderPolaroid();
};

[memoryModal, letterModal, missingTargetModal].forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      stopViewerVideo();
      backdrop.classList.add("hidden");
    }
  });
});

initTexts();
buildQuickStrip();
buildGalleryOverlay();
updatePassportUI();
