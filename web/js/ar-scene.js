import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MindARThree } from "mind-ar-image-three";

const GLB_URLS = [
  "./models/bogota_toucan.glb",
  "./models/bogota_coffee.glb",
  "./models/mexico.glb",
  "./models/hollywood_camera.glb",
  "./models/tokio_torii.glb",
  "./models/tokio_shiba.glb",
  "./models/rio.glb",
  "./models/airplane.glb"
];

// Caché en memoria de plantillas GLB ya fusionadas por material (0 ms al reabrir AR)
const GLB_TEMPLATE_CACHE = new Map();
const SHARED_GLTF_LOADER = new GLTFLoader();

export function toThumbSrc(src) {
  return typeof src === "string" && src.startsWith("./photos/")
    ? src.replace("./photos/", "./photos/thumbs/")
    : src;
}

/**
 * Fusiona sub-mallas estáticas que comparten material en una sola geometría por material.
 * Reduce ~1.580 draw calls/frame (mexico.glb + rio.glb + tokio_torii.glb) a ~18 draw calls/frame.
 */
function batchStaticGlbScene(rootScene) {
  let hasSkinned = false;
  const meshes = [];
  rootScene.traverse((node) => {
    if (node.isSkinnedMesh || node.morphTargetInfluences?.length) hasSkinned = true;
    else if (node.isMesh && node.geometry && !Array.isArray(node.material)) meshes.push(node);
  });

  if (hasSkinned || meshes.length <= 4) return rootScene;

  try {
    rootScene.updateMatrixWorld(true);
    const invRoot = rootScene.matrixWorld.clone().invert();
    const buckets = new Map();

    for (const mesh of meshes) {
      let geo = mesh.geometry.clone();
      if (geo.index) geo = geo.toNonIndexed();

      const relMat = invRoot.clone().multiply(mesh.matrixWorld);
      geo.applyMatrix4(relMat);

      if (!geo.attributes.normal) geo.computeVertexNormals();

      const hasUv = Boolean(geo.attributes.uv);
      const hasColor = Boolean(geo.attributes.color);
      for (const attrName of Object.keys(geo.attributes)) {
        if (
          attrName !== "position" &&
          attrName !== "normal" &&
          attrName !== "uv" &&
          attrName !== "color"
        ) {
          geo.deleteAttribute(attrName);
        }
      }

      const key = `${mesh.material.uuid}|${hasUv ? 1 : 0}|${hasColor ? 1 : 0}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { material: mesh.material, geos: [] };
        buckets.set(key, bucket);
      }
      bucket.geos.push(geo);
    }

    const batchedRoot = new THREE.Group();
    for (const { material, geos } of buckets.values()) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (!merged) return rootScene;
      if (geos.length > 1) geos.forEach((g) => g.dispose());
      batchedRoot.add(new THREE.Mesh(merged, material));
    }
    return batchedRoot;
  } catch {
    return rootScene;
  }
}

export function loadCachedGlbTemplate(url) {
  if (!GLB_TEMPLATE_CACHE.has(url)) {
    const promise = SHARED_GLTF_LOADER.loadAsync(url)
      .then((gltf) => batchStaticGlbScene(gltf.scene))
      .catch((err) => {
        GLB_TEMPLATE_CACHE.delete(url);
        throw err;
      });
    GLB_TEMPLATE_CACHE.set(url, promise);
  }
  return GLB_TEMPLATE_CACHE.get(url);
}

/**
 * Motor WebAR espacial unificado (Three.js + GLTFLoader + MindAR):
 * - Carga de modelos .glb protegida por sessionId (100% confiable en cámara AR real)
 * - Estabilizador anti-saltos de 3 capas (mediana CV de 3 muestras + zona muerta magnética + slew-rate + Fijar vista)
 * - 5 monumentos 3D grandes sobre el eje central del cuadro (incluyendo Cristo Redentor 3D en Río)
 * - Constelación fotográfica espacial: las fotografías reales de cada país van apareciendo progresivamente
 *   arriba y abajo de su monumento correspondiente (sin ventanas flotantes intermedias)
 * - Emblema 3D del avión en la esquina superior derecha vinculado a "Abrir carta"
 */
export class ARExperience {
  constructor({
    container,
    journeyData,
    onOpenGallery,
    onOpenLetter,
    onTargetFound,
    onTargetLost,
    onPinStateChange
  }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onOpenGallery = onOpenGallery;
    this.onOpenLetter = onOpenLetter;
    this.onTargetFound = onTargetFound;
    this.onTargetLost = onTargetLost;
    this.onPinStateChange = onPinStateChange;

    this.mode = null; // "camera" | "preview"
    this.sessionId = 0;
    this.running = false;

    this.mindarThree = null;
    this.mindarAnchor = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.rootGroup = null;
    this.pinnedBackdrop = null;
    this.gltfLoader = new GLTFLoader();

    // Estabilizador anti-saltos (mediana CV + zona muerta magnética + slew-rate + retención por reflejo)
    this.isTrackingTarget = false;
    this.poseInitialized = false;
    this.isPinned = false;
    this.holdLostTimer = 0;
    this.holdGraceSeconds = 1.15;

    this.cvBuffer = [];
    this.filteredTargetPos = new THREE.Vector3();
    this.filteredTargetQuat = new THREE.Quaternion();
    this.filteredTargetScale = new THREE.Vector3(1, 1, 1);

    this.smoothPos = new THREE.Vector3();
    this.smoothQuat = new THREE.Quaternion();
    this.smoothScale = new THREE.Vector3(1, 1, 1);

    this._rawPos = new THREE.Vector3();
    this._rawQuat = new THREE.Quaternion();
    this._rawScale = new THREE.Vector3(1, 1, 1);

    this.clickableMeshes = [];
    this.landmarks = [];
    this.photoCards = [];
    this.disposableTextures = [];
    this.beacons = [];
    this.leaves = [];

    // Avión 3D de la esquina superior derecha ("Abrir carta")
    this.letterAirplaneGroup = null;
    this.airplaneBasePos = new THREE.Vector3(0.385, 0.165, 0.026);
    this.letterAnimActive = false;
    this.letterAnimTimer = 0;

    this.scanBeam = null;
    this.scanActive = false;
    this.scanProgress = 0;
    this.revealElapsed = 0;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;

    this.orbitTarget = { x: 0.05, y: 0.02 };
    this.orbitCurrent = { x: 0.05, y: 0.02 };
    this.previewDistance = 1.48;
    this.isDragging = false;
    this.dragMoved = false;
    this.lastPointer = { x: 0, y: 0 };

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onResize = this._handleResize.bind(this);
  }

  static preloadAssets(journeyData) {
    // Pre-calentar target.mind, cuadro base, modelos 3D fusionados y miniaturas 512px en segundo plano
    fetch("./assets/target.mind", { cache: "force-cache" }).catch(() => {});
    const bgImg = new Image();
    bgImg.src = "./assets/target-cuadro.jpg";

    GLB_URLS.forEach((url) => {
      loadCachedGlbTemplate(url).catch(() => {});
    });

    const thumbIndices = {
      bogota: [0, 1],
      mexico: [0, 1],
      hollywood: [0, 1],
      tokio: [0, 3],
      rio: [0, 1]
    };
    journeyData?.stops?.forEach((stop) => {
      (thumbIndices[stop.id] || [0]).forEach((idx) => {
        const item = stop.photos?.[idx];
        if (item?.src) {
          const im = new Image();
          im.decoding = "async";
          im.src = toThumbSrc(item.src);
        }
      });
    });
  }

  async start(mode = "camera") {
    if (this.running || this.mindarThree) this.stop();

    const sid = ++this.sessionId;
    this.running = true;
    this.mode = mode;

    try {
      if (mode === "camera") {
        await this._startCameraMode(sid);
      } else {
        await this._startPreviewMode(sid);
      }
    } catch (err) {
      if (sid === this.sessionId) {
        this.running = false;
      }
      throw err;
    }

    if (!this.running || sid !== this.sessionId || !this.renderer) return;

    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this._onPointerDown, { passive: true });
    dom.addEventListener("pointermove", this._onPointerMove, { passive: true });
    dom.addEventListener("pointerup", this._onPointerUp, { passive: true });
    window.addEventListener("resize", this._onResize);
  }

  async _startCameraMode(sid) {
    this.mindarThree = new MindARThree({
      container: this.container,
      imageTargetSrc: "./assets/target.mind",
      uiLoading: "no",
      uiScanning: "no",
      uiError: "no",
      maxTrack: 1,
      warmupTolerance: 6,
      missTolerance: 10,
      filterMinCF: 0.0008,
      filterBeta: 120
    });

    const { renderer, scene, camera } = this.mindarThree;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    // Limitar DPR a 2x en móviles Retina (3x) ahorra 55% de fill-rate GPU sin pérdida visual
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    this._addLights(scene);

    const anchor = this.mindarThree.addAnchor(0);
    this.mindarAnchor = anchor;

    this.rootGroup = new THREE.Group();
    this.rootGroup.visible = false;
    scene.add(this.rootGroup);

    this._buildPinnedBackdrop(this.rootGroup);
    this._buildDiorama(this.rootGroup, false, sid);

    anchor.onTargetUpdate = () => {
      if (!anchor.group.visible || this.isPinned) return;
      this._ingestCvMeasurement();
    };

    anchor.onTargetFound = () => {
      this.isTrackingTarget = true;
      this.holdLostTimer = 0;
      if (this.isPinned) return;

      const now = performance.now();
      const awayMs = this.lastLostAt ? now - this.lastLostAt : Infinity;

      if (!this.poseInitialized || awayMs > 5000) {
        this.cvBuffer = [];
        this._ingestCvMeasurement(true);
      }

      if (this.rootGroup) this.rootGroup.visible = true;
      this.onTargetFound?.();

      if (!this.hasBloomedOnce || awayMs > 12000) {
        this.hasBloomedOnce = true;
        this.triggerScanBloom();
      } else {
        this._showAllImmediately();
      }
    };

    anchor.onTargetLost = () => {
      this.isTrackingTarget = false;
      this.lastLostAt = performance.now();
      this.holdLostTimer = 0;
      if (this.isPinned) return;
    };

    await this.mindarThree.start();
    if (sid !== this.sessionId) return;

    this.clock.start();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._updateCameraPoseStabilizer(dt);
      this._animate(dt, this.clock.elapsedTime);
      renderer.render(scene, camera);
    });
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

  _showAllImmediately() {
    this.scanActive = false;
    this.revealElapsed = 10;
    if (this.scanBeam) this.scanBeam.visible = false;
    this.landmarks.forEach((lm) => {
      lm.scaleY = 1;
      lm.group.scale.y = 1;
    });
    this.photoCards.forEach((pc) => {
      pc.progress = 1;
      pc.group.scale.setScalar(1);
      pc.group.position.z = pc.targetZ;
    });
  }

  isViewPinned() {
    return this.isPinned;
  }

  togglePinView() {
    if (this.mode !== "camera") return false;
    this.setPinView(!this.isPinned);
    return this.isPinned;
  }

  setPinView(pinned) {
    if (this.mode !== "camera") return;
    this.isPinned = Boolean(pinned);
    if (this.pinnedBackdrop) {
      this.pinnedBackdrop.visible = this.isPinned;
    }
    if (this.isPinned) {
      const wasHidden = !this.rootGroup?.visible;
      if (this.rootGroup) this.rootGroup.visible = true;
      if (!this.hasBloomedOnce || wasHidden) {
        this.hasBloomedOnce = true;
        this.triggerScanBloom();
      } else {
        this._showAllImmediately();
      }
      this.onTargetFound?.();
    } else if (!this.isTrackingTarget) {
      if (this.rootGroup) this.rootGroup.visible = false;
      this.onTargetLost?.();
    }
    this.onPinStateChange?.(this.isPinned);
  }

  _updatePinnedHologramPose(dt) {
    if (!this.camera || !this.rootGroup) return;
    const targetSpan = Math.max(100, this.smoothScale.x || 600);
    const projX = Math.max(0.25, this.camera.projectionMatrix?.elements?.[0] || 1.2);

    // Proyección exacta en NDC (86% del ancho de pantalla del móvil, mostrando todas las fotos y monumentos)
    const dist = (targetSpan * 0.5 * projX) / 0.86;

    const goalPos = new THREE.Vector3(0, 0, -dist);
    const goalQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.05, 0, 0));
    const goalScale = new THREE.Vector3(targetSpan, targetSpan, targetSpan);

    const alpha = 1 - Math.exp(-10 * Math.max(0.005, dt));
    this.smoothPos.lerp(goalPos, alpha);
    this.smoothQuat.slerp(goalQuat, alpha);
    this.smoothScale.lerp(goalScale, alpha);
    this.poseInitialized = true;
    this._applySmoothToRoot();
  }

  _updateCameraPoseStabilizer(dt) {
    if (this.mode !== "camera" || !this.rootGroup) return;

    if (this.isPinned) {
      this._updatePinnedHologramPose(dt);
      return;
    }

    if (!this.isTrackingTarget) {
      if (this.rootGroup.visible) {
        this.holdLostTimer += dt;
        if (this.holdLostTimer >= this.holdGraceSeconds) {
          this.rootGroup.visible = false;
          this.onTargetLost?.();
        }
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

  _buildPinnedBackdrop(group) {
    const holder = new THREE.Group();
    holder.visible = false;

    const loader = new THREE.TextureLoader();
    const baseTex = loader.load("./assets/target-cuadro.jpg", (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
    });
    this.disposableTextures.push(baseTex);

    const baseMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, 0.75),
      new THREE.MeshStandardMaterial({ map: baseTex, roughness: 0.94, metalness: 0 })
    );
    baseMesh.position.z = -0.002;
    holder.add(baseMesh);

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(1.03, 0.78, 0.018),
      new THREE.MeshStandardMaterial({ color: 0x1e1c19, roughness: 0.85 })
    );
    frame.position.z = -0.012;
    holder.add(frame);

    group.add(holder);
    this.pinnedBackdrop = holder;
  }

  async _startPreviewMode(sid) {
    this.container.innerHTML = "";
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x111110, 1);
    this.container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, w / h, 0.05, 20);
    this.previewDistance = this._computePreviewDistance(w, h);
    camera.position.set(0.08, 0.03, this.previewDistance);
    camera.lookAt(0, 0.01, 0.01);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    this._addLights(scene);
    this.rootGroup = new THREE.Group();
    scene.add(this.rootGroup);

    this._buildDiorama(this.rootGroup, true, sid);
    this.triggerScanBloom();
    this.clock.start();

    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._animate(dt, this.clock.elapsedTime);
      renderer.render(scene, camera);
    });
  }

  stop() {
    this.sessionId += 1;
    if (!this.running && !this.mindarThree) return;
    this.running = false;
    this.isPinned = false;
    this.letterAnimActive = false;

    window.removeEventListener("resize", this._onResize);
    if (this.renderer?.domElement) {
      const dom = this.renderer.domElement;
      dom.removeEventListener("pointerdown", this._onPointerDown);
      dom.removeEventListener("pointermove", this._onPointerMove);
      dom.removeEventListener("pointerup", this._onPointerUp);
    }

    if (this.mindarThree) {
      try {
        this.mindarThree.stop();
        this.renderer?.setAnimationLoop(null);
      } catch {
        // Ignorar errores al liberar MindAR
      }
      this.mindarThree = null;
      this.mindarAnchor = null;
    } else if (this.renderer) {
      this.renderer.setAnimationLoop(null);
      this.renderer.dispose();
    }

    const videos = this.container.querySelectorAll("video");
    videos.forEach((v) => {
      if (v.srcObject) {
        v.srcObject.getTracks().forEach((t) => t.stop());
        v.srcObject = null;
      }
    });

    this.container.innerHTML = "";
    this.disposableTextures.forEach((t) => t?.dispose?.());
    this.disposableTextures = [];
    this.clickableMeshes = [];
    this.landmarks = [];
    this.photoCards = [];
    this.beacons = [];
    this.leaves = [];
    this.rootGroup = null;
    this.pinnedBackdrop = null;
    this.letterAirplaneGroup = null;
    this.isTrackingTarget = false;
    this.poseInitialized = false;
    this.cvBuffer = [];
    this.holdLostTimer = 0;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;
  }

  _addLights(scene) {
    scene.add(new THREE.HemisphereLight(0xfffaf2, 0x3b3834, 1.45));

    const key = new THREE.DirectionalLight(0xfff6e8, 1.45);
    key.position.set(0.65, 1.2, 1.5);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xd9be8a, 0.6);
    fill.position.set(-0.85, 0.4, 0.9);
    scene.add(fill);
  }

  _buildDiorama(group, includeArtworkPlane, sid) {
    if (includeArtworkPlane) {
      const loader = new THREE.TextureLoader();
      const baseTex = loader.load("./assets/target-cuadro.jpg", (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
      });
      this.disposableTextures.push(baseTex);

      const baseMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(1.0, 0.75),
        new THREE.MeshStandardMaterial({ map: baseTex, roughness: 0.94, metalness: 0 })
      );
      baseMesh.position.z = -0.002;
      group.add(baseMesh);

      const backing = new THREE.Mesh(
        new THREE.BoxGeometry(1.02, 0.77, 0.016),
        new THREE.MeshStandardMaterial({ color: 0x1e1d1a, roughness: 0.88 })
      );
      backing.position.z = -0.011;
      group.add(backing);
    }

    this.scanBeam = new THREE.Mesh(
      new THREE.PlaneGeometry(0.014, 0.74),
      new THREE.MeshBasicMaterial({ color: 0xd4af6a, transparent: true, opacity: 0, depthWrite: false })
    );
    this.scanBeam.position.set(-0.52, 0, 0.008);
    this.scanBeam.visible = false;
    group.add(this.scanBeam);

    this._buildPhotoConstellation(group);
    this._buildLetterAirplaneBeacon(group);
    this._buildTokioAtmosphere(group);
    this._loadAllGlbModels(group, sid);
  }

  /**
   * Constelación fotográfica espacial:
   * Arriba y abajo de cada país van apareciendo progresivamente sus fotografías reales,
   * unidas con un hilo vertical finísimo hacia su monumento. Tocar cualquier foto la abre en grande.
   */
  _buildPhotoConstellation(root) {
    const slots = [
      // 1. Bogotá (Colombia) — arriba y abajo a la izquierda (dos momentos distintos)
      { stopId: "bogota", photoIdx: 0, x: -0.39, y: 0.255, z: 0.020, w: 0.162, h: 0.106, anchorX: -0.40, anchorY: 0.05, delay: 0.30 },
      { stopId: "bogota", photoIdx: 1, x: -0.39, y: -0.235, z: 0.020, w: 0.114, h: 0.144, anchorX: -0.40, anchorY: -0.06, delay: 0.45 },

      // 2. Ciudad de México — arriba y abajo centro-izquierda
      { stopId: "mexico", photoIdx: 0, x: -0.205, y: 0.305, z: 0.024, w: 0.162, h: 0.106, anchorX: -0.24, anchorY: 0.06, delay: 0.62 },
      { stopId: "mexico", photoIdx: 1, x: -0.205, y: -0.285, z: 0.024, w: 0.162, h: 0.106, anchorX: -0.24, anchorY: -0.07, delay: 0.78 },

      // 3. Los Ángeles (Hollywood) — arriba y abajo al centro (formato vertical real)
      { stopId: "hollywood", photoIdx: 0, x: -0.035, y: 0.235, z: 0.020, w: 0.114, h: 0.144, anchorX: -0.06, anchorY: 0.03, delay: 0.95 },
      { stopId: "hollywood", photoIdx: 1, x: -0.035, y: -0.225, z: 0.020, w: 0.114, h: 0.144, anchorX: -0.06, anchorY: -0.04, delay: 1.10 },

      // 4. Tokio (Japón) — arriba y abajo centro-derecha
      { stopId: "tokio", photoIdx: 0, x: 0.135, y: 0.295, z: 0.024, w: 0.158, h: 0.118, anchorX: 0.13, anchorY: 0.11, delay: 1.28 },
      { stopId: "tokio", photoIdx: 3, x: 0.125, y: -0.255, z: 0.024, w: 0.114, h: 0.144, anchorX: 0.13, anchorY: -0.06, delay: 1.44 },

      // 5. Río de Janeiro (Brasil) — arriba (despejando el avión de la carta) y abajo (despejando el ícono NFC)
      { stopId: "rio", photoIdx: 0, x: 0.295, y: 0.305, z: 0.020, w: 0.112, h: 0.140, anchorX: 0.34, anchorY: 0.06, delay: 1.60 },
      { stopId: "rio", photoIdx: 1, x: 0.285, y: -0.245, z: 0.020, w: 0.112, h: 0.140, anchorX: 0.34, anchorY: -0.07, delay: 1.76 }
    ];

    const stemMat = new THREE.LineBasicMaterial({
      color: 0xc8a464,
      transparent: true,
      opacity: 0.24,
      depthWrite: false
    });

    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xf7f5f0, roughness: 0.55 });
    const maxAniso = this.renderer?.capabilities?.getMaxAnisotropy?.() || 4;

    slots.forEach((slot, idx) => {
      const stop = this.journeyData.stops.find((s) => s.id === slot.stopId);
      if (!stop) return;
      const photoItem = stop.photos?.[slot.photoIdx] || stop.photos?.[0];
      if (!photoItem?.src) return;

      // Hilo conector sutil entre el monumento del país y su foto arriba/abajo
      const edgeY = slot.y > 0 ? slot.y - slot.h * 0.5 : slot.y + slot.h * 0.5;
      const stemGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(slot.anchorX, slot.anchorY, 0.008),
        new THREE.Vector3(slot.x, edgeY, slot.z - 0.004)
      ]);
      const stem = new THREE.Line(stemGeo, stemMat);
      root.add(stem);

      const cardGroup = new THREE.Group();
      cardGroup.position.set(slot.x, slot.y, 0.002);
      cardGroup.scale.setScalar(0.001);

      const shadow = new THREE.Mesh(
        new THREE.PlaneGeometry(slot.w + 0.012, slot.h + 0.012),
        new THREE.MeshBasicMaterial({
          color: 0x090908,
          transparent: true,
          opacity: 0.22,
          depthWrite: false
        })
      );
      shadow.position.set(0.004, -0.005, -0.007);

      const placeholderTex = this._composeMiniPhotoTexture(null, slot.w / slot.h, stop.city, maxAniso);
      const frontMat = new THREE.MeshBasicMaterial({ map: placeholderTex });

      const frameMesh = new THREE.Mesh(new THREE.BoxGeometry(slot.w, slot.h, 0.004), [
        edgeMat,
        edgeMat,
        edgeMat,
        edgeMat,
        frontMat,
        edgeMat
      ]);
      frameMesh.userData.action = "openPhoto";
      frameMesh.userData.stopId = slot.stopId;
      frameMesh.userData.photoIndex = slot.photoIdx;
      this.clickableMeshes.push(frameMesh);

      cardGroup.add(shadow, frameMesh);
      root.add(cardGroup);

      // Cargar miniatura optimizada 512px (~35 KB) con fallback automático al original
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      const thumbUrl = toThumbSrc(photoItem.src);
      img.onload = () => {
        if (!this.running) return;
        const realTex = this._composeMiniPhotoTexture(img, slot.w / slot.h, stop.city, maxAniso);
        frontMat.map = realTex;
        frontMat.needsUpdate = true;
      };
      img.onerror = () => {
        if (img.src !== photoItem.src) img.src = photoItem.src;
      };
      img.src = thumbUrl;

      this.photoCards.push({
        group: cardGroup,
        stem,
        baseY: slot.y,
        targetZ: slot.z,
        delay: slot.delay,
        progress: 0,
        floatPhase: idx * 0.85
      });
    });
  }

  _composeMiniPhotoTexture(img, aspect, cityLabel, anisotropy = 4) {
    const base = 512;
    const W = aspect >= 1 ? base : Math.round(base * aspect);
    const H = aspect >= 1 ? Math.round(base / aspect) : base;
    const pad = 16;
    const bottomPad = 38;
    const innerW = W - pad * 2;
    const innerH = H - pad - bottomPad;

    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");

    // Papel algodón cálido de galería
    ctx.fillStyle = "#FAF8F3";
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "rgba(20, 20, 19, 0.16)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);

    ctx.fillStyle = "#E6E2D8";
    ctx.fillRect(pad, pad, innerW, innerH);

    if (img) {
      const ir = img.width / img.height;
      const br = innerW / innerH;
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;
      if (ir > br) {
        sw = img.height * br;
        sx = (img.width - sw) * 0.5;
      } else {
        sh = img.width / br;
        sy = (img.height - sh) * 0.5;
      }
      ctx.drawImage(img, sx, sy, sw, sh, pad, pad, innerW, innerH);
    }

    // Pie editorial discreto con el nombre de la ciudad
    ctx.fillStyle = "#2A2926";
    ctx.font = "500 17px Georgia, serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(cityLabel, pad + 2, H - bottomPad * 0.48);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, anisotropy);
    this.disposableTextures.push(tex);
    return tex;
  }

  _buildLetterAirplaneBeacon(root) {
    const g = new THREE.Group();
    g.position.copy(this.airplaneBasePos);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd4af6a,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.024, 0.028, 32), ringMat);
    ring.position.z = -0.010;

    // Etiqueta 3D nítida "Abrir carta" justo bajo el avión de la esquina superior derecha
    const cv = document.createElement("canvas");
    cv.width = 320;
    cv.height = 76;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "rgba(20, 20, 19, 0.88)";
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = "rgba(212, 175, 106, 0.75)";
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, cv.width - 4, cv.height - 4);
    ctx.fillStyle = "#FAF8F3";
    ctx.font = "600 28px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✉ Abrir carta", cv.width / 2, cv.height / 2 + 1);

    const labelTex = new THREE.CanvasTexture(cv);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(labelTex);

    const labelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.118, 0.028),
      new THREE.MeshBasicMaterial({ map: labelTex, transparent: true })
    );
    labelMesh.position.set(0, -0.044, 0.008);
    labelMesh.userData.action = "openLetter";
    this.clickableMeshes.push(labelMesh);

    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.072, 12, 12),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hit.userData.action = "openLetter";
    this.clickableMeshes.push(hit);

    g.add(ring, labelMesh, hit);
    root.add(g);

    this.letterAirplaneGroup = g;
    this.beacons.push({ ring, ringMat, phase: 0 });
  }

  triggerOpenLetter() {
    if (this.letterAnimActive) return;
    if (!this.letterAirplaneGroup || (this.mode === "camera" && !this.rootGroup?.visible)) {
      this.onOpenLetter?.();
      return;
    }
    // Pequeño vuelo/despegue expresivo del avión de la esquina antes de desplegar la carta
    this.letterAnimActive = true;
    this.letterAnimTimer = 0;
  }

  _normalizeModel(sceneObj, targetSize) {
    sceneObj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(sceneObj);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = targetSize / maxDim;

    const wrapper = new THREE.Group();
    sceneObj.scale.setScalar(scale);
    sceneObj.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    wrapper.add(sceneObj);
    return wrapper;
  }

  _registerClickable(obj, action, stopId) {
    obj.traverse((child) => {
      if (child.isMesh) {
        child.userData.action = action;
        child.userData.stopId = stopId;
        this.clickableMeshes.push(child);
      }
    });
  }

  async _loadGlb(url) {
    const template = await loadCachedGlbTemplate(url);
    return template.clone(true);
  }

  _createContactShadowTexture() {
    const cv = document.createElement("canvas");
    cv.width = 128;
    cv.height = 64;
    const ctx = cv.getContext("2d");
    ctx.save();
    ctx.scale(2, 1);
    const grad = ctx.createRadialGradient(32, 32, 3, 32, 32, 30);
    grad.addColorStop(0, "rgba(18, 17, 15, 0.28)");
    grad.addColorStop(0.6, "rgba(18, 17, 15, 0.10)");
    grad.addColorStop(1, "rgba(18, 17, 15, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    ctx.restore();
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  async _loadAllGlbModels(root, sid) {
    const ledgeGeo = new THREE.BoxGeometry(0.112, 0.0038, 0.028);
    const ledgeMat = new THREE.MeshStandardMaterial({ color: 0x2c2925, roughness: 0.55, metalness: 0.22 });
    const trimGeo = new THREE.BoxGeometry(0.114, 0.0016, 0.0022);
    const trimMat = new THREE.MeshBasicMaterial({ color: 0xc8a464 });

    const shadowTex = this._createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(0.14, 0.05);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false
    });

    const configs = [
      { id: "bogota", x: -0.40, y: -0.058, z: 0.015 },
      { id: "mexico", x: -0.24, y: -0.068, z: 0.015 },
      { id: "hollywood", x: -0.06, y: -0.035, z: 0.015 },
      { id: "tokio", x: 0.13, y: -0.062, z: 0.015 },
      { id: "rio", x: 0.35, y: -0.068, z: 0.015 }
    ];

    const anchors = {};
    configs.forEach((cfg) => {
      const g = new THREE.Group();
      g.position.set(cfg.x, cfg.y, cfg.z);

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.position.set(0, -0.005, -0.012);

      const ledge = new THREE.Mesh(ledgeGeo, ledgeMat);
      ledge.position.y = -0.0019;

      const trim = new THREE.Mesh(trimGeo, trimMat);
      trim.position.set(0, -0.001, 0.0142);

      const hit = new THREE.Mesh(
        new THREE.SphereGeometry(0.088, 12, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hit.position.y = 0.072;
      hit.userData.action = "selectStop";
      hit.userData.stopId = cfg.id;
      this.clickableMeshes.push(hit);

      g.add(shadow, ledge, trim, hit);
      g.scale.y = 0.01;
      root.add(g);

      const lm = { id: cfg.id, group: g, x: cfg.x, scaleY: 0.01 };
      this.landmarks.push(lm);
      anchors[cfg.id] = g;
    });

    try {
      const [toucan, coffee, mexico, cameraModel, torii, shiba, rio, plane] = await Promise.all([
        this._loadGlb("./models/bogota_toucan.glb"),
        this._loadGlb("./models/bogota_coffee.glb"),
        this._loadGlb("./models/mexico.glb"),
        this._loadGlb("./models/hollywood_camera.glb"),
        this._loadGlb("./models/tokio_torii.glb"),
        this._loadGlb("./models/tokio_shiba.glb"),
        this._loadGlb("./models/rio.glb"),
        this._loadGlb("./models/airplane.glb")
      ]);

      if (!this.running || sid !== this.sessionId) return;

      // 1. Bogotá — Tucán colombiano grande + taza de café (el hit-sphere del anchor gestiona el toque en O(1))
      const mToucan = this._normalizeModel(toucan, 0.175);
      mToucan.position.set(-0.014, 0, 0.002);
      mToucan.rotation.y = 0.45;
      anchors.bogota.add(mToucan);

      const mCoffee = this._normalizeModel(coffee, 0.082);
      mCoffee.position.set(0.038, 0, 0.010);
      mCoffee.rotation.y = -0.3;
      anchors.bogota.add(mCoffee);

      // 2. México — Pirámide Maya monumental
      const mMexico = this._normalizeModel(mexico, 0.205);
      mMexico.rotation.y = 0.35;
      anchors.mexico.add(mMexico);

      // 3. Los Ángeles — Monumento 3D HOLLYWOOD + cámara de cine
      const mHollywoodSign = this._buildHollywoodSign();
      anchors.hollywood.add(mHollywoodSign);

      const mCamera = this._normalizeModel(cameraModel, 0.062);
      mCamera.position.set(0.068, 0, 0.018);
      mCamera.rotation.y = -0.55;
      anchors.hollywood.add(mCamera);

      // 4. Tokio — Puerta Torii grande con faroles + Hachiko Shiba Inu
      const mTorii = this._normalizeModel(torii, 0.205);
      mTorii.position.set(-0.012, 0, 0.002);
      anchors.tokio.add(mTorii);

      const mShiba = this._normalizeModel(shiba, 0.088);
      mShiba.position.set(0.055, 0, 0.012);
      mShiba.rotation.y = -0.35;
      anchors.tokio.add(mShiba);

      // 5. Río de Janeiro — Bahía + estatua 3D monumental del Cristo Redentor
      const mRio = this._normalizeModel(rio, 0.225);
      mRio.scale.y = 1.48;
      mRio.rotation.y = Math.PI - 0.25;
      anchors.rio.add(mRio);

      const mCristo = this._buildCristoRedentor();
      mCristo.position.set(0.048, 0.042, -0.002);
      anchors.rio.add(mCristo);

      // 6. Avión 3D posado sobre el emblema del avión ("Abrir carta") en la esquina superior derecha
      if (this.letterAirplaneGroup) {
        const mPlane = this._normalizeModel(plane, 0.095);
        mPlane.rotation.set(-0.18, -Math.PI * 0.36, 0.22);
        mPlane.position.set(0, -0.012, 0.006);
        this.letterAirplaneGroup.add(mPlane);
      }
    } catch (err) {
      console.error("Error cargando modelos GLB:", err);
    }
  }

  _buildCristoRedentor() {
    const cristo = new THREE.Group();

    const graniteMat = new THREE.MeshStandardMaterial({
      color: 0x5c5852,
      roughness: 0.78,
      metalness: 0.08
    });
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xf0ede6,
      roughness: 0.58,
      metalness: 0.04
    });

    const base1 = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.021, 0.018, 8), graniteMat);
    base1.position.y = 0.009;
    const base2 = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.015, 0.012, 8), graniteMat);
    base2.position.y = 0.024;
    cristo.add(base1, base2);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0125, 0.072, 12), stoneMat);
    torso.scale.set(1.0, 1.0, 0.68);
    torso.position.y = 0.066;
    cristo.add(torso);

    const drape = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.044, 0.011), stoneMat);
    drape.position.set(0, 0.072, 0.001);
    drape.rotation.z = 0.14;
    cristo.add(drape);

    const arms = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.0105, 0.0085), stoneMat);
    arms.position.set(0, 0.094, 0);
    cristo.add(arms);

    const sleeveGeo = new THREE.ConeGeometry(0.009, 0.036, 4);
    const leftSleeve = new THREE.Mesh(sleeveGeo, stoneMat);
    leftSleeve.rotation.z = Math.PI / 2 + 0.18;
    leftSleeve.position.set(-0.020, 0.089, 0);
    const rightSleeve = new THREE.Mesh(sleeveGeo, stoneMat);
    rightSleeve.rotation.z = -Math.PI / 2 - 0.18;
    rightSleeve.position.set(0.020, 0.089, 0);
    cristo.add(leftSleeve, rightSleeve);

    const handGeo = new THREE.BoxGeometry(0.007, 0.005, 0.004);
    const leftHand = new THREE.Mesh(handGeo, stoneMat);
    leftHand.position.set(-0.044, 0.094, 0.001);
    const rightHand = new THREE.Mesh(handGeo, stoneMat);
    rightHand.position.set(0.044, 0.094, 0.001);
    cristo.add(leftHand, rightHand);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.0088, 14, 14), stoneMat);
    head.scale.set(0.88, 1.18, 0.92);
    head.position.set(0, 0.111, 0.002);
    head.rotation.x = 0.18;
    cristo.add(head);

    return cristo;
  }

  _buildHollywoodSign() {
    const signGroup = new THREE.Group();

    const ridgeGeo = new THREE.CylinderGeometry(0.068, 0.082, 0.030, 24, 1, false, 0, Math.PI);
    ridgeGeo.rotateY(-Math.PI / 2);
    ridgeGeo.scale(1.05, 1.0, 0.22);
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: 0xc9b38c,
      roughness: 0.92,
      metalness: 0.02
    });
    const ridge = new THREE.Mesh(ridgeGeo, ridgeMat);
    ridge.position.set(-0.022, 0.015, -0.006);
    signGroup.add(ridge);

    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a3834, roughness: 0.55, metalness: 0.4 });
    const postGeo = new THREE.CylinderGeometry(0.001, 0.001, 0.032, 6);
    [-0.054, -0.027, 0, 0.027, 0.054].forEach((px) => {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(px - 0.022, 0.034, -0.004);
      signGroup.add(post);
    });

    const makeLetterTex = (fillColor, strokeColor) => {
      const cv = document.createElement("canvas");
      cv.width = 896;
      cv.height = 180;
      const ctx = cv.getContext("2d");
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.font = "900 110px 'Plus Jakarta Sans', 'Arial Black', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (strokeColor) {
        ctx.lineJoin = "miter";
        ctx.lineWidth = 8;
        ctx.strokeStyle = strokeColor;
        ctx.strokeText("HOLLYWOOD", cv.width / 2, 94);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText("HOLLYWOOD", cv.width / 2, 94);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.disposableTextures.push(tex);
      return tex;
    };

    const frontTex = makeLetterTex("#FAF8F3", "rgba(20, 20, 19, 0.52)");
    const sideTex = makeLetterTex("#4A4740", null);
    const planeGeo = new THREE.PlaneGeometry(0.156, 0.033);

    [-0.006, -0.004, -0.002].forEach((dz) => {
      const layer = new THREE.Mesh(
        planeGeo,
        new THREE.MeshBasicMaterial({ map: sideTex, transparent: true, alphaTest: 0.12 })
      );
      layer.position.set(-0.022, 0.050, dz);
      signGroup.add(layer);
    });

    const frontFace = new THREE.Mesh(
      planeGeo,
      new THREE.MeshBasicMaterial({ map: frontTex, transparent: true, alphaTest: 0.12 })
    );
    frontFace.position.set(-0.022, 0.050, 0.0006);
    signGroup.add(frontFace);

    return signGroup;
  }

  _buildTokioAtmosphere(root) {
    const palette = ["#A84A3A", "#C98A3A", "#8A3427"];
    const leafGeo = new THREE.PlaneGeometry(0.016, 0.016);
    const mats = palette.map((c) => {
      const cv = document.createElement("canvas");
      cv.width = 64;
      cv.height = 64;
      const ctx = cv.getContext("2d");
      ctx.translate(32, 34);
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.moveTo(0, -24); ctx.lineTo(5, -10); ctx.lineTo(18, -14); ctx.lineTo(10, -2);
      ctx.lineTo(22, 6); ctx.lineTo(7, 8); ctx.lineTo(10, 18); ctx.lineTo(0, 22);
      ctx.lineTo(-10, 18); ctx.lineTo(-7, 8); ctx.lineTo(-22, 6); ctx.lineTo(-10, -2);
      ctx.lineTo(-18, -14); ctx.lineTo(-5, -10); ctx.closePath();
      ctx.fill();
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.disposableTextures.push(tex);
      return new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    });

    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(leafGeo, mats[i % mats.length]);
      const baseX = 0.04 + Math.random() * 0.20;
      const y = -0.05 + Math.random() * 0.22;
      const z = 0.016 + Math.random() * 0.055;
      m.position.set(baseX, y, z);
      root.add(m);
      this.leaves.push({
        mesh: m,
        baseX,
        speedY: 0.018 + Math.random() * 0.015,
        phase: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 1.6
      });
    }
  }

  triggerScanBloom() {
    this.scanActive = true;
    this.scanProgress = 0;
    this.revealElapsed = 0;
    if (this.scanBeam) {
      this.scanBeam.visible = true;
      this.scanBeam.material.opacity = 0.72;
    }
    this.landmarks.forEach((lm) => {
      lm.scaleY = 0.01;
      lm.group.scale.y = 0.01;
    });
    this.photoCards.forEach((pc) => {
      pc.progress = 0;
      pc.group.scale.setScalar(0.001);
      pc.group.position.z = 0.002;
    });
  }

  _animate(dt, elapsed) {
    this.revealElapsed += dt;

    if (this.scanActive && this.scanBeam) {
      this.scanProgress += dt / 1.05;
      const sweepX = -0.52 + this.scanProgress * 1.04;
      this.scanBeam.position.x = sweepX;
      if (this.scanProgress >= 1) {
        this.scanActive = false;
        this.scanBeam.visible = false;
      }
    } else if (this.scanBeam && this.scanBeam.visible) {
      this.scanBeam.visible = false;
    }

    // 1. Brote de las 5 figuras 3D sobre el eje central
    this.landmarks.forEach((lm) => {
      const target = !this.scanActive || this.scanBeam.position.x >= lm.x - 0.05 ? 1 : 0.01;
      lm.scaleY += (target - lm.scaleY) * Math.min(1, dt * 7.5);
      lm.group.scale.y = lm.scaleY;
    });

    // 2. Relleno progresivo de las fotografías arriba y abajo de cada país
    this.photoCards.forEach((pc) => {
      if (this.revealElapsed >= pc.delay) {
        pc.progress = Math.min(1, pc.progress + dt * 2.2);
      }
      const p = pc.progress;
      const eased = 1 - Math.pow(1 - p, 3);
      const sc = Math.max(0.001, eased);
      pc.group.scale.setScalar(sc);
      pc.group.position.z = 0.002 + (pc.targetZ - 0.002) * eased;
      pc.group.position.y = pc.baseY + Math.sin(elapsed * 1.1 + pc.floatPhase) * 0.0025 * eased;
      if (pc.stem) {
        pc.stem.visible = p > 0.15;
      }
    });

    // 3. Avión 3D "Abrir carta" en la esquina superior derecha
    if (this.letterAirplaneGroup) {
      if (this.letterAnimActive) {
        this.letterAnimTimer += dt;
        const u = Math.min(1, this.letterAnimTimer / 0.55);
        const arc = Math.sin(u * Math.PI);
        this.letterAirplaneGroup.position.set(
          this.airplaneBasePos.x + u * 0.025,
          this.airplaneBasePos.y + arc * 0.032,
          this.airplaneBasePos.z + arc * 0.045
        );
        this.letterAirplaneGroup.scale.setScalar(1 + arc * 0.18);
        if (u >= 1) {
          this.letterAnimActive = false;
          this.letterAirplaneGroup.position.copy(this.airplaneBasePos);
          this.letterAirplaneGroup.scale.setScalar(1);
          this.onOpenLetter?.();
        }
      } else {
        this.letterAirplaneGroup.position.set(
          this.airplaneBasePos.x,
          this.airplaneBasePos.y + Math.sin(elapsed * 1.5) * 0.004,
          this.airplaneBasePos.z
        );
      }
    }

    if (this.mode === "preview" && this.camera) {
      this.orbitCurrent.x += (this.orbitTarget.x - this.orbitCurrent.x) * Math.min(1, dt * 7);
      this.orbitCurrent.y += (this.orbitTarget.y - this.orbitCurrent.y) * Math.min(1, dt * 7);
      const r = this.previewDistance;
      this.camera.position.set(
        Math.sin(this.orbitCurrent.x) * r,
        Math.sin(this.orbitCurrent.y) * r,
        Math.cos(this.orbitCurrent.x) * Math.cos(this.orbitCurrent.y) * r
      );
      this.camera.lookAt(0, 0.01, 0.01);
    }

    this.beacons.forEach((b) => {
      const t = (elapsed * 0.65 + b.phase) % 1;
      const s = 1 + t * 0.95;
      b.ring.scale.set(s, s, 1);
      b.ringMat.opacity = Math.max(0, 0.65 * (1 - t));
    });

    this.leaves.forEach((l) => {
      l.mesh.position.y -= l.speedY * dt;
      l.mesh.position.x = l.baseX + Math.sin(elapsed * 1.3 + l.phase) * 0.012;
      l.mesh.rotation.z += l.spin * dt;
      l.mesh.rotation.x += l.spin * 0.5 * dt;
      if (l.mesh.position.y < -0.06) {
        l.mesh.position.y = 0.18;
      }
    });
  }

  _handlePointerDown(e) {
    this.isDragging = true;
    this.dragMoved = false;
    this.lastPointer = { x: e.clientX, y: e.clientY };
  }

  _handlePointerMove(e) {
    if (!this.isDragging || this.mode !== "preview") return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
    this.lastPointer = { x: e.clientX, y: e.clientY };

    this.orbitTarget.x = Math.max(-0.55, Math.min(0.55, this.orbitTarget.x - dx * 0.0045));
    this.orbitTarget.y = Math.max(-0.35, Math.min(0.45, this.orbitTarget.y + dy * 0.0045));
  }

  _handlePointerUp(event) {
    const moved = this.dragMoved;
    this.isDragging = false;
    if (moved) return;

    if (!this.renderer || !this.camera || !this.clickableMeshes.length) return;
    if (this.mode === "camera" && !this.rootGroup?.visible) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.clickableMeshes, false);
    if (!hits.length) return;

    const { action, stopId, photoIndex } = hits[0].object.userData;
    if (action === "openPhoto" && stopId) {
      this.onOpenGallery?.(stopId, photoIndex ?? 0);
    } else if (action === "selectStop" && stopId) {
      this.onOpenGallery?.(stopId, 0);
    } else if (action === "openLetter") {
      this.triggerOpenLetter();
    }
  }

  _computePreviewDistance(w, h) {
    const aspect = Math.max(0.35, w / Math.max(1, h));
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(20));
    return Math.max(1.52, 0.59 / (tanHalf * aspect));
  }

  _handleResize() {
    if (this.mode !== "preview" || !this.renderer || !this.camera) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.previewDistance = this._computePreviewDistance(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
