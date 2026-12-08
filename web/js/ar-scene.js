import * as THREE from "three";
import { MindARThree } from "mind-ar-image-three";

/**
 * Motor WebAR espacial unificado (Three.js + MindAR):
 * - Funciona idéntico en cámara real (MindAR) y en vista previa 3D interactiva (órbita táctil).
 * - Esculturas 3D emergiendo del cuadro con animación de barrido al detectar la obra:
 *   1. Bogotá: cordillera andina facetada + capilla iluminada
 *   2. Ciudad de México: pirámide escalonada de Teotihuacán + sol terracota
 *   3. Los Ángeles: palmeras 3D inclinadas
 *   4. Tokio: Monte Fuji nevado + puerta Torii bermellón + faroles + 18 hojas momiji en profundidad
 *   5. Río de Janeiro: Pan de Azúcar + cresta del Corcovado + lámina de bahía
 * - Arcos 3D volumétricos (TubeGeometry) + avión 3D modelado volando en altura z
 * - Láminas fotográficas 3D con grosor físico real que se alzan desde cada ciudad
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

    this.clickableMeshes = [];
    this.landmarks = [];
    this.beacons = [];
    this.leaves = [];
    this.lanterns = [];
    this.segmentCurves = [];

    this.scanBeam = null;
    this.scanActive = false;
    this.scanProgress = 0;

    this.airplane = null;
    this.tourRunning = false;
    this.tourPhase = "idle"; // "idle" | "dwell" | "glide" | "toPlane"
    this.tourSegIndex = 0;
    this.tourPhaseTimer = 0;

    this.slabTextures = new Map();
    this.slabGroup = null;
    this.slabMesh = null;
    this.slabFrontMat = null;
    this.slabOrigin = new THREE.Vector3(0, 0, 0.04);
    this.slabTarget = new THREE.Vector3(0, 0.04, 0.22);
    this.slabProgress = 0;
    this.slabOpen = false;
    this.activeStopId = null;

    // Órbita interactiva para modo vista previa 3D
    this.orbitTarget = { x: 0.12, y: -0.34 };
    this.orbitCurrent = { x: 0.12, y: -0.34 };
    this.previewDistance = 1.45;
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
      filterMinCF: 0.0001,
      filterBeta: 0.001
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
      this.triggerScanBloom();
    };
    anchor.onTargetLost = () => this.onTargetLost?.();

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
    camera.position.set(0.18, -0.45, this.previewDistance);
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
    this.lanterns = [];
    this.segmentCurves = [];
    this.rootGroup = null;
    this.slabGroup = null;
    this.airplane = null;
  }

  _addLights(scene) {
    scene.add(new THREE.AmbientLight(0xfffaf2, 1.15));
    const key = new THREE.DirectionalLight(0xfff2dc, 1.25);
    key.position.set(0.6, 0.9, 1.4);
    scene.add(key);

    const rim = new THREE.DirectionalLight(0xd4a96a, 0.6);
    rim.position.set(-0.8, -0.4, 0.8);
    scene.add(rim);
  }

  _buildDiorama(group, includeArtworkPlane) {
    if (includeArtworkPlane) {
      const loader = new THREE.TextureLoader();
      const baseTex = loader.load("./assets/target-cuadro.jpg", (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
      });
      const baseGeo = new THREE.PlaneGeometry(1.0, 0.75);
      const baseMat = new THREE.MeshStandardMaterial({
        map: baseTex,
        roughness: 0.92,
        metalness: 0.0
      });
      const baseMesh = new THREE.Mesh(baseGeo, baseMat);
      baseMesh.position.z = -0.002;
      group.add(baseMesh);

      // Canto sutil del bastidor del cuadro en 3D
      const backing = new THREE.Mesh(
        new THREE.BoxGeometry(1.02, 0.77, 0.018),
        new THREE.MeshStandardMaterial({ color: 0x22201d, roughness: 0.8 })
      );
      backing.position.z = -0.012;
      group.add(backing);
    }

    // Haz luminoso de escaneo AR
    const beamGeo = new THREE.PlaneGeometry(0.018, 0.76);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xd9b36c,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    this.scanBeam = new THREE.Mesh(beamGeo, beamMat);
    this.scanBeam.position.set(-0.52, 0, 0.014);
    this.scanBeam.visible = false;
    group.add(this.scanBeam);

    this._build3DLandmarks(group);
    this._buildBeacons(group);
    this._buildFlightTubes(group);
    this._build3DAirplane(group);
    this._buildPhotoSlab(group);
    this._preloadSlabTextures();
    this._buildTokioAtmosphere(group);
  }

  _build3DLandmarks(root) {
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xd6c7b0, roughness: 0.65 });
    const terracottaMat = new THREE.MeshStandardMaterial({ color: 0xb85241, roughness: 0.5 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xc99c57, roughness: 0.4, metalness: 0.25 });
    const inkMat = new THREE.MeshStandardMaterial({ color: 0x1d2d44, roughness: 0.7 });
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xf8f6f1, roughness: 0.5 });
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x5c8098,
      transparent: true,
      opacity: 0.55,
      roughness: 0.25
    });

    // 1. BOGOTÁ — Cordillera facetada + Capilla de Monserrate
    const bogota = new THREE.Group();
    bogota.position.set(-0.40, 0.0, 0);
    const peak1 = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.07, 4), inkMat);
    peak1.rotation.x = Math.PI / 2;
    peak1.rotation.y = Math.PI / 4;
    peak1.position.set(-0.015, 0.005, 0.032);
    const peak2 = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.052, 4), stoneMat);
    peak2.rotation.x = Math.PI / 2;
    peak2.rotation.y = Math.PI / 4;
    peak2.position.set(0.022, -0.006, 0.024);
    const chapel = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.022), snowMat);
    chapel.position.set(-0.015, 0.008, 0.068);
    bogota.add(peak1, peak2, chapel);
    root.add(bogota);
    this.landmarks.push({ id: "bogota", group: bogota, x: -0.40, scaleZ: 0.01 });

    // 2. MÉXICO — Pirámide escalonada de Teotihuacán + Sol terracota
    const mexico = new THREE.Group();
    mexico.position.set(-0.24, -0.02, 0);
    [
      [0.056, 0.014, 0.007],
      [0.04, 0.014, 0.021],
      [0.024, 0.014, 0.035]
    ].forEach(([r, h, z]) => {
      const tier = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.8, r, h, 4), goldMat);
      tier.rotation.x = Math.PI / 2;
      tier.rotation.y = Math.PI / 4;
      tier.position.z = z;
      mexico.add(tier);
    });
    const sun = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.004, 24), terracottaMat);
    sun.position.set(0.032, 0.048, 0.045);
    mexico.add(sun);
    root.add(mexico);
    this.landmarks.push({ id: "mexico", group: mexico, x: -0.24, scaleZ: 0.01 });

    // 3. LOS ÁNGELES — Palmeras 3D sobre colina dorada
    const hollywood = new THREE.Group();
    hollywood.position.set(-0.07, 0.02, 0);
    [
      [-0.018, -0.008, 0.065, 0.14],
      [0.004, 0.004, 0.082, -0.08],
      [0.022, -0.004, 0.055, -0.18]
    ].forEach(([px, py, h, lean]) => {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0038, h, 8), inkMat);
      trunk.rotation.x = Math.PI / 2;
      trunk.rotation.z = lean;
      trunk.position.set(px, py, h / 2);
      const crown = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.012, 6), goldMat);
      crown.rotation.x = -Math.PI / 2;
      crown.position.set(px - lean * 0.02, py, h + 0.004);
      hollywood.add(trunk, crown);
    });
    root.add(hollywood);
    this.landmarks.push({ id: "hollywood", group: hollywood, x: -0.07, scaleZ: 0.01 });

    // 4. TOKIO — Monte Fuji nevado + Puerta Torii 3D bermellón
    const tokio = new THREE.Group();
    tokio.position.set(0.12, -0.015, 0);
    const fuji = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.072, 16), inkMat);
    fuji.rotation.x = Math.PI / 2;
    fuji.position.set(0.01, 0.035, 0.036);
    const fujiCap = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.026, 16), snowMat);
    fujiCap.rotation.x = Math.PI / 2;
    fujiCap.position.set(0.01, 0.035, 0.061);

    // Puerta Torii 3D vertical
    const pillarL = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.004, 0.058, 10), terracottaMat);
    pillarL.rotation.x = Math.PI / 2;
    pillarL.position.set(-0.026, -0.015, 0.029);
    const pillarR = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.004, 0.058, 10), terracottaMat);
    pillarR.rotation.x = Math.PI / 2;
    pillarR.position.set(0.008, -0.015, 0.029);
    const lintelTop = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.008, 0.007), terracottaMat);
    lintelTop.position.set(-0.009, -0.015, 0.059);
    const lintelMid = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.006, 0.005), terracottaMat);
    lintelMid.position.set(-0.009, -0.015, 0.045);

    tokio.add(fuji, fujiCap, pillarL, pillarR, lintelTop, lintelMid);
    root.add(tokio);
    this.landmarks.push({ id: "tokio", group: tokio, x: 0.12, scaleZ: 0.01 });

    // 5. RÍO DE JANEIRO — Pan de Azúcar + Bahía translúcida + Cristo
    const rio = new THREE.Group();
    rio.position.set(0.34, -0.02, 0);
    const bay = new THREE.Mesh(new THREE.CircleGeometry(0.068, 24), waterMat);
    bay.position.set(-0.01, -0.01, 0.008);
    const sugarloaf = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.064, 14), stoneMat);
    sugarloaf.rotation.x = Math.PI / 2;
    sugarloaf.position.set(-0.015, 0.015, 0.032);
    const corcovado = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.052, 10), inkMat);
    corcovado.rotation.x = Math.PI / 2;
    corcovado.position.set(0.045, 0.024, 0.026);
    const christ = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.004, 0.018), snowMat);
    christ.position.set(0.045, 0.024, 0.058);
    rio.add(bay, sugarloaf, corcovado, christ);
    root.add(rio);
    this.landmarks.push({ id: "rio", group: rio, x: 0.34, scaleZ: 0.01 });
  }

  _buildBeacons(root) {
    const items = [
      ...this.journeyData.stops.map((s) => ({
        id: s.id,
        x: s.arX,
        y: s.arY,
        isPlane: false
      })),
      {
        id: this.journeyData.christmasLetter.id,
        x: this.journeyData.christmasLetter.arX,
        y: this.journeyData.christmasLetter.arY,
        isPlane: true
      }
    ];

    const coreGeo = new THREE.SphereGeometry(0.009, 14, 14);
    const ringGeo = new THREE.RingGeometry(0.02, 0.024, 32);
    const hitGeo = new THREE.SphereGeometry(0.052, 12, 12);

    items.forEach((item, idx) => {
      const g = new THREE.Group();
      g.position.set(item.x, item.y, 0.072);

      const color = item.isPlane ? 0xd9b36c : 0xb85241;
      const core = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({ color }));
      const ringMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);

      const hitMesh = new THREE.Mesh(
        hitGeo,
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hitMesh.userData.action = item.isPlane ? "openLetter" : "selectStop";
      hitMesh.userData.stopId = item.id;
      this.clickableMeshes.push(hitMesh);

      g.add(ring, core, hitMesh);
      root.add(g);
      this.beacons.push({ ring, ringMat, phase: idx * 0.8 });
    });
  }

  _buildFlightTubes(root) {
    const pts = [
      ...this.journeyData.stops.map((s) => new THREE.Vector3(s.arX, s.arY, 0.07)),
      new THREE.Vector3(
        this.journeyData.christmasLetter.arX,
        this.journeyData.christmasLetter.arY,
        0.075
      )
    ];

    const tubeMat = new THREE.MeshStandardMaterial({
      color: 0xd9b36c,
      emissive: 0x7d5d24,
      emissiveIntensity: 0.45,
      transparent: true,
      opacity: 0.82
    });

    this.segmentCurves = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = new THREE.Vector3((a.x + b.x) * 0.5, Math.max(a.y, b.y) + 0.06, 0.175);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      this.segmentCurves.push(curve);

      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.0024, 6, false), tubeMat);
      root.add(tube);
    }
  }

  _build3DAirplane(root) {
    const plane = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf8f6f1, roughness: 0.3 });
    const wingMat = new THREE.MeshStandardMaterial({ color: 0xc99c57, roughness: 0.35, metalness: 0.25 });

    // Fuselaje orientado a +Z para usar lookAt
    const fuselage = new THREE.Mesh(new THREE.ConeGeometry(0.008, 0.056, 10), bodyMat);
    fuselage.rotation.x = Math.PI / 2;

    const wings = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.0025, 0.015), wingMat);
    wings.position.set(0, 0, -0.003);

    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.002, 0.008), wingMat);
    tail.position.set(0, 0, -0.022);

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.014, 0.01), bodyMat);
    fin.position.set(0, 0.007, -0.021);

    plane.add(fuselage, wings, tail, fin);
    plane.visible = false;
    root.add(plane);
    this.airplane = plane;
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
    // 18 hojas momiji flotando en profundidad 3D real frente a Tokio
    const palette = ["#A84A3A", "#C98A3A", "#8A3427"];
    const leafGeo = new THREE.PlaneGeometry(0.022, 0.022);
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

    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(leafGeo, mats[i % mats.length]);
      const baseX = -0.02 + Math.random() * 0.28;
      const y = -0.14 + Math.random() * 0.34;
      const z = 0.04 + Math.random() * 0.16;
      m.position.set(baseX, y, z);
      root.add(m);
      this.leaves.push({
        mesh: m,
        baseX,
        speedY: 0.026 + Math.random() * 0.024,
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
      lm.scaleZ = 0.01;
      lm.group.scale.z = 0.01;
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
      this.airplane.position.set(firstStop.arX, firstStop.arY, 0.075);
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
    this.slabOrigin.set(stop.arX, stop.arY, 0.05);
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
    // Barrido luminoso y brote 3D de monumentos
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
      lm.scaleZ += (target - lm.scaleZ) * Math.min(1, dt * 6.5);
      lm.group.scale.z = lm.scaleZ;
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
      this.camera.lookAt(0, 0.03, 0.04);
    }

    // Pulso de balizas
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
      if (l.mesh.position.y < -0.14) {
        l.mesh.position.y = 0.2;
      }
    });

    // Recorrido coreografiado del avión 3D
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
        this.slabGroup.rotation.x = 0.08 * e;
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
    this.orbitTarget.y = Math.max(-0.42, Math.min(0.28, this.orbitTarget.y + dy * 0.0045));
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
    // Ajustar distancia para que el ancho 1.0 del cuadro quepa entero tanto en móvil vertical como en escritorio
    return Math.max(1.42, 0.58 / (tanHalf * aspect));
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
