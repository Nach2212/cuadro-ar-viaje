import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MindARThree } from "mind-ar-image-three";

/**
 * Motor WebAR espacial unificado (Three.js + GLTFLoader + MindAR):
 * - Modelos .glb reales cargados en paralelo (Catedral, Pirámide Maya, Palmeras, Torii + Shiba Inu, Río y Avión)
 * - Orientados de pie hacia arriba (+Y) sobre pedestales arquitectónicos frente a cada parada
 * - Barrido luminoso al detectar el cuadro que hace brotar los monumentos hacia arriba (+Y)
 * - Ruta curva en altura (+Y) con avión 3D volando y láminas fotográficas 3D flotantes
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
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.rootGroup = null;
    this.gltfLoader = new GLTFLoader();

    this.clickableMeshes = [];
    this.landmarks = [];
    this.beacons = [];
    this.leaves = [];
    this.segmentCurves = [];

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
    this.slabOrigin = new THREE.Vector3(0, 0, 0.08);
    this.slabTarget = new THREE.Vector3(0, 0.06, 0.24);
    this.slabProgress = 0;
    this.slabOpen = false;
    this.activeStopId = null;

    // Vista frontal ligeramente elevada para leer los modelos de pie (+Y)
    this.orbitTarget = { x: 0.10, y: 0.04 };
    this.orbitCurrent = { x: 0.10, y: 0.04 };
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
    this.mindarThree = new MindARThree({
      container: this.container,
      imageTargetSrc: "./assets/target.mind",
      uiLoading: "no",
      uiScanning: "no",
      uiError: "no",
      maxTrack: 1,
      warmupTolerance: 2,
      missTolerance: 22,
      filterMinCF: 0.0005,
      filterBeta: 0.003
    });

    const { renderer, scene, camera } = this.mindarThree;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    this._addLights(scene);
    const anchor = this.mindarThree.addAnchor(0);
    this.rootGroup = anchor.group;

    this._buildDiorama(this.rootGroup, false);

    anchor.onTargetFound = () => {
      this.onTargetFound?.();
      const awayMs = this.lastLostAt ? performance.now() - this.lastLostAt : Infinity;
      if (!this.hasBloomedOnce || awayMs > 8000) {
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
      this.lastLostAt = performance.now();
      this.onTargetLost?.();
    };

    await this.mindarThree.start();

    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this._animate(dt, this.clock.elapsedTime);
      renderer.render(scene, camera);
    });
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
    camera.position.set(0.14, 0.06, this.previewDistance);
    camera.lookAt(0, 0.04, 0.04);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    this._addLights(scene);
    this.rootGroup = new THREE.Group();
    scene.add(this.rootGroup);

    this._buildDiorama(this.rootGroup, true);
    this.triggerScanBloom();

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
    this.rootGroup = null;
    this.slabGroup = null;
    this.airplane = null;
    this.hasBloomedOnce = false;
    this.lastLostAt = 0;
  }

  _addLights(scene) {
    scene.add(new THREE.HemisphereLight(0xfffaf2, 0x3b3834, 1.35));

    const key = new THREE.DirectionalLight(0xfff5e4, 1.45);
    key.position.set(0.7, 1.2, 1.5);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xd9be8a, 0.65);
    fill.position.set(-0.9, 0.4, 0.9);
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
        new THREE.MeshStandardMaterial({ map: baseTex, roughness: 0.92, metalness: 0 })
      );
      baseMesh.position.z = -0.002;
      group.add(baseMesh);

      const backing = new THREE.Mesh(
        new THREE.BoxGeometry(1.02, 0.77, 0.018),
        new THREE.MeshStandardMaterial({ color: 0x22201d, roughness: 0.85 })
      );
      backing.position.z = -0.012;
      group.add(backing);
    }

    // Haz luminoso de barrido horizontal
    this.scanBeam = new THREE.Mesh(
      new THREE.PlaneGeometry(0.018, 0.76),
      new THREE.MeshBasicMaterial({ color: 0xd9b36c, transparent: true, opacity: 0, depthWrite: false })
    );
    this.scanBeam.position.set(-0.52, 0, 0.014);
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
    // Centrar en X/Z y apoyar la base exactamente sobre Y = 0 para crecer hacia arriba (+Y)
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

  async _loadAllGlbModels(root) {
    const pedGeo = new THREE.CylinderGeometry(0.056, 0.052, 0.005, 32);
    const pedMat = new THREE.MeshStandardMaterial({ color: 0x242321, roughness: 0.6 });
    const rimGeo = new THREE.RingGeometry(0.053, 0.057, 32);
    const rimMat = new THREE.MeshBasicMaterial({ color: 0xb5945b, side: THREE.DoubleSide });

    const configs = [
      { id: "bogota", x: -0.40, y: -0.04, z: 0.075 },
      { id: "mexico", x: -0.24, y: -0.06, z: 0.075 },
      { id: "hollywood", x: -0.07, y: -0.02, z: 0.075 },
      { id: "tokio", x: 0.12, y: -0.055, z: 0.075 },
      { id: "rio", x: 0.34, y: -0.06, z: 0.075 }
    ];

    const anchors = {};
    configs.forEach((cfg) => {
      const g = new THREE.Group();
      g.position.set(cfg.x, cfg.y, cfg.z);

      const pedestal = new THREE.Mesh(pedGeo, pedMat);
      pedestal.position.y = -0.0025;
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.rotation.x = -Math.PI / 2;
      rim.position.y = 0.0005;

      // Hit sphere invisible generoso sobre el monumento de pie (+Y)
      const hit = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 12, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hit.position.y = 0.06;
      hit.userData.action = "selectStop";
      hit.userData.stopId = cfg.id;
      this.clickableMeshes.push(hit);

      g.add(pedestal, rim, hit);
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
      const mToucan = this._normalizeModel(toucan, 0.145);
      mToucan.position.set(-0.01, 0, 0);
      mToucan.rotation.y = 0.45;
      this._registerClickable(mToucan, "selectStop", "bogota");
      anchors.bogota.add(mToucan);

      const mCoffee = this._normalizeModel(coffee, 0.068);
      mCoffee.position.set(0.036, 0, 0.02);
      mCoffee.rotation.y = -0.3;
      this._registerClickable(mCoffee, "selectStop", "bogota");
      anchors.bogota.add(mCoffee);

      // 2. México — Pirámide Maya escalonada de pie (+Y)
      const mMexico = this._normalizeModel(mexico, 0.165);
      mMexico.rotation.y = 0.35;
      this._registerClickable(mMexico, "selectStop", "mexico");
      anchors.mexico.add(mMexico);

      // 3. Los Ángeles — Letrero HOLLYWOOD sobre colina + cámara clásica de cine de pie (+Y)
      const mHollywoodSign = this._buildHollywoodSign();
      this._registerClickable(mHollywoodSign, "selectStop", "hollywood");
      anchors.hollywood.add(mHollywoodSign);

      const mCamera = this._normalizeModel(cameraModel, 0.055);
      mCamera.position.set(0.042, 0, 0.034);
      mCamera.rotation.y = -0.55;
      this._registerClickable(mCamera, "selectStop", "hollywood");
      anchors.hollywood.add(mCamera);

      // 4. Tokio — Puerta Torii + Shiba Inu (Hachiko) al lado de pie (+Y)
      const mTorii = this._normalizeModel(torii, 0.165);
      mTorii.position.set(-0.012, 0, 0);
      this._registerClickable(mTorii, "selectStop", "tokio");
      anchors.tokio.add(mTorii);

      const mShiba = this._normalizeModel(shiba, 0.075);
      mShiba.position.set(0.052, 0, 0.018);
      mShiba.rotation.y = -0.35;
      this._registerClickable(mShiba, "selectStop", "tokio");
      anchors.tokio.add(mShiba);

      // 5. Río de Janeiro — Pan de Azúcar / Cristo Redentor mirando al frente (+Z)
      const mRio = this._normalizeModel(rio, 0.21);
      mRio.rotation.y = Math.PI - 0.25;
      this._registerClickable(mRio, "selectStop", "rio");
      anchors.rio.add(mRio);

      // Avión comercial 3D real orientado hacia +Z (su nariz original apunta a -X)
      const mPlane = this._normalizeModel(plane, 0.09);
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

    // Colina suave de base
    const hillGeo = new THREE.SphereGeometry(0.065, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.5);
    hillGeo.scale(1.3, 0.65, 0.85);
    const hillMat = new THREE.MeshStandardMaterial({ color: 0x6c6e58, roughness: 0.92, metalness: 0.02 });
    const hill = new THREE.Mesh(hillGeo, hillMat);
    hill.position.set(-0.008, 0, -0.012);
    signGroup.add(hill);

    // Postes metálicos detrás del letrero
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a3936, roughness: 0.6, metalness: 0.35 });
    const postGeo = new THREE.CylinderGeometry(0.0018, 0.0018, 0.060, 8);
    [-0.056, -0.028, 0, 0.028, 0.056].forEach((px) => {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(px - 0.012, 0.050, -0.016);
      signGroup.add(post);
    });

    // Placa tipográfica HOLLYWOOD de alto contraste mirando hacia +Z
    const cv = document.createElement("canvas");
    cv.width = 512;
    cv.height = 128;
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, 512, 128);
    ctx.font = "900 66px 'Arial Black', Impact, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(18, 17, 16, 0.65)";
    ctx.strokeText("HOLLYWOOD", 256, 66);
    ctx.fillStyle = "#FAF8F3";
    ctx.fillText("HOLLYWOOD", 256, 66);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const faceMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x2c2b28, transparent: true, opacity: 0.0 });
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.155, 0.038, 0.006), [
      backMat, backMat, backMat, backMat, faceMat, backMat
    ]);
    panel.position.set(-0.012, 0.076, -0.010);
    signGroup.add(panel);

    return signGroup;
  }

  _buildBeacons(root) {
    const letter = this.journeyData.christmasLetter;
    const g = new THREE.Group();
    g.position.set(letter.arX, letter.arY, 0.08);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.01, 14, 14),
      new THREE.MeshBasicMaterial({ color: 0xd9b36c })
    );
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd9b36c,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.026, 32), ringMat);
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 12, 12),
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
      new THREE.Vector3(-0.40, 0.04, 0.08),
      new THREE.Vector3(-0.24, 0.02, 0.08),
      new THREE.Vector3(-0.07, 0.06, 0.08),
      new THREE.Vector3(0.12, 0.025, 0.08),
      new THREE.Vector3(0.34, 0.02, 0.08),
      new THREE.Vector3(this.journeyData.christmasLetter.arX, this.journeyData.christmasLetter.arY, 0.08)
    ];

    const tubeMat = new THREE.MeshStandardMaterial({
      color: 0xd9b36c,
      emissive: 0x7d5d24,
      emissiveIntensity: 0.4,
      transparent: true,
      opacity: 0.8
    });

    this.segmentCurves = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = new THREE.Vector3((a.x + b.x) * 0.5, Math.max(a.y, b.y) + 0.16, 0.13);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      this.segmentCurves.push(curve);

      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 26, 0.0022, 6, false), tubeMat);
      root.add(tube);
    }
  }

  _buildPhotoSlab(root) {
    this.slabGroup = new THREE.Group();
    this.slabGroup.visible = false;

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.42),
      new THREE.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: 0.36, depthWrite: false })
    );
    shadow.position.set(0.012, -0.016, -0.025);

    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ed, roughness: 0.4 });
    this.slabFrontMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 });

    this.slabMesh = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.40, 0.012), [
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
    const H = 730;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#141413";
    ctx.fillRect(0, 0, W, H);

    const photoH = 610;
    if (img) {
      const ir = img.width / img.height;
      const br = W / photoH;
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (ir > br) {
        sw = img.height * br;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / br;
        sy = (img.height - sh) / 2;
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, photoH);
    }

    ctx.fillStyle = "#F4F2ED";
    ctx.font = "400 38px Georgia, serif";
    ctx.textAlign = "left";
    ctx.fillText(stop.city, 36, 682);

    ctx.fillStyle = "#B5945B";
    ctx.font = "500 22px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`${stop.dateRange}  ·  Ver álbum →`, W - 36, 680);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildTokioAtmosphere(root) {
    const palette = ["#A84A3A", "#C98A3A", "#8A3427"];
    const leafGeo = new THREE.PlaneGeometry(0.02, 0.02);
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

    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(leafGeo, mats[i % mats.length]);
      const baseX = 0.01 + Math.random() * 0.24;
      const y = -0.08 + Math.random() * 0.28;
      const z = 0.05 + Math.random() * 0.14;
      m.position.set(baseX, y, z);
      root.add(m);
      this.leaves.push({
        mesh: m,
        baseX,
        speedY: 0.025 + Math.random() * 0.022,
        phase: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 2.2
      });
    }
  }

  triggerScanBloom() {
    this.scanActive = true;
    this.scanProgress = 0;
    if (this.scanBeam) {
      this.scanBeam.visible = true;
      this.scanBeam.material.opacity = 0.85;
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
      this.airplane.position.set(firstStop.arX, firstStop.arY + 0.04, 0.08);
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
    this.slabOrigin.set(stop.arX, stop.arY, 0.08);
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
    // Barrido luminoso y brote hacia arriba (+Y) de los modelos 3D
    if (this.scanActive && this.scanBeam) {
      this.scanProgress += dt / 1.15;
      const sweepX = -0.52 + this.scanProgress * 1.04;
      this.scanBeam.position.x = sweepX;
      if (this.scanProgress >= 1) {
        this.scanActive = false;
        this.scanBeam.visible = false;
      }
    }

    this.landmarks.forEach((lm) => {
      const target = !this.scanActive || this.scanBeam.position.x >= lm.x - 0.05 ? 1 : 0.01;
      lm.scaleY += (target - lm.scaleY) * Math.min(1, dt * 6.5);
      lm.group.scale.y = lm.scaleY;
    });

    // Órbita suave en vista previa 3D
    if (this.mode === "preview" && this.camera) {
      this.orbitCurrent.x += (this.orbitTarget.x - this.orbitCurrent.x) * Math.min(1, dt * 7);
      this.orbitCurrent.y += (this.orbitTarget.y - this.orbitCurrent.y) * Math.min(1, dt * 7);
      const r = this.previewDistance;
      this.camera.position.set(
        Math.sin(this.orbitCurrent.x) * r,
        Math.sin(this.orbitCurrent.y) * r,
        Math.cos(this.orbitCurrent.x) * Math.cos(this.orbitCurrent.y) * r
      );
      this.camera.lookAt(0, 0.04, 0.04);
    }

    // Pulso de baliza en el avión
    this.beacons.forEach((b) => {
      const t = (elapsed * 0.72 + b.phase) % 1;
      const s = 1 + t * 1.1;
      b.ring.scale.set(s, s, 1);
      b.ringMat.opacity = Math.max(0, 0.65 * (1 - t));
    });

    // Hojas momiji 3D frente a Tokio
    this.leaves.forEach((l) => {
      l.mesh.position.y -= l.speedY * dt;
      l.mesh.position.x = l.baseX + Math.sin(elapsed * 1.4 + l.phase) * 0.015;
      l.mesh.rotation.z += l.spin * dt;
      l.mesh.rotation.x += l.spin * 0.6 * dt;
      if (l.mesh.position.y < -0.08) {
        l.mesh.position.y = 0.2;
      }
    });

    // Recorrido coreografiado del avión 3D real
    if (this.tourRunning && this.segmentCurves.length) {
      this.tourPhaseTimer += dt;
      const stops = this.journeyData.stops;

      if (this.tourPhase === "dwell") {
        if (this.tourPhaseTimer >= 3.2) {
          this.tourPhaseTimer = 0;
          this.closeShowcase();
          this.tourPhase = this.tourSegIndex < stops.length - 1 ? "glide" : "toPlane";
        }
      } else if (this.tourPhase === "glide") {
        const seg = this.segmentCurves[this.tourSegIndex];
        const u = Math.min(this.tourPhaseTimer / 1.15, 1);
        const eased = u * u * (3 - 2 * u);
        if (this.airplane && seg) {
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
        if (this.airplane && seg) {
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

    // Lámina fotográfica 3D emergiendo del cuadro
    if (this.slabGroup) {
      const target = this.slabOpen ? 1 : 0;
      this.slabProgress += (target - this.slabProgress) * Math.min(1, dt * 6);
      if (this.slabProgress < 0.015 && !this.slabOpen) {
        this.slabGroup.visible = false;
      } else {
        this.slabGroup.visible = true;
        const p = this.slabProgress;
        const e = 1 - Math.pow(1 - p, 3);
        this.slabGroup.position.lerpVectors(this.slabOrigin, this.slabTarget, e);
        this.slabGroup.position.y += Math.sin(elapsed * 1.4) * 0.004 * e;
        this.slabGroup.rotation.x = 0.06 * e;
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
