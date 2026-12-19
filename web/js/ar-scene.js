import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MindARThree } from "mind-ar-image-three";

/**
 * Motor WebAR espacial unificado (Three.js + GLTFLoader + MindAR):
 * - Carga de modelos .glb protegida por sessionId (garantiza aparición al 100% en modo cámara AR)
 * - Estabilizador anti-saltos de 3 capas:
 *   1) Pre-filtro MindAR en escala real de milisegundos (filterMinCF=0.0008, filterBeta=120)
 *   2) Filtro de mediana temporal (3 muestras CV) + zona muerta magnética + limitador físico de velocidad (slew-rate)
 *   3) Modo "Fijar vista" (holograma centrado inmune a reflejos o movimiento de brazo)
 * - Monumentos grandes y protagonistas + Cristo Redentor 3D esculpido sobre Río + avión 3D en vuelo continuo con estela
 */
export class ARExperience {
  constructor({
    container,
    journeyData,
    onOpenGallery,
    onOpenLetter,
    onShowcaseChange,
    onTargetFound,
    onTargetLost,
    onTourStateChange,
    onPinStateChange
  }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onOpenGallery = onOpenGallery;
    this.onOpenLetter = onOpenLetter;
    this.onShowcaseChange = onShowcaseChange;
    this.onTargetFound = onTargetFound;
    this.onTargetLost = onTargetLost;
    this.onTourStateChange = onTourStateChange;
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

    // Estabilizador anti-saltos (mediana CV + zona muerta magnética + slew-rate + hold por reflejo)
    this.isTrackingTarget = false;
    this.poseInitialized = false;
    this.isPinned = false;
    this.holdLostTimer = 0;
    this.holdGraceSeconds = 1.15;

    this.cvBuffer = []; // últimas 3 muestras CV [{ pos, quat, scale }]
    this.filteredTargetPos = new THREE.Vector3();
    this.filteredTargetQuat = new THREE.Quaternion();
    this.filteredTargetScale = new THREE.Vector3(1, 1, 1);

    this.smoothPos = new THREE.Vector3();
    this.smoothQuat = new THREE.Quaternion();
    this.smoothScale = new THREE.Vector3(1, 1, 1);

    this._rawPos = new THREE.Vector3();
    this._rawQuat = new THREE.Quaternion();
    this._rawScale = new THREE.Vector3(1, 1, 1);
    this._stepDelta = new THREE.Vector3();
    this._lookMat = new THREE.Matrix4();
    this._localUp = new THREE.Vector3(0, 0.72, 0.69).normalize();

    this.clickableMeshes = [];
    this.landmarks = [];
    this.beacons = [];
    this.leaves = [];
    this.segmentCurves = [];
    this.fullFlightCurve = null;
    this.flightGuideMat = null;

    // Avión 3D siempre activo (vuelo ambiental continuo + tour guiado) y estela luminosa
    this.airplane = null;
    this.ambientProgress = 0.08;
    this.contrailGeo = null;
    this.contrailMat = null;
    this.contrailMesh = null;
    this.contrailPointsCount = 26;

    this.scanBeam = null;
    this.scanActive = false;
    this.scanProgress = 0;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;

    this.tourRunning = false;
    this.tourPhase = "idle"; // "idle" | "dwell" | "glide" | "toPlane"
    this.tourSegIndex = 0;
    this.tourPhaseTimer = 0;

    this.slabTextures = new Map();
    this.slabGroup = null;
    this.slabMesh = null;
    this.slabFrontMat = null;
    this.slabOrigin = new THREE.Vector3(0, 0, 0.02);
    this.slabTarget = new THREE.Vector3(0, 0.05, 0.115);
    this.slabProgress = 0;
    this.slabOpen = false;
    this.activeStopId = null;

    this.orbitTarget = { x: 0.07, y: 0.04 };
    this.orbitCurrent = { x: 0.07, y: 0.04 };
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
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    this._addLights(scene);

    const anchor = this.mindarThree.addAnchor(0);
    this.mindarAnchor = anchor;

    this.rootGroup = new THREE.Group();
    this.rootGroup.visible = false;
    scene.add(this.rootGroup);

    // Lienzo del cuadro sutil visible solo cuando el usuario activa "Fijar vista"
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

      // Solo fijar de golpe en la primera detección absoluta o tras > 5s fuera;
      // si hubo un corte breve por reflejo, el limitador slew-rate converge suavemente sin salto.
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
        this.scanActive = false;
        if (this.scanBeam) this.scanBeam.visible = false;
        this.landmarks.forEach((lm) => {
          lm.scaleY = 1;
          lm.group.scale.y = 1;
        });
      }
    };

    anchor.onTargetLost = () => {
      this.isTrackingTarget = false;
      this.lastLostAt = performance.now();
      this.holdLostTimer = 0;
      // Si la vista está fijada manualmente, nunca se pierde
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

    // Descartar matrices corruptas o invertidas detrás de cámara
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

    // Mediana componente a componente de las últimas 3 lecturas CV:
    // cualquier salto aislado de 1 frame por reflejo en el vidrio queda descartado al 100%.
    const [s0, s1, s2] = this.cvBuffer;
    const mx = this._median3(s0.pos.x, s1.pos.x, s2.pos.x);
    const my = this._median3(s0.pos.y, s1.pos.y, s2.pos.y);
    const mz = this._median3(s0.pos.z, s1.pos.z, s2.pos.z);
    const ms = this._median3(s0.scale, s1.scale, s2.scale);

    // Elegir el cuaternión más cercano al consenso entre las 3 muestras (rechazo de outlier angular)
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
      if (this.rootGroup) this.rootGroup.visible = true;
      this.hasBloomedOnce = true;
      this.scanActive = false;
      if (this.scanBeam) this.scanBeam.visible = false;
      this.landmarks.forEach((lm) => {
        lm.scaleY = 1;
        lm.group.scale.y = 1;
      });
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

    // Proyección exacta en NDC (88% del ancho de pantalla del teléfono, con margen limpio a ambos lados)
    const dist = (targetSpan * 0.5 * projX) / 0.88;

    const goalPos = new THREE.Vector3(0, targetSpan * 0.01, -dist);
    const goalQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.08, 0, 0));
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
      // Mantener la escena quieta y visible durante cortes breves (< 1.15s) por reflejos del vidrio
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

    // 1. ZONA MUERTA MAGNÉTICA: si el teléfono está prácticamente quieto,
    // anclar como imán para que no haya ni un solo micro-salto ni temblor.
    const inDeadzone = distXYNorm < 0.018 && distZNorm < 0.038 && angleDiff < 0.052; // ~3.0°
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

    // 2. LIMITADOR FÍSICO ANTI-SALTOS (SLEW-RATE LIMITER):
    // Impide matemáticamente cualquier salto brusco en un frame.
    const maxStepXY = 1.45 * span * safeDt;
    const maxStepZ = 1.05 * span * safeDt;
    const maxStepRot = 1.85 * safeDt; // máx rad por frame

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
    camera.position.set(0.10, 0.06, this.previewDistance);
    camera.lookAt(0, 0.03, 0.01);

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
    this.stopTour();
    this.closeShowcase();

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
    this.slabTextures.forEach((t) => t.dispose());
    this.slabTextures.clear();
    this.clickableMeshes = [];
    this.landmarks = [];
    this.beacons = [];
    this.leaves = [];
    this.segmentCurves = [];
    this.fullFlightCurve = null;
    this.flightGuideMat = null;
    this.contrailGeo = null;
    this.contrailMat = null;
    this.contrailMesh = null;
    this.rootGroup = null;
    this.pinnedBackdrop = null;
    this.slabGroup = null;
    this.airplane = null;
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

    this._buildBeacons(group);
    this._buildFlightTubes(group);
    this._buildContrail(group);
    this._buildPhotoSlab(group);
    this._preloadSlabTextures();
    this._buildTokioAtmosphere(group);
    this._loadAllGlbModels(group, sid);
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
    const gltf = await this.gltfLoader.loadAsync(url);
    return gltf.scene;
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

    // Posiciones alineadas 1:1 con cada parada pintada en el cuadro y mayor presencia visual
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
        new THREE.SphereGeometry(0.095, 12, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hit.position.y = 0.075;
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

      // Protección contra sesiones antiguas (¡sin abortar durante mindarThree.start()!)
      if (!this.running || sid !== this.sessionId) return;

      // 1. Bogotá — Tucán colombiano grande + taza de café
      const mToucan = this._normalizeModel(toucan, 0.175);
      mToucan.position.set(-0.014, 0, 0.002);
      mToucan.rotation.y = 0.45;
      this._registerClickable(mToucan, "selectStop", "bogota");
      anchors.bogota.add(mToucan);

      const mCoffee = this._normalizeModel(coffee, 0.082);
      mCoffee.position.set(0.038, 0, 0.010);
      mCoffee.rotation.y = -0.3;
      this._registerClickable(mCoffee, "selectStop", "bogota");
      anchors.bogota.add(mCoffee);

      // 2. México — Pirámide Maya monumental
      const mMexico = this._normalizeModel(mexico, 0.205);
      mMexico.rotation.y = 0.35;
      this._registerClickable(mMexico, "selectStop", "mexico");
      anchors.mexico.add(mMexico);

      // 3. Los Ángeles — Monumento 3D HOLLYWOOD grande + cámara de cine despejada a la derecha
      const mHollywoodSign = this._buildHollywoodSign();
      this._registerClickable(mHollywoodSign, "selectStop", "hollywood");
      anchors.hollywood.add(mHollywoodSign);

      const mCamera = this._normalizeModel(cameraModel, 0.062);
      mCamera.position.set(0.068, 0, 0.018);
      mCamera.rotation.y = -0.55;
      this._registerClickable(mCamera, "selectStop", "hollywood");
      anchors.hollywood.add(mCamera);

      // 4. Tokio — Puerta Torii grande con faroles + Hachiko Shiba Inu
      const mTorii = this._normalizeModel(torii, 0.205);
      mTorii.position.set(-0.012, 0, 0.002);
      this._registerClickable(mTorii, "selectStop", "tokio");
      anchors.tokio.add(mTorii);

      const mShiba = this._normalizeModel(shiba, 0.088);
      mShiba.position.set(0.055, 0, 0.012);
      mShiba.rotation.y = -0.35;
      this._registerClickable(mShiba, "selectStop", "tokio");
      anchors.tokio.add(mShiba);

      // 5. Río de Janeiro — Bahía con relieve realzado + estatua 3D monumental del Cristo Redentor
      const mRio = this._normalizeModel(rio, 0.225);
      mRio.scale.y = 1.48;
      mRio.rotation.y = Math.PI - 0.25;
      this._registerClickable(mRio, "selectStop", "rio");
      anchors.rio.add(mRio);

      const mCristo = this._buildCristoRedentor();
      mCristo.position.set(0.048, 0.042, -0.002);
      this._registerClickable(mCristo, "selectStop", "rio");
      anchors.rio.add(mCristo);

      // 6. Avión comercial 3D grande orientado con la hélice/nariz hacia adelante (+Z)
      const mPlane = this._normalizeModel(plane, 0.118);
      mPlane.rotation.y = -Math.PI / 2;
      const planeHolder = new THREE.Group();
      planeHolder.add(mPlane);
      planeHolder.visible = true;
      root.add(planeHolder);
      this.airplane = planeHolder;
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

    // Pedestal escalonado Art-Déco sobre la cima del Corcovado
    const base1 = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.021, 0.018, 8), graniteMat);
    base1.position.y = 0.009;
    const base2 = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.015, 0.012, 8), graniteMat);
    base2.position.y = 0.024;
    cristo.add(base1, base2);

    // Túnica vertical esculpida Art-Déco
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0125, 0.072, 12), stoneMat);
    torso.scale.set(1.0, 1.0, 0.68);
    torso.position.y = 0.066;
    cristo.add(torso);

    // Manto cruzado al pecho
    const drape = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.044, 0.011), stoneMat);
    drape.position.set(0, 0.072, 0.001);
    drape.rotation.z = 0.14;
    cristo.add(drape);

    // Brazos extendidos horizontales (silueta icónica en cruz del Cristo Redentor)
    const arms = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.0105, 0.0085), stoneMat);
    arms.position.set(0, 0.094, 0);
    cristo.add(arms);

    // Mangas triangulares bajo los brazos
    const sleeveGeo = new THREE.ConeGeometry(0.009, 0.036, 4);
    const leftSleeve = new THREE.Mesh(sleeveGeo, stoneMat);
    leftSleeve.rotation.z = Math.PI / 2 + 0.18;
    leftSleeve.position.set(-0.020, 0.089, 0);
    const rightSleeve = new THREE.Mesh(sleeveGeo, stoneMat);
    rightSleeve.rotation.z = -Math.PI / 2 - 0.18;
    rightSleeve.position.set(0.020, 0.089, 0);
    cristo.add(leftSleeve, rightSleeve);

    // Manos
    const handGeo = new THREE.BoxGeometry(0.007, 0.005, 0.004);
    const leftHand = new THREE.Mesh(handGeo, stoneMat);
    leftHand.position.set(-0.044, 0.094, 0.001);
    const rightHand = new THREE.Mesh(handGeo, stoneMat);
    rightHand.position.set(0.044, 0.094, 0.001);
    cristo.add(leftHand, rightHand);

    // Cuello y cabeza levemente inclinada hacia adelante
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.0088, 14, 14), stoneMat);
    head.scale.set(0.88, 1.18, 0.92);
    head.position.set(0, 0.111, 0.002);
    head.rotation.x = 0.18;
    cristo.add(head);

    return cristo;
  }

  _buildHollywoodSign() {
    const signGroup = new THREE.Group();

    // Cresta suave color arena/ocre acorde a la acuarela para cubrir el texto 2D y evitar doble lectura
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

  _buildBeacons(root) {
    const letter = this.journeyData.christmasLetter;
    const g = new THREE.Group();
    g.position.set(letter.arX, letter.arY, 0.015);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.0085, 14, 14),
      new THREE.MeshBasicMaterial({ color: 0xd4af6a })
    );
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd4af6a,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.020, 0.0235, 32), ringMat);
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.062, 12, 12),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hit.userData.action = "openLetter";
    this.clickableMeshes.push(hit);

    g.add(ring, core, hit);
    root.add(g);
    this.beacons.push({ ring, ringMat, phase: 0 });
  }

  _buildFlightTubes(root) {
    const pts = [
      new THREE.Vector3(-0.40, 0.045, 0.032),
      new THREE.Vector3(-0.24, 0.055, 0.036),
      new THREE.Vector3(-0.06, 0.050, 0.036),
      new THREE.Vector3(0.13, 0.055, 0.036),
      new THREE.Vector3(0.35, 0.060, 0.036),
      new THREE.Vector3(this.journeyData.christmasLetter.arX, this.journeyData.christmasLetter.arY, 0.032)
    ];

    // Guía punteada muy tenue (no una "raya" dura; el protagonismo lo lleva el avión 3D y su estela viva)
    this.flightGuideMat = new THREE.LineDashedMaterial({
      color: 0xc9a668,
      transparent: true,
      opacity: 0.16,
      dashSize: 0.012,
      gapSize: 0.010,
      depthWrite: false
    });

    this.segmentCurves = [];
    const allSampled = [];

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = new THREE.Vector3((a.x + b.x) * 0.5, Math.max(a.y, b.y) + 0.082, 0.068);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      this.segmentCurves.push(curve);

      const segPts = curve.getPoints(24);
      const lineGeo = new THREE.BufferGeometry().setFromPoints(segPts);
      const dashedLine = new THREE.Line(lineGeo, this.flightGuideMat);
      dashedLine.computeLineDistances();
      root.add(dashedLine);

      for (let k = 0; k < segPts.length; k++) {
        if (i > 0 && k === 0) continue;
        allSampled.push(segPts[k]);
      }
    }

    this.fullFlightCurve = new THREE.CatmullRomCurve3(allSampled, false);
  }

  _buildContrail(root) {
    // Estela luminosa dorada que sigue dinámicamente la cola del avión 3D
    const positions = new Float32Array(this.contrailPointsCount * 3);
    this.contrailGeo = new THREE.BufferGeometry();
    this.contrailGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));

    this.contrailMat = new THREE.LineBasicMaterial({
      color: 0xf0d290,
      transparent: true,
      opacity: 0.82,
      depthWrite: false
    });

    this.contrailMesh = new THREE.Line(this.contrailGeo, this.contrailMat);
    this.contrailMesh.frustumCulled = false;
    root.add(this.contrailMesh);
  }

  _updateAirplaneOnCurve(curve, uNorm, contrailSpan = 0.14) {
    if (!this.airplane || !curve) return;
    const clampedU = THREE.MathUtils.clamp(uNorm, 0.001, 0.998);
    const p = curve.getPointAt(clampedU);
    const next = curve.getPointAt(Math.min(1, clampedU + 0.015));

    this.airplane.position.copy(p);
    // Orientación 100% en espacio local del cuadro (+Z hacia next, dorso hacia _localUp)
    this._lookMat.lookAt(next, p, this._localUp);
    this.airplane.quaternion.setFromRotationMatrix(this._lookMat);

    // Actualizar estela detrás del avión
    if (this.contrailGeo) {
      const arr = this.contrailGeo.attributes.position.array;
      for (let i = 0; i < this.contrailPointsCount; i++) {
        const frac = i / (this.contrailPointsCount - 1);
        const trailU = Math.max(0, clampedU - frac * contrailSpan);
        const tp = curve.getPointAt(trailU);
        arr[i * 3] = tp.x;
        arr[i * 3 + 1] = tp.y;
        arr[i * 3 + 2] = tp.z;
      }
      this.contrailGeo.attributes.position.needsUpdate = true;
    }
  }

  _buildPhotoSlab(root) {
    this.slabGroup = new THREE.Group();
    this.slabGroup.visible = false;

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.54, 0.39),
      new THREE.MeshBasicMaterial({ color: 0x080807, transparent: true, opacity: 0.28, depthWrite: false })
    );
    shadow.position.set(0.008, -0.012, -0.016);

    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ed, roughness: 0.5 });
    this.slabFrontMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 });

    this.slabMesh = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.375, 0.008), [
      edgeMat,
      edgeMat,
      edgeMat,
      edgeMat,
      this.slabFrontMat,
      edgeMat
    ]);
    this.slabMesh.userData.action = "openShowcase";
    this.clickableMeshes.push(this.slabMesh);

    this.slabGroup.add(shadow, this.slabMesh);
    root.add(this.slabGroup);
  }

  _preloadSlabTextures() {
    this.journeyData.stops.forEach((stop) => {
      this.slabTextures.set(stop.id, this._composeSlabTexture(stop, null));
      const firstPhoto = stop.photos?.[0];
      if (!firstPhoto?.src) return;

      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const tex = this._composeSlabTexture(stop, img);
        const old = this.slabTextures.get(stop.id);
        this.slabTextures.set(stop.id, tex);
        if (this.activeStopId === stop.id && this.slabFrontMat) {
          this.slabFrontMat.map = tex;
          this.slabFrontMat.needsUpdate = true;
        }
        old?.dispose();
      };
      img.src = firstPhoto.src;
    });
  }

  _composeSlabTexture(stop, img) {
    const W = 1024;
    const H = 738;
    const pad = 28;
    const photoW = W - pad * 2;
    const photoH = 588;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#F4F2ED";
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "rgba(20, 20, 19, 0.12)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);

    ctx.fillStyle = "#E5E1D8";
    ctx.fillRect(pad, pad, photoW, photoH);

    if (img) {
      const ir = img.width / img.height;
      const br = photoW / photoH;
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (ir > br) {
        sw = img.height * br;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / br;
        sy = (img.height - sh) / 2;
      }
      ctx.drawImage(img, sx, sy, sw, sh, pad, pad, photoW, photoH);
    }

    ctx.fillStyle = "#141413";
    ctx.font = "400 38px Georgia, serif";
    ctx.textAlign = "left";
    ctx.fillText(stop.city, pad, 686);

    ctx.fillStyle = "#7D6235";
    ctx.font = "500 21px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`${stop.dateRange}  ·  Abrir álbum →`, W - pad, 684);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildTokioAtmosphere(root) {
    const palette = ["#A84A3A", "#C98A3A", "#8A3427"];
    const leafGeo = new THREE.PlaneGeometry(0.017, 0.017);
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
      return new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    });

    for (let i = 0; i < 14; i++) {
      const m = new THREE.Mesh(leafGeo, mats[i % mats.length]);
      const baseX = 0.03 + Math.random() * 0.24;
      const y = -0.06 + Math.random() * 0.26;
      const z = 0.016 + Math.random() * 0.065;
      m.position.set(baseX, y, z);
      root.add(m);
      this.leaves.push({
        mesh: m,
        baseX,
        speedY: 0.020 + Math.random() * 0.016,
        phase: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 1.8
      });
    }
  }

  triggerScanBloom() {
    this.scanActive = true;
    this.scanProgress = 0;
    if (this.scanBeam) {
      this.scanBeam.visible = true;
      this.scanBeam.material.opacity = 0.72;
    }
    this.landmarks.forEach((lm) => {
      lm.scaleY = 0.01;
      lm.group.scale.y = 0.01;
    });
  }

  isTourRunning() {
    return this.tourRunning;
  }

  toggleTour() {
    if (this.tourRunning) {
      this.stopTour();
    } else {
      this.startTour();
    }
    return this.tourRunning;
  }

  startTour() {
    if (!this.segmentCurves.length) return;
    this.tourRunning = true;
    this.tourSegIndex = 0;
    this.tourPhase = "dwell";
    this.tourPhaseTimer = 0;
    this.onTourStateChange?.(true);

    const firstStop = this.journeyData.stops[0];
    if (this.airplane && this.segmentCurves[0]) {
      this.airplane.visible = true;
      this._updateAirplaneOnCurve(this.segmentCurves[0], 0.01, 0.02);
    }
    this.openShowcase(firstStop);
  }

  stopTour() {
    if (!this.tourRunning) return;
    this.tourRunning = false;
    this.tourPhase = "idle";
    this.onTourStateChange?.(false);
  }

  openShowcase(stop) {
    if (!stop || !this.slabGroup || !this.slabFrontMat) return;
    const tex = this.slabTextures.get(stop.id);
    if (tex) {
      this.slabFrontMat.map = tex;
      this.slabFrontMat.needsUpdate = true;
    }
    this.slabOrigin.set(stop.arX, stop.arY, 0.02);
    this.activeStopId = stop.id;
    this.slabOpen = true;
    this.slabGroup.visible = true;
    this.onShowcaseChange?.(stop);
  }

  closeShowcase() {
    this.slabOpen = false;
    this.activeStopId = null;
    this.onShowcaseChange?.(null);
  }

  _animate(dt, elapsed) {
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

    this.landmarks.forEach((lm) => {
      const target = !this.scanActive || this.scanBeam.position.x >= lm.x - 0.05 ? 1 : 0.01;
      lm.scaleY += (target - lm.scaleY) * Math.min(1, dt * 7.5);
      lm.group.scale.y = lm.scaleY;
    });

    if (this.flightGuideMat) {
      const targetOp = this.tourRunning ? 0.34 : 0.14;
      this.flightGuideMat.opacity += (targetOp - this.flightGuideMat.opacity) * Math.min(1, dt * 5);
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
      this.camera.lookAt(0, 0.03, 0.01);
    }

    this.beacons.forEach((b) => {
      const t = (elapsed * 0.65 + b.phase) % 1;
      const s = 1 + t * 1.05;
      b.ring.scale.set(s, s, 1);
      b.ringMat.opacity = Math.max(0, 0.62 * (1 - t));
    });

    this.leaves.forEach((l) => {
      l.mesh.position.y -= l.speedY * dt;
      l.mesh.position.x = l.baseX + Math.sin(elapsed * 1.3 + l.phase) * 0.012;
      l.mesh.rotation.z += l.spin * dt;
      l.mesh.rotation.x += l.spin * 0.5 * dt;
      if (l.mesh.position.y < -0.07) {
        l.mesh.position.y = 0.20;
      }
    });

    // Vuelo del avión 3D:
    // - Si el usuario activó "Recorrer ruta": recorrido guiado parada por parada con lámina fotográfica
    // - En reposo: vuelo ambiental continuo de Bogotá a Río con estela dorada viva
    if (this.tourRunning && this.segmentCurves.length) {
      this.tourPhaseTimer += dt;
      const stops = this.journeyData.stops;

      if (this.tourPhase === "dwell") {
        // Suave flotación sobre la ciudad actual mientras se muestra la foto
        const seg = this.segmentCurves[Math.min(this.tourSegIndex, this.segmentCurves.length - 1)];
        const hoverU = this.tourSegIndex < this.segmentCurves.length ? 0.02 : 0.98;
        this._updateAirplaneOnCurve(seg, hoverU, 0.02);

        if (this.tourPhaseTimer >= 3.0) {
          this.tourPhaseTimer = 0;
          this.closeShowcase();
          this.tourPhase = this.tourSegIndex < stops.length - 1 ? "glide" : "toPlane";
        }
      } else if (this.tourPhase === "glide") {
        const seg = this.segmentCurves[this.tourSegIndex];
        const u = Math.min(this.tourPhaseTimer / 1.25, 1);
        const eased = u * u * (3 - 2 * u);
        this._updateAirplaneOnCurve(seg, eased, 0.22);
        if (u >= 1) {
          this.tourSegIndex += 1;
          this.tourPhase = "dwell";
          this.tourPhaseTimer = 0;
          this.openShowcase(stops[this.tourSegIndex]);
        }
      } else if (this.tourPhase === "toPlane") {
        const seg = this.segmentCurves[this.segmentCurves.length - 1];
        const u = Math.min(this.tourPhaseTimer / 1.25, 1);
        const eased = u * u * (3 - 2 * u);
        this._updateAirplaneOnCurve(seg, eased, 0.22);
        if (u >= 1) {
          this.stopTour();
          this.onOpenLetter?.();
        }
      }
    } else if (this.airplane && this.fullFlightCurve) {
      this.airplane.visible = true;
      this.ambientProgress = (this.ambientProgress + dt * 0.085) % 1;
      this._updateAirplaneOnCurve(this.fullFlightCurve, this.ambientProgress, 0.13);
    }

    if (this.slabGroup) {
      const target = this.slabOpen ? 1 : 0;
      this.slabProgress += (target - this.slabProgress) * Math.min(1, dt * 6.5);
      if (this.slabProgress < 0.015 && !this.slabOpen) {
        this.slabGroup.visible = false;
      } else {
        this.slabGroup.visible = true;
        const p = this.slabProgress;
        const e = 1 - Math.pow(1 - p, 3);
        this.slabGroup.position.lerpVectors(this.slabOrigin, this.slabTarget, e);
        this.slabGroup.position.y += Math.sin(elapsed * 1.3) * 0.0025 * e;
        this.slabGroup.rotation.x = 0.04 * e;
        const sc = 0.08 + 0.92 * e;
        this.slabGroup.scale.set(sc, sc, sc);
        this.slabFrontMat.opacity = Math.min(1, p * 1.4);
      }
    }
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
    if (!hits.length) {
      if (this.slabOpen) {
        this.stopTour();
        this.closeShowcase();
      }
      return;
    }

    const { action, stopId } = hits[0].object.userData;
    if (action === "openShowcase" && this.activeStopId) {
      this.stopTour();
      this.onOpenGallery?.(this.activeStopId);
    } else if (action === "selectStop" && stopId) {
      this.stopTour();
      const stop = this.journeyData.stops.find((s) => s.id === stopId);
      if (this.activeStopId === stopId && this.slabOpen) {
        this.onOpenGallery?.(stopId);
      } else {
        this.openShowcase(stop);
      }
    } else if (action === "openLetter") {
      this.stopTour();
      this.closeShowcase();
      this.onOpenLetter?.();
    }
  }

  _computePreviewDistance(w, h) {
    const aspect = Math.max(0.35, w / Math.max(1, h));
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(20));
    return Math.max(1.48, 0.58 / (tanHalf * aspect));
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
