import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MindARThree } from "mind-ar-image-three";

/**
 * Motor WebAR espacial unificado (Three.js + GLTFLoader + MindAR):
 * - Estabilizador rígido SE(3) a 60fps (Vector3 + Quaternion.slerp + rechazo de picos por reflejo)
 *   desacoplado del filtro matricial 4x4 de MindAR para eliminar cizallamiento y temblor de pitch
 * - Monumentos 3D anclados a ras del plano del cuadro (z ≈ 0.004) sobre micro-repisas de galería
 * - Ruta aérea sutil en hilo dorado y lámina fotográfica tipo passe-partout de museo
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
    onTourStateChange
  }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onOpenGallery = onOpenGallery;
    this.onOpenLetter = onOpenLetter;
    this.onShowcaseChange = onShowcaseChange;
    this.onTargetFound = onTargetFound;
    this.onTargetLost = onTargetLost;
    this.onTourStateChange = onTourStateChange;

    this.mode = null; // "camera" | "preview"
    this.mindarThree = null;
    this.mindarAnchor = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.rootGroup = null;
    this.gltfLoader = new GLTFLoader();

    // Estado del estabilizador rígido SE(3) a 60fps
    this.isTrackingTarget = false;
    this.poseInitialized = false;
    this.outlierCount = 0;
    this.smoothPos = new THREE.Vector3();
    this.smoothQuat = new THREE.Quaternion();
    this.smoothScale = new THREE.Vector3(1, 1, 1);
    this._rawPos = new THREE.Vector3();
    this._rawQuat = new THREE.Quaternion();
    this._rawScale = new THREE.Vector3(1, 1, 1);

    this.clickableMeshes = [];
    this.landmarks = [];
    this.beacons = [];
    this.leaves = [];
    this.segmentCurves = [];
    this.flightTubeMat = null;

    this.scanBeam = null;
    this.scanActive = false;
    this.scanProgress = 0;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;

    this.airplane = null;
    this.tourRunning = false;
    this.tourPhase = "idle"; // "idle" | "dwell" | "glide" | "toPlane"
    this.tourSegIndex = 0;
    this.tourPhaseTimer = 0;

    this.slabTextures = new Map();
    this.slabGroup = null;
    this.slabMesh = null;
    this.slabFrontMat = null;
    this.slabOrigin = new THREE.Vector3(0, 0, 0.015);
    this.slabTarget = new THREE.Vector3(0, 0.035, 0.095);
    this.slabProgress = 0;
    this.slabOpen = false;
    this.activeStopId = null;

    this.orbitTarget = { x: 0.08, y: 0.035 };
    this.orbitCurrent = { x: 0.08, y: 0.035 };
    this.previewDistance = 1.48;
    this.isDragging = false;
    this.dragMoved = false;
    this.lastPointer = { x: 0, y: 0 };

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.running = false;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onResize = this._handleResize.bind(this);
  }

  async start(mode = "camera") {
    if (this.running) this.stop();
    this.mode = mode;

    if (mode === "camera") {
      await this._startCameraMode();
    } else {
      await this._startPreviewMode();
    }

    this.running = true;
    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this._onPointerDown, { passive: true });
    dom.addEventListener("pointermove", this._onPointerMove, { passive: true });
    dom.addEventListener("pointerup", this._onPointerUp, { passive: true });
    window.addEventListener("resize", this._onResize);
  }

  async _startCameraMode() {
    // MindAR opera en milisegundos (defaults nativos: filterMinCF=0.001, filterBeta=1000).
    // Usamos respuesta inmediata en MindAR para evitar cizallamiento 4x4 y aplicamos
    // nuestro estabilizador rígido SE(3) (posición + Quaternion.slerp) a 60fps.
    this.mindarThree = new MindARThree({
      container: this.container,
      imageTargetSrc: "./assets/target.mind",
      uiLoading: "no",
      uiScanning: "no",
      uiError: "no",
      maxTrack: 1,
      warmupTolerance: 5,
      missTolerance: 6,
      filterMinCF: 0.5,
      filterBeta: 5000
    });

    const { renderer, scene, camera } = this.mindarThree;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    this._addLights(scene);

    // El anchor de MindAR actúa únicamente como sensor de matriz cruda
    const anchor = this.mindarThree.addAnchor(0);
    this.mindarAnchor = anchor;

    // Grupo raíz estabilizado en SE(3) con geometría 100% rígida
    this.rootGroup = new THREE.Group();
    this.rootGroup.visible = false;
    scene.add(this.rootGroup);

    this._buildDiorama(this.rootGroup, false);

    anchor.onTargetFound = () => {
      this.isTrackingTarget = true;
      const now = performance.now();
      const awayMs = this.lastLostAt ? now - this.lastLostAt : Infinity;

      if (!this.poseInitialized || awayMs > 450) {
        this._snapPoseFromAnchor();
      }
      this.rootGroup.visible = true;
      this.onTargetFound?.();

      if (!this.hasBloomedOnce || awayMs > 10000) {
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
      if (this.rootGroup) this.rootGroup.visible = false;
      this.onTargetLost?.();
    };

    await this.mindarThree.start();
    this.clock.start();

    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._updateTrackedPose(dt);
      this._animate(dt, this.clock.elapsedTime);
      renderer.render(scene, camera);
    });
  }

  _snapPoseFromAnchor() {
    if (!this.mindarAnchor?.group || !this.rootGroup) return;
    this.mindarAnchor.group.matrix.decompose(this._rawPos, this._rawQuat, this._rawScale);
    if (!Number.isFinite(this._rawPos.x) || this._rawScale.x <= 0) return;

    this.smoothPos.copy(this._rawPos);
    this.smoothQuat.copy(this._rawQuat).normalize();
    this.smoothScale.copy(this._rawScale);
    this.outlierCount = 0;
    this.poseInitialized = true;

    this.rootGroup.position.copy(this.smoothPos);
    this.rootGroup.quaternion.copy(this.smoothQuat);
    this.rootGroup.scale.copy(this.smoothScale);
    this.rootGroup.updateMatrixWorld(true);
  }

  _updateTrackedPose(dt) {
    if (this.mode !== "camera" || !this.isTrackingTarget || !this.mindarAnchor?.group || !this.rootGroup) {
      return;
    }

    this.mindarAnchor.group.matrix.decompose(this._rawPos, this._rawQuat, this._rawScale);
    if (!Number.isFinite(this._rawPos.x) || this._rawScale.x <= 0) return;
    this._rawQuat.normalize();

    if (!this.poseInitialized) {
      this._snapPoseFromAnchor();
      return;
    }

    // Asegurar hemisferio continuo del cuaternión para evitar giros largos
    if (this.smoothQuat.dot(this._rawQuat) < 0) {
      this._rawQuat.set(-this._rawQuat.x, -this._rawQuat.y, -this._rawQuat.z, -this._rawQuat.w);
    }

    // Escala característica = ancho completo del cuadro en unidades de mundo MindAR
    const span = Math.max(1e-3, this.smoothScale.x);
    const safeDt = Math.max(0.004, dt);

    const deltaXY = Math.hypot(this._rawPos.x - this.smoothPos.x, this._rawPos.y - this.smoothPos.y) / span;
    const deltaZ = Math.abs(this._rawPos.z - this.smoothPos.z) / span;
    const deltaAngle = this.smoothQuat.angleTo(this._rawQuat);
    const scaleJump = Math.abs(this._rawScale.x - this.smoothScale.x) / span;

    // Protección contra picos aislados de homografía causados por reflejos en el vidrio
    const isGlareSpike = deltaAngle > 0.52 || scaleJump > 0.30 || deltaZ > 0.45;
    if (isGlareSpike && this.outlierCount < 3) {
      this.outlierCount += 1;
      const guardAlpha = 1 - Math.exp(-1.6 * safeDt);
      this.smoothPos.lerp(this._rawPos, guardAlpha);
      this.smoothQuat.slerp(this._rawQuat, guardAlpha);
      this.smoothScale.lerp(this._rawScale, guardAlpha);
    } else {
      this.outlierCount = 0;

      const velXY = deltaXY / safeDt; // anchos de cuadro por segundo
      const velZ = deltaZ / safeDt;
      const velAng = deltaAngle / safeDt; // rad/s

      // Ganancias adaptativas independientes de FPS:
      // - Mano quieta: amortiguación fuerte (cero micro-vibración ni cabeceo de pitch)
      // - Mano en movimiento: respuesta ágil pegada al papel sin efecto elástico
      const tXY = THREE.MathUtils.clamp((velXY - 0.035) / 0.55, 0, 1);
      const lambdaXY = THREE.MathUtils.lerp(9.0, 32.0, tXY);
      const alphaXY = 1 - Math.exp(-lambdaXY * safeDt);

      const tZ = THREE.MathUtils.clamp((velZ - 0.06) / 0.85, 0, 1);
      const lambdaZ = THREE.MathUtils.lerp(4.0, 18.0, tZ);
      const alphaZ = 1 - Math.exp(-lambdaZ * safeDt);

      const tRot = THREE.MathUtils.clamp((velAng - 0.30) / 1.45, 0, 1);
      const lambdaRot = THREE.MathUtils.lerp(4.2, 22.0, tRot);
      const alphaRot = 1 - Math.exp(-lambdaRot * safeDt);

      this.smoothPos.x += (this._rawPos.x - this.smoothPos.x) * alphaXY;
      this.smoothPos.y += (this._rawPos.y - this.smoothPos.y) * alphaXY;
      this.smoothPos.z += (this._rawPos.z - this.smoothPos.z) * alphaZ;
      this.smoothQuat.slerp(this._rawQuat, alphaRot);
      this.smoothScale.lerp(this._rawScale, alphaZ);
    }

    this.rootGroup.position.copy(this.smoothPos);
    this.rootGroup.quaternion.copy(this.smoothQuat);
    this.rootGroup.scale.copy(this.smoothScale);
    this.rootGroup.updateMatrixWorld(true);
  }

  async _startPreviewMode() {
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
    camera.position.set(0.11, 0.05, this.previewDistance);
    camera.lookAt(0, 0.03, 0.01);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    this._addLights(scene);
    this.rootGroup = new THREE.Group();
    scene.add(this.rootGroup);

    this._buildDiorama(this.rootGroup, true);
    this.triggerScanBloom();
    this.clock.start();

    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._animate(dt, this.clock.elapsedTime);
      renderer.render(scene, camera);
    });
  }

  stop() {
    if (!this.running && !this.mindarThree) return;
    this.running = false;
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
    this.flightTubeMat = null;
    this.rootGroup = null;
    this.slabGroup = null;
    this.airplane = null;
    this.isTrackingTarget = false;
    this.poseInitialized = false;
    this.outlierCount = 0;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;
  }

  _addLights(scene) {
    scene.add(new THREE.HemisphereLight(0xfffaf2, 0x3b3834, 1.4));

    const key = new THREE.DirectionalLight(0xfff6e8, 1.35);
    key.position.set(0.65, 1.15, 1.45);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xd9be8a, 0.55);
    fill.position.set(-0.85, 0.35, 0.9);
    scene.add(fill);
  }

  _buildDiorama(group, includeArtworkPlane) {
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

    // Haz luminoso sutil al detectar el cuadro
    this.scanBeam = new THREE.Mesh(
      new THREE.PlaneGeometry(0.012, 0.74),
      new THREE.MeshBasicMaterial({ color: 0xc8a464, transparent: true, opacity: 0, depthWrite: false })
    );
    this.scanBeam.position.set(-0.52, 0, 0.006);
    this.scanBeam.visible = false;
    group.add(this.scanBeam);

    this._buildBeacons(group);
    this._buildFlightTubes(group);
    this._buildPhotoSlab(group);
    this._preloadSlabTextures();
    this._buildTokioAtmosphere(group);
    this._loadAllGlbModels(group);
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
    grad.addColorStop(0, "rgba(18, 17, 15, 0.24)");
    grad.addColorStop(0.6, "rgba(18, 17, 15, 0.09)");
    grad.addColorStop(1, "rgba(18, 17, 15, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    ctx.restore();
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  async _loadAllGlbModels(root) {
    // Micro-repisa arquitectónica de bronce oscuro a ras del cuadro (sin discos negros flotantes)
    const ledgeGeo = new THREE.BoxGeometry(0.088, 0.0032, 0.024);
    const ledgeMat = new THREE.MeshStandardMaterial({ color: 0x2c2925, roughness: 0.55, metalness: 0.2 });
    const trimGeo = new THREE.BoxGeometry(0.090, 0.0014, 0.002);
    const trimMat = new THREE.MeshBasicMaterial({ color: 0xc29f61 });

    const shadowTex = this._createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(0.115, 0.042);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false
    });

    // Anclaje a ras de la superficie del cuadro (z = 0.012 para el centro de la micro-repisa de 0.024)
    const configs = [
      { id: "bogota", x: -0.40, y: -0.052, z: 0.013 },
      { id: "mexico", x: -0.24, y: -0.064, z: 0.013 },
      { id: "hollywood", x: -0.07, y: -0.032, z: 0.013 },
      { id: "tokio", x: 0.12, y: -0.058, z: 0.013 },
      { id: "rio", x: 0.34, y: -0.062, z: 0.013 }
    ];

    const anchors = {};
    configs.forEach((cfg) => {
      const g = new THREE.Group();
      g.position.set(cfg.x, cfg.y, cfg.z);

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.position.set(0, -0.004, -0.010);

      const ledge = new THREE.Mesh(ledgeGeo, ledgeMat);
      ledge.position.y = -0.0016;

      const trim = new THREE.Mesh(trimGeo, trimMat);
      trim.position.set(0, -0.001, 0.0122);

      const hit = new THREE.Mesh(
        new THREE.SphereGeometry(0.082, 12, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hit.position.y = 0.055;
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

      if (!this.running) return;

      // 1. Bogotá — Tucán colombiano + taza de café de pie (+Y)
      const mToucan = this._normalizeModel(toucan, 0.125);
      mToucan.position.set(-0.012, 0, 0);
      mToucan.rotation.y = 0.45;
      this._registerClickable(mToucan, "selectStop", "bogota");
      anchors.bogota.add(mToucan);

      const mCoffee = this._normalizeModel(coffee, 0.058);
      mCoffee.position.set(0.030, 0, 0.006);
      mCoffee.rotation.y = -0.3;
      this._registerClickable(mCoffee, "selectStop", "bogota");
      anchors.bogota.add(mCoffee);

      // 2. México — Pirámide Maya escalonada de pie (+Y)
      const mMexico = this._normalizeModel(mexico, 0.145);
      mMexico.rotation.y = 0.35;
      this._registerClickable(mMexico, "selectStop", "mexico");
      anchors.mexico.add(mMexico);

      // 3. Los Ángeles — Letras arquitectónicas 3D HOLLYWOOD (sin domo verde opaco) + cámara clásica
      const mHollywoodSign = this._buildHollywoodSign();
      this._registerClickable(mHollywoodSign, "selectStop", "hollywood");
      anchors.hollywood.add(mHollywoodSign);

      const mCamera = this._normalizeModel(cameraModel, 0.052);
      mCamera.position.set(0.044, 0, 0.008);
      mCamera.rotation.y = -0.55;
      this._registerClickable(mCamera, "selectStop", "hollywood");
      anchors.hollywood.add(mCamera);

      // 4. Tokio — Puerta Torii + Shiba Inu (Hachiko)
      const mTorii = this._normalizeModel(torii, 0.148);
      mTorii.position.set(-0.010, 0, 0);
      this._registerClickable(mTorii, "selectStop", "tokio");
      anchors.tokio.add(mTorii);

      const mShiba = this._normalizeModel(shiba, 0.066);
      mShiba.position.set(0.046, 0, 0.008);
      mShiba.rotation.y = -0.35;
      this._registerClickable(mShiba, "selectStop", "tokio");
      anchors.tokio.add(mShiba);

      // 5. Río de Janeiro — Bahía y montañas mirando al frente (+Z)
      const mRio = this._normalizeModel(rio, 0.185);
      mRio.rotation.y = Math.PI - 0.25;
      this._registerClickable(mRio, "selectStop", "rio");
      anchors.rio.add(mRio);

      // Avión comercial 3D real orientado hacia +Z
      const mPlane = this._normalizeModel(plane, 0.078);
      mPlane.rotation.y = Math.PI / 2;
      const planeHolder = new THREE.Group();
      planeHolder.add(mPlane);
      planeHolder.visible = false;
      root.add(planeHolder);
      this.airplane = planeHolder;
    } catch (err) {
      console.error("Error cargando modelos GLB:", err);
    }
  }

  _buildHollywoodSign() {
    const signGroup = new THREE.Group();

    // Estructura fina de soporte tipo celosía alineada sobre las letras del cuadro
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a3834, roughness: 0.55, metalness: 0.4 });
    const postGeo = new THREE.CylinderGeometry(0.0008, 0.0008, 0.028, 6);
    [-0.048, -0.024, 0, 0.024, 0.048].forEach((px) => {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(px - 0.014, 0.014, -0.003);
      signGroup.add(post);
    });

    // Letras blancas arquitectónicas con relieve 3D por capas
    const makeLetterTex = (fillColor, strokeColor) => {
      const cv = document.createElement("canvas");
      cv.width = 768;
      cv.height = 160;
      const ctx = cv.getContext("2d");
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.font = "800 96px 'Plus Jakarta Sans', 'Arial Black', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (strokeColor) {
        ctx.lineJoin = "miter";
        ctx.lineWidth = 6;
        ctx.strokeStyle = strokeColor;
        ctx.strokeText("HOLLYWOOD", cv.width / 2, 84);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText("HOLLYWOOD", cv.width / 2, 84);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };

    const frontTex = makeLetterTex("#FAF8F3", "rgba(20, 20, 19, 0.38)");
    const sideTex = makeLetterTex("#4A4740", null);
    const planeGeo = new THREE.PlaneGeometry(0.138, 0.029);

    [-0.0045, -0.003, -0.0015].forEach((dz) => {
      const layer = new THREE.Mesh(
        planeGeo,
        new THREE.MeshBasicMaterial({ map: sideTex, transparent: true, alphaTest: 0.12 })
      );
      layer.position.set(-0.014, 0.031, dz);
      signGroup.add(layer);
    });

    const frontFace = new THREE.Mesh(
      planeGeo,
      new THREE.MeshBasicMaterial({ map: frontTex, transparent: true, alphaTest: 0.12 })
    );
    frontFace.position.set(-0.014, 0.031, 0.0005);
    signGroup.add(frontFace);

    return signGroup;
  }

  _buildBeacons(root) {
    const letter = this.journeyData.christmasLetter;
    const g = new THREE.Group();
    g.position.set(letter.arX, letter.arY, 0.012);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.007, 14, 14),
      new THREE.MeshBasicMaterial({ color: 0xc8a464 })
    );
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xc8a464,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.018, 0.0205, 32), ringMat);
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.058, 12, 12),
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
      new THREE.Vector3(-0.40, 0.02, 0.015),
      new THREE.Vector3(-0.24, 0.01, 0.015),
      new THREE.Vector3(-0.07, 0.03, 0.015),
      new THREE.Vector3(0.12, 0.015, 0.015),
      new THREE.Vector3(0.34, 0.01, 0.015),
      new THREE.Vector3(this.journeyData.christmasLetter.arX, this.journeyData.christmasLetter.arY, 0.015)
    ];

    this.flightTubeMat = new THREE.MeshBasicMaterial({
      color: 0xc9a668,
      transparent: true,
      opacity: 0.24,
      depthWrite: false
    });

    this.segmentCurves = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = new THREE.Vector3((a.x + b.x) * 0.5, Math.max(a.y, b.y) + 0.068, 0.042);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      this.segmentCurves.push(curve);

      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 28, 0.00095, 6, false), this.flightTubeMat);
      root.add(tube);
    }
  }

  _buildPhotoSlab(root) {
    this.slabGroup = new THREE.Group();
    this.slabGroup.visible = false;

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.54, 0.39),
      new THREE.MeshBasicMaterial({ color: 0x080807, transparent: true, opacity: 0.26, depthWrite: false })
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

    // Passe-partout editorial papel algodón cálido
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
    const leafGeo = new THREE.PlaneGeometry(0.015, 0.015);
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

    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(leafGeo, mats[i % mats.length]);
      const baseX = 0.02 + Math.random() * 0.22;
      const y = -0.06 + Math.random() * 0.24;
      const z = 0.014 + Math.random() * 0.055;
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
      this.scanBeam.material.opacity = 0.7;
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
    if (this.airplane) {
      this.airplane.position.set(firstStop.arX, firstStop.arY + 0.025, 0.025);
      this.airplane.visible = true;
    }
    this.openShowcase(firstStop);
  }

  stopTour() {
    if (!this.tourRunning) return;
    this.tourRunning = false;
    this.tourPhase = "idle";
    if (this.airplane) this.airplane.visible = false;
    this.onTourStateChange?.(false);
  }

  openShowcase(stop) {
    if (!stop || !this.slabGroup || !this.slabFrontMat) return;
    const tex = this.slabTextures.get(stop.id);
    if (tex) {
      this.slabFrontMat.map = tex;
      this.slabFrontMat.needsUpdate = true;
    }
    this.slabOrigin.set(stop.arX, stop.arY, 0.015);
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
    }

    this.landmarks.forEach((lm) => {
      const target = !this.scanActive || this.scanBeam.position.x >= lm.x - 0.05 ? 1 : 0.01;
      lm.scaleY += (target - lm.scaleY) * Math.min(1, dt * 7.5);
      lm.group.scale.y = lm.scaleY;
    });

    // Hilo aéreo: muy sutil en reposo, más visible durante el recorrido
    if (this.flightTubeMat) {
      const targetOp = this.tourRunning ? 0.78 : 0.24;
      this.flightTubeMat.opacity += (targetOp - this.flightTubeMat.opacity) * Math.min(1, dt * 5);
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
      b.ringMat.opacity = Math.max(0, 0.58 * (1 - t));
    });

    this.leaves.forEach((l) => {
      l.mesh.position.y -= l.speedY * dt;
      l.mesh.position.x = l.baseX + Math.sin(elapsed * 1.3 + l.phase) * 0.012;
      l.mesh.rotation.z += l.spin * dt;
      l.mesh.rotation.x += l.spin * 0.5 * dt;
      if (l.mesh.position.y < -0.07) {
        l.mesh.position.y = 0.18;
      }
    });

    if (this.tourRunning && this.segmentCurves.length) {
      this.tourPhaseTimer += dt;
      const stops = this.journeyData.stops;

      if (this.tourPhase === "dwell") {
        if (this.tourPhaseTimer >= 3.0) {
          this.tourPhaseTimer = 0;
          this.closeShowcase();
          this.tourPhase = this.tourSegIndex < stops.length - 1 ? "glide" : "toPlane";
        }
      } else if (this.tourPhase === "glide") {
        const seg = this.segmentCurves[this.tourSegIndex];
        const u = Math.min(this.tourPhaseTimer / 1.15, 1);
        const eased = u * u * (3 - 2 * u);
        if (this.airplane && seg && this.rootGroup) {
          const p = seg.getPointAt(eased);
          const next = seg.getPointAt(Math.min(1, eased + 0.02));
          this.airplane.position.copy(p);
          this.airplane.lookAt(this.rootGroup.localToWorld(next.clone()));
        }
        if (u >= 1) {
          this.tourSegIndex += 1;
          this.tourPhase = "dwell";
          this.tourPhaseTimer = 0;
          this.openShowcase(stops[this.tourSegIndex]);
        }
      } else if (this.tourPhase === "toPlane") {
        const seg = this.segmentCurves[this.segmentCurves.length - 1];
        const u = Math.min(this.tourPhaseTimer / 1.2, 1);
        const eased = u * u * (3 - 2 * u);
        if (this.airplane && seg && this.rootGroup) {
          const p = seg.getPointAt(eased);
          const next = seg.getPointAt(Math.min(1, eased + 0.02));
          this.airplane.position.copy(p);
          this.airplane.lookAt(this.rootGroup.localToWorld(next.clone()));
        }
        if (u >= 1) {
          this.stopTour();
          this.onOpenLetter?.();
        }
      }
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
    if (this.mode === "camera" && (!this.isTrackingTarget || !this.rootGroup?.visible)) return;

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
