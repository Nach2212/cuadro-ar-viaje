import * as THREE from "three";
import { MindARThree } from "mind-ar-image-three";

/**
 * Escena WebAR editorial (MindAR + Three.js):
 * - Puntos de luz delicados con aros concéntricos finos por parada
 * - Mini-postales 3D enmarcadas con tus fotos reales flotando sobre cada ciudad (z = 0.068)
 * - Ruta de vuelo 3D animada con avión minimalista
 * - Hojas momiji 3D + orbes bokeh cálidos sobre Tokio
 */
export class ARExperience {
  constructor({ container, journeyData, onSelectPin, onTargetFound, onTargetLost }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onSelectPin = onSelectPin;
    this.onTargetFound = onTargetFound;
    this.onTargetLost = onTargetLost;

    this.mindarThree = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.anchor = null;

    this.clickableMeshes = [];
    this.pinGroups = new Map();
    this.postcardGroups = [];
    this.leaves = [];
    this.bokehOrbs = [];
    this.flightCurve = null;
    this.flightPlane = null;
    this.tourActive = false;
    this.tourProgress = 0;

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

    const ambient = new THREE.AmbientLight(0xfffaf2, 1.35);
    scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffe6cc, 0.7);
    dirLight.position.set(0.4, 0.8, 1.2);
    scene.add(dirLight);

    this.anchor = this.mindarThree.addAnchor(0);
    this.anchor.onTargetFound = () => {
      this.onTargetFound?.();
      this.playFlightTour();
    };
    this.anchor.onTargetLost = () => this.onTargetLost?.();

    this._buildBeacons();
    this._buildFloatingPostcards();
    this._buildFlightRoute();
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

    this.clickableMeshes = [];
    this.pinGroups.clear();
    this.postcardGroups = [];
    this.leaves = [];
    this.bokehOrbs = [];
    this.flightCurve = null;
    this.flightPlane = null;
  }

  playFlightTour() {
    if (!this.flightCurve || !this.flightPlane) return;
    this.tourActive = true;
    this.tourProgress = 0;
    this.flightPlane.visible = true;
  }

  markStopVisited(id) {
    const entry = this.pinGroups.get(id);
    if (!entry) return;
    entry.visited = true;
    entry.ringMat.color.setHex(0xd49b54);
    entry.coreMat.color.setHex(0xd49b54);
  }

  _createMonogramTexture(stop) {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 192;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#F4EFE6";
    ctx.fillRect(0, 0, 256, 192);

    ctx.strokeStyle = "rgba(29, 45, 68, 0.16)";
    ctx.lineWidth = 3;
    ctx.strokeRect(14, 14, 228, 164);

    ctx.fillStyle = "#C25947";
    ctx.font = "600 18px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`0${stop.number}`, 128, 72);

    ctx.fillStyle = "#1D2D44";
    ctx.font = "italic 28px Georgia, serif";
    ctx.fillText(stop.city, 128, 114);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createPlaneSpriteTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");

    ctx.translate(48, 48);
    ctx.strokeStyle = "#1D2D44";
    ctx.fillStyle = "#FAF7F2";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(30, 0);
    ctx.lineTo(-22, -18);
    ctx.lineTo(-10, 0);
    ctx.lineTo(-22, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createBokehTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(48, 48, 4, 48, 48, 46);
    grad.addColorStop(0, "rgba(255, 232, 175, 0.72)");
    grad.addColorStop(0.5, "rgba(212, 155, 84, 0.25)");
    grad.addColorStop(1, "rgba(212, 155, 84, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 96, 96);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createMapleLeafTexture(colorHex) {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");

    ctx.translate(48, 52);
    ctx.fillStyle = colorHex;
    ctx.beginPath();
    ctx.moveTo(0, -34);
    ctx.lineTo(7, -14);
    ctx.lineTo(26, -20);
    ctx.lineTo(15, -3);
    ctx.lineTo(30, 8);
    ctx.lineTo(10, 10);
    ctx.lineTo(14, 24);
    ctx.lineTo(2, 16);
    ctx.lineTo(0, 32);
    ctx.lineTo(-2, 16);
    ctx.lineTo(-14, 24);
    ctx.lineTo(-10, 10);
    ctx.lineTo(-30, 8);
    ctx.lineTo(-15, -3);
    ctx.lineTo(-26, -20);
    ctx.lineTo(-7, -14);
    ctx.closePath();
    ctx.fill();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildBeacons() {
    const items = [
      ...this.journeyData.stops.map((s) => ({
        id: s.id,
        x: s.arX,
        y: s.arY,
        color: 0xc25947
      })),
      {
        id: this.journeyData.christmasLetter.id,
        x: this.journeyData.christmasLetter.arX,
        y: this.journeyData.christmasLetter.arY,
        color: 0xd49b54
      }
    ];

    const coreGeo = new THREE.CircleGeometry(0.011, 24);
    const ringGeo = new THREE.RingGeometry(0.019, 0.023, 32);
    const hitGeo = new THREE.CircleGeometry(0.036, 16);

    items.forEach((item, idx) => {
      const group = new THREE.Group();
      group.position.set(item.x, item.y, 0.025);

      const coreMat = new THREE.MeshBasicMaterial({ color: item.color, transparent: true, opacity: 0.95 });
      const core = new THREE.Mesh(coreGeo, coreMat);

      const ringMat = new THREE.MeshBasicMaterial({
        color: item.color,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);

      const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData.pinId = item.id;
      this.clickableMeshes.push(hitMesh);

      group.add(ring);
      group.add(core);
      group.add(hitMesh);
      this.anchor.group.add(group);
      this.pinGroups.set(item.id, { group, ring, ringMat, coreMat, phase: idx * 0.9, visited: false });
    });
  }

  _buildFloatingPostcards() {
    const loader = new THREE.TextureLoader();

    this.journeyData.stops.forEach((stop, idx) => {
      const group = new THREE.Group();
      const baseY = stop.arY + 0.088;
      const baseZ = 0.068;
      group.position.set(stop.arX, baseY, baseZ);
      group.rotation.z = idx % 2 === 0 ? -0.045 : 0.045;

      // Sombra sutil detrás de la postal
      const shadowGeo = new THREE.PlaneGeometry(0.118, 0.09);
      const shadowMat = new THREE.MeshBasicMaterial({
        color: 0x1d2d44,
        transparent: true,
        opacity: 0.16,
        depthWrite: false
      });
      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.position.set(0.004, -0.005, -0.004);

      // Marco blanco editorial
      const frameGeo = new THREE.PlaneGeometry(0.114, 0.088);
      const frameMat = new THREE.MeshBasicMaterial({ color: 0xfaf7f2 });
      const frame = new THREE.Mesh(frameGeo, frameMat);

      // Foto interior (real si existe, o monograma editorial de respaldo)
      const firstPhoto = stop.subChapters?.length
        ? stop.subChapters[0].photos?.[0]?.src
        : stop.photos?.[0]?.src;

      const photoGeo = new THREE.PlaneGeometry(0.102, 0.074);
      const photoMat = new THREE.MeshBasicMaterial({
        map: this._createMonogramTexture(stop)
      });
      if (firstPhoto) {
        loader.load(
          firstPhoto,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            photoMat.map = tex;
            photoMat.needsUpdate = true;
          },
          undefined,
          () => {
            // Mantiene el monograma editorial si la foto aún no está subida
          }
        );
      }

      const photoMesh = new THREE.Mesh(photoGeo, photoMat);
      photoMesh.position.set(0, 0.002, 0.002);
      photoMesh.userData.pinId = stop.id;
      this.clickableMeshes.push(photoMesh);

      group.add(shadow);
      group.add(frame);
      group.add(photoMesh);
      this.anchor.group.add(group);
      this.postcardGroups.push({ group, baseY, baseZ, phase: idx * 1.15 });
    });
  }

  _buildFlightRoute() {
    const pts = [
      ...this.journeyData.stops.map((s) => new THREE.Vector3(s.arX, s.arY, 0.022)),
      new THREE.Vector3(
        this.journeyData.christmasLetter.arX,
        this.journeyData.christmasLetter.arY,
        0.032
      )
    ];

    this.flightCurve = new THREE.CatmullRomCurve3(pts);
    const sampled = this.flightCurve.getPoints(56);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(sampled);
    const lineMat = new THREE.LineDashedMaterial({
      color: 0xd49b54,
      dashSize: 0.015,
      gapSize: 0.012,
      transparent: true,
      opacity: 0.78
    });
    const line = new THREE.Line(lineGeo, lineMat);
    line.computeLineDistances();
    this.anchor.group.add(line);

    const planeMat = new THREE.SpriteMaterial({
      map: this._createPlaneSpriteTexture(),
      transparent: true,
      depthWrite: false
    });
    this.flightPlane = new THREE.Sprite(planeMat);
    this.flightPlane.scale.set(0.048, 0.048, 1);
    this.flightPlane.visible = false;
    this.anchor.group.add(this.flightPlane);
  }

  _buildTokioAtmosphere() {
    const bokehTex = this._createBokehTexture();
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.SpriteMaterial({
        map: bokehTex,
        transparent: true,
        opacity: 0.6,
        depthWrite: false
      });
      const orb = new THREE.Sprite(mat);
      const s = 0.05 + Math.random() * 0.04;
      orb.scale.set(s, s, 1);
      const baseY = -0.02 + Math.random() * 0.14;
      orb.position.set(0.02 + i * 0.04, baseY, 0.04);
      this.anchor.group.add(orb);
      this.bokehOrbs.push({ orb, mat, baseY, phase: i * 1.2 });
    }

    const palette = ["#C25947", "#A93F32", "#D49B54"];
    const textures = palette.map((c) => this._createMapleLeafTexture(c));

    for (let i = 0; i < 16; i++) {
      const mat = new THREE.SpriteMaterial({
        map: textures[i % textures.length],
        transparent: true,
        opacity: 0.82,
        depthWrite: false
      });
      const sprite = new THREE.Sprite(mat);
      const scale = 0.018 + Math.random() * 0.018;
      sprite.scale.set(scale, scale, 1);

      const x = -0.04 + Math.random() * 0.32;
      const y = -0.14 + Math.random() * 0.34;
      const z = 0.03 + Math.random() * 0.12;
      sprite.position.set(x, y, z);

      this.anchor.group.add(sprite);
      this.leaves.push({
        sprite,
        speedY: 0.024 + Math.random() * 0.022,
        swayAmp: 0.01 + Math.random() * 0.014,
        phase: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 1.5,
        baseX: x
      });
    }
  }

  _animate(dt, elapsed) {
    this.pinGroups.forEach((p) => {
      const pulse = 1 + ((elapsed * 0.85 + p.phase) % 1) * 0.8;
      p.ring.scale.set(pulse, pulse, 1);
      p.ringMat.opacity = Math.max(0, 0.7 * (1 - ((elapsed * 0.85 + p.phase) % 1)));
    });

    this.postcardGroups.forEach((pc) => {
      pc.group.position.y = pc.baseY + Math.sin(elapsed * 1.4 + pc.phase) * 0.005;
      pc.group.position.z = pc.baseZ + Math.cos(elapsed * 1.1 + pc.phase) * 0.003;
    });

    this.bokehOrbs.forEach((b) => {
      b.orb.position.y = b.baseY + Math.sin(elapsed * 1.1 + b.phase) * 0.012;
      b.mat.opacity = 0.35 + 0.3 * (0.5 + 0.5 * Math.sin(elapsed * 1.8 + b.phase));
    });

    this.leaves.forEach((l) => {
      l.sprite.position.y -= l.speedY * dt;
      l.sprite.position.x = l.baseX + Math.sin(elapsed * 1.3 + l.phase) * l.swayAmp;
      l.sprite.material.rotation += l.rotSpeed * dt;
      if (l.sprite.position.y < -0.14) {
        l.sprite.position.y = 0.2;
        l.baseX = -0.04 + Math.random() * 0.32;
      }
    });

    if (this.tourActive && this.flightCurve && this.flightPlane) {
      this.tourProgress += dt / 5.5;
      if (this.tourProgress >= 1) {
        this.tourProgress = 1;
        this.tourActive = false;
        this.flightPlane.visible = false;
      } else {
        const pos = this.flightCurve.getPointAt(this.tourProgress);
        const tangent = this.flightCurve.getTangentAt(this.tourProgress);
        this.flightPlane.position.copy(pos);
        this.flightPlane.material.rotation = Math.atan2(tangent.y, tangent.x);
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
    if (hits.length > 0) {
      const pinId = hits[0].object.userData.pinId;
      if (pinId) this.onSelectPin?.(pinId);
    }
  }
}
