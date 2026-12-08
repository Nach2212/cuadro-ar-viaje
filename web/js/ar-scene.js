import * as THREE from "three";
import { MindARThree } from "mind-ar-image-three";

/**
 * Escena WebAR de galería (MindAR + Three.js):
 * - Balizas minimalistas en oro champagne sobre los 5 destinos + el avión (sin obstruir el arte)
 * - Vitrina 3D flotante de gran formato (0.68 × 0.48) que emerge desde el punto tocado
 * - Recorrido coreografiado (`toggleTour`) que viaja por la ruta dorada y despliega cada foto grande
 * - Atmósfera sutil en Tokio (partículas cálidas + hojas momiji minimalistas)
 */
export class ARExperience {
  constructor({
    container,
    journeyData,
    onOpenGallery,
    onOpenLetter,
    onTargetFound,
    onTargetLost,
    onTourStateChange
  }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onOpenGallery = onOpenGallery;
    this.onOpenLetter = onOpenLetter;
    this.onTargetFound = onTargetFound;
    this.onTargetLost = onTargetLost;
    this.onTourStateChange = onTourStateChange;

    this.mindarThree = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.anchor = null;

    this.clickableMeshes = [];
    this.beacons = [];
    this.leaves = [];
    this.motes = [];

    this.showcaseTextures = new Map();
    this.showcaseGroup = null;
    this.showcaseMesh = null;
    this.showcaseMat = null;
    this.showcaseActiveStopId = null;
    this.showcaseOrigin = new THREE.Vector3(0, 0, 0.03);
    this.showcaseTargetPos = new THREE.Vector3(0, 0.02, 0.15);
    this.showcaseProgress = 0;
    this.showcaseTargetOpen = false;

    this.flightCurve = null;
    this.segmentCurves = [];
    this.traveler = null;

    this.tourRunning = false;
    this.tourPhase = "idle"; // "idle" | "glide" | "dwell" | "toPlane"
    this.tourSegIndex = 0;
    this.tourPhaseTimer = 0;

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.running = false;
    this._onPointerUp = this._handlePointerUp.bind(this);
  }

  async start() {
    if (this.running) return;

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

    scene.add(new THREE.AmbientLight(0xfffaf2, 1.4));
    const dirLight = new THREE.DirectionalLight(0xfff2dc, 0.65);
    dirLight.position.set(0.3, 0.8, 1.2);
    scene.add(dirLight);

    this.anchor = this.mindarThree.addAnchor(0);
    this.anchor.onTargetFound = () => this.onTargetFound?.();
    this.anchor.onTargetLost = () => this.onTargetLost?.();

    this._buildBeacons();
    this._buildFlightCurves();
    this._buildShowcaseFrame();
    this._preloadShowcaseTextures();
    this._buildTokioAtmosphere();

    await this.mindarThree.start();
    this.running = true;

    renderer.domElement.addEventListener("pointerup", this._onPointerUp, { passive: true });
    renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      const elapsed = this.clock.elapsedTime;
      this._animate(dt, elapsed);
      renderer.render(scene, camera);
    });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.stopTour();

    if (this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener("pointerup", this._onPointerUp);
    }
    if (this.mindarThree) {
      try {
        this.mindarThree.stop();
        this.renderer?.setAnimationLoop(null);
      } catch {
        // Ignorar errores al liberar cámara
      }
    }

    const videos = this.container.querySelectorAll("video");
    videos.forEach((v) => {
      if (v.srcObject) {
        v.srcObject.getTracks().forEach((t) => t.stop());
        v.srcObject = null;
      }
    });

    this.showcaseTextures.forEach((tex) => tex.dispose());
    this.showcaseTextures.clear();
    this.clickableMeshes = [];
    this.beacons = [];
    this.leaves = [];
    this.motes = [];
    this.segmentCurves = [];
    this.showcaseGroup = null;
    this.traveler = null;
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
    if (this.traveler) {
      this.traveler.position.set(firstStop.arX, firstStop.arY, 0.032);
      this.traveler.visible = true;
    }
    this._openShowcaseForStop(firstStop);
  }

  stopTour() {
    if (!this.tourRunning) return;
    this.tourRunning = false;
    this.tourPhase = "idle";
    if (this.traveler) this.traveler.visible = false;
    this.onTourStateChange?.(false);
  }

  closeShowcase() {
    this.showcaseTargetOpen = false;
    this.showcaseActiveStopId = null;
  }

  _openShowcaseForStop(stop) {
    if (!stop || !this.showcaseGroup || !this.showcaseMat) return;
    const tex = this.showcaseTextures.get(stop.id);
    if (tex) {
      this.showcaseMat.map = tex;
      this.showcaseMat.needsUpdate = true;
    }
    this.showcaseOrigin.set(stop.arX, stop.arY, 0.03);
    this.showcaseActiveStopId = stop.id;
    this.showcaseTargetOpen = true;
    this.showcaseGroup.visible = true;
  }

  _preloadShowcaseTextures() {
    this.journeyData.stops.forEach((stop) => {
      const firstPhoto = stop.photos?.[0];
      // Textura tipográfica inmediata mientras carga la foto
      this.showcaseTextures.set(stop.id, this._composeShowcaseTexture(stop, null));
      if (!firstPhoto?.src) return;

      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const tex = this._composeShowcaseTexture(stop, img);
        const old = this.showcaseTextures.get(stop.id);
        this.showcaseTextures.set(stop.id, tex);
        if (this.showcaseActiveStopId === stop.id && this.showcaseMat) {
          this.showcaseMat.map = tex;
          this.showcaseMat.needsUpdate = true;
        }
        old?.dispose();
      };
      img.src = firstPhoto.src;
    });
  }

  _composeShowcaseTexture(stop, img) {
    const W = 1024;
    const H = 720;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    // Marco museo blanco puro con filete sutil
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(20, 22, 26, 0.14)";
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, W - 4, H - 4);

    const padX = 44;
    const padTop = 40;
    const photoW = W - padX * 2;
    const photoH = 510;

    ctx.fillStyle = "#F2EFE9";
    ctx.fillRect(padX, padTop, photoW, photoH);

    if (img) {
      // Cover-crop centrado respetando relación de aspecto
      const imgRatio = img.width / img.height;
      const boxRatio = photoW / photoH;
      let sx = 0,
        sy = 0,
        sw = img.width,
        sh = img.height;
      if (imgRatio > boxRatio) {
        sw = img.height * boxRatio;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / boxRatio;
        sy = (img.height - sh) / 2;
      }
      ctx.drawImage(img, sx, sy, sw, sh, padX, padTop, photoW, photoH);
    } else {
      ctx.fillStyle = "#6E737D";
      ctx.font = "300 28px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(stop.city, W / 2, padTop + photoH / 2);
    }

    // Pie editorial minimalista
    const textY = padTop + photoH + 54;
    ctx.fillStyle = "#14161A";
    ctx.font = "400 38px Georgia, serif";
    ctx.textAlign = "left";
    ctx.fillText(`0${stop.number}  ${stop.city}`, padX, textY);

    const dateText = (stop.photos?.[0]?.date || stop.country).toUpperCase();
    ctx.fillStyle = "#6E737D";
    ctx.font = "500 18px sans-serif";
    ctx.fillText(dateText, padX, textY + 34);

    ctx.fillStyle = "#B5945B";
    ctx.font = "600 17px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText("TOCAR PARA VER ÁLBUM →", W - padX, textY + 14);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildShowcaseFrame() {
    this.showcaseGroup = new THREE.Group();
    this.showcaseGroup.visible = false;

    const shadowGeo = new THREE.PlaneGeometry(0.7, 0.5);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x050608,
      transparent: true,
      opacity: 0.34,
      depthWrite: false
    });
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.position.set(0.012, -0.016, -0.008);

    const cardGeo = new THREE.PlaneGeometry(0.68, 0.48);
    this.showcaseMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1
    });
    this.showcaseMesh = new THREE.Mesh(cardGeo, this.showcaseMat);
    this.showcaseMesh.userData.action = "openShowcase";
    this.clickableMeshes.push(this.showcaseMesh);

    this.showcaseGroup.add(shadow);
    this.showcaseGroup.add(this.showcaseMesh);
    this.anchor.group.add(this.showcaseGroup);
  }

  _buildBeacons() {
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

    const coreGeo = new THREE.CircleGeometry(0.009, 24);
    const ringGeo = new THREE.RingGeometry(0.017, 0.02, 32);
    const hitGeo = new THREE.CircleGeometry(0.044, 16);

    items.forEach((item, idx) => {
      const group = new THREE.Group();
      group.position.set(item.x, item.y, 0.024);

      const colorHex = item.isPlane ? 0xc8a464 : 0xb5945b;
      const coreMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.96
      });
      const core = new THREE.Mesh(coreGeo, coreMat);

      const ringMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.6,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);

      const hitMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false
      });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData.action = item.isPlane ? "openLetter" : "selectStop";
      hitMesh.userData.stopId = item.id;
      this.clickableMeshes.push(hitMesh);

      group.add(ring);
      group.add(core);
      group.add(hitMesh);
      this.anchor.group.add(group);
      this.beacons.push({ ring, ringMat, phase: idx * 0.85 });
    });
  }

  _buildFlightCurves() {
    const waypoints = [
      ...this.journeyData.stops.map((s) => new THREE.Vector3(s.arX, s.arY, 0.022)),
      new THREE.Vector3(
        this.journeyData.christmasLetter.arX,
        this.journeyData.christmasLetter.arY,
        0.028
      )
    ];

    this.segmentCurves = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const mid = new THREE.Vector3(
        (a.x + b.x) * 0.5,
        Math.max(a.y, b.y) + 0.055,
        0.042
      );
      const seg = new THREE.QuadraticBezierCurve3(a, mid, b);
      this.segmentCurves.push(seg);

      const pts = seg.getPoints(28);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: 0xb5945b,
        transparent: true,
        opacity: 0.55
      });
      this.anchor.group.add(new THREE.Line(geo, mat));
    }

    const travGeo = new THREE.SphereGeometry(0.011, 16, 16);
    const travMat = new THREE.MeshBasicMaterial({ color: 0xfff3d6 });
    this.traveler = new THREE.Mesh(travGeo, travMat);
    this.traveler.visible = false;
    this.anchor.group.add(this.traveler);
  }

  _buildTokioAtmosphere() {
    const moteGeo = new THREE.SphereGeometry(0.004, 8, 8);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xd9be8a,
        transparent: true,
        opacity: 0.45
      });
      const mote = new THREE.Mesh(moteGeo, mat);
      const baseY = -0.04 + Math.random() * 0.16;
      mote.position.set(0.01 + Math.random() * 0.24, baseY, 0.035 + Math.random() * 0.05);
      this.anchor.group.add(mote);
      this.motes.push({ mote, mat, baseY, phase: i * 0.9 });
    }
  }

  _animate(dt, elapsed) {
    // Pulso fino de balizas
    this.beacons.forEach((b) => {
      const t = (elapsed * 0.7 + b.phase) % 1;
      const s = 1 + t * 1.1;
      b.ring.scale.set(s, s, 1);
      b.ringMat.opacity = Math.max(0, 0.55 * (1 - t));
    });

    // Motas doradas sutiles sobre Tokio
    this.motes.forEach((m) => {
      m.mote.position.y = m.baseY + Math.sin(elapsed * 1.1 + m.phase) * 0.012;
      m.mat.opacity = 0.2 + 0.35 * (0.5 + 0.5 * Math.sin(elapsed * 1.6 + m.phase));
    });

    // Coreografía del recorrido guiado
    if (this.tourRunning && this.segmentCurves.length) {
      this.tourPhaseTimer += dt;
      const stops = this.journeyData.stops;

      if (this.tourPhase === "dwell") {
        if (this.tourPhaseTimer >= 3.2) {
          this.tourPhaseTimer = 0;
          this.showcaseTargetOpen = false;
          if (this.tourSegIndex < stops.length - 1) {
            this.tourPhase = "glide";
          } else {
            this.tourPhase = "toPlane";
          }
        }
      } else if (this.tourPhase === "glide") {
        const seg = this.segmentCurves[this.tourSegIndex];
        const u = Math.min(this.tourPhaseTimer / 1.15, 1);
        const eased = u * u * (3 - 2 * u);
        if (this.traveler && seg) {
          this.traveler.position.copy(seg.getPointAt(eased));
        }
        if (u >= 1) {
          this.tourSegIndex += 1;
          this.tourPhase = "dwell";
          this.tourPhaseTimer = 0;
          this._openShowcaseForStop(stops[this.tourSegIndex]);
        }
      } else if (this.tourPhase === "toPlane") {
        const seg = this.segmentCurves[this.segmentCurves.length - 1];
        const u = Math.min(this.tourPhaseTimer / 1.2, 1);
        const eased = u * u * (3 - 2 * u);
        if (this.traveler && seg) {
          this.traveler.position.copy(seg.getPointAt(eased));
        }
        if (u >= 1) {
          this.stopTour();
          this.onOpenLetter?.();
        }
      }
    }

    // Transición suave de la vitrina 3D flotante
    if (this.showcaseGroup) {
      const targetVal = this.showcaseTargetOpen ? 1 : 0;
      const speed = 5.5;
      this.showcaseProgress += (targetVal - this.showcaseProgress) * Math.min(1, dt * speed);

      if (this.showcaseProgress < 0.015 && !this.showcaseTargetOpen) {
        this.showcaseGroup.visible = false;
      } else {
        this.showcaseGroup.visible = true;
        const p = this.showcaseProgress;
        const eased = 1 - Math.pow(1 - p, 3);
        this.showcaseGroup.position.lerpVectors(this.showcaseOrigin, this.showcaseTargetPos, eased);
        this.showcaseGroup.position.y += Math.sin(elapsed * 1.4) * 0.004 * eased;
        const sc = 0.08 + 0.92 * eased;
        this.showcaseGroup.scale.set(sc, sc, 1);
        this.showcaseMat.opacity = Math.min(1, p * 1.4);
      }
    }
  }

  _handlePointerUp(event) {
    if (!this.renderer || !this.camera || !this.clickableMeshes.length) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.clickableMeshes, false);
    if (!hits.length) return;

    const hitObj = hits[0].object;
    const { action, stopId } = hitObj.userData;

    if (action === "openShowcase" && this.showcaseActiveStopId) {
      this.stopTour();
      this.onOpenGallery?.(this.showcaseActiveStopId);
    } else if (action === "selectStop" && stopId) {
      this.stopTour();
      const stop = this.journeyData.stops.find((s) => s.id === stopId);
      if (this.showcaseActiveStopId === stopId && this.showcaseTargetOpen) {
        this.onOpenGallery?.(stopId);
      } else {
        this._openShowcaseForStop(stop);
      }
    } else if (action === "openLetter") {
      this.stopTour();
      this.closeShowcase();
      this.onOpenLetter?.();
    }
  }
}
