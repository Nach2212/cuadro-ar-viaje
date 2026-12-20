import * as THREE from "three";
import { loadCachedGlbTemplate } from "./ar-scene.js?v=12";

/**
 * Globo terráqueo 3D interactivo de portada (Three.js WebGL):
 * - Cartografía editorial en tinta y acuarela (globe-map.png) sobre papel algodón (#F4F2ED)
 * - Los 5 monumentos 3D reales brotando radialmente desde sus coordenadas geográficas exactas
 * - Arcos ortodrómicos (Great-Circle) intercontinentales con el avión 3D cruzando el Pacífico
 * - Rotación táctil con inercia suave, toque sobre países y pausa total de GPU al entrar al AR
 */
export class GlobeExperience {
  constructor({ container, journeyData, onSelectStop }) {
    this.container = container;
    this.journeyData = journeyData;
    this.onSelectStop = onSelectStop;

    this.radius = 1.0;
    this.renderer = null;
    this.scene = null;
    this.camera = null;

    this.pitchGroup = null;
    this.yawGroup = null;

    // Orientación inicial enfocando América (Bogotá · México · Los Ángeles)
    this.yaw = this._lonToYaw(-92);
    this.pitch = THREE.MathUtils.degToRad(14);
    this.targetYaw = null;
    this.targetPitch = null;
    this.yawVel = -0.055; // deriva suave inicial hacia el Pacífico y Tokio
    this.pitchVel = 0;

    this.cameraDist = 3.15;
    this.targetDistBoost = 0;
    this.currentDistBoost = 0;

    this.isDragging = false;
    this.dragMoved = false;
    this.userInteracting = false;
    this.idleTimer = 0;
    this.lastPointer = { x: 0, y: 0 };

    this.earthMesh = null;
    this.clickableMeshes = [];
    this.stopPins = new Map();
    this.pulseRings = [];
    this.activeStopId = null;

    this.flightCurve = null;
    this.airplane = null;
    this.flightProgress = 0.28; // arranca cruzando entre Norteamérica y el Pacífico
    this.contrailGeo = null;
    this.contrailCount = 28;
    this._lookMat = new THREE.Matrix4();

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.paused = false;
    this.initialized = false;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onResize = this._handleResize.bind(this);
  }

  init() {
    if (this.initialized || !this.container) return;
    this.initialized = true;

    const w = this.container.clientWidth || 380;
    const h = this.container.clientHeight || 360;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance"
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0xf4f2ed, 0);
    this.container.innerHTML = "";
    this.container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 25);
    this.cameraDist = this._computeCameraDistance(w, h);
    camera.position.set(0, 0, this.cameraDist);
    camera.lookAt(0, 0, 0);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    this._addLights(scene);

    this.pitchGroup = new THREE.Group();
    this.yawGroup = new THREE.Group();
    this.pitchGroup.add(this.yawGroup);
    scene.add(this.pitchGroup);

    this._buildPlanet(this.yawGroup, scene);
    this._buildStopAnchorsAndRoutes(this.yawGroup);
    this._loadGlobeModels();

    const dom = renderer.domElement;
    dom.addEventListener("pointerdown", this._onPointerDown, { passive: true });
    dom.addEventListener("pointermove", this._onPointerMove, { passive: true });
    dom.addEventListener("pointerup", this._onPointerUp, { passive: true });
    dom.addEventListener("pointercancel", this._onPointerUp, { passive: true });
    window.addEventListener("resize", this._onResize);

    this.resume();
  }

  pause() {
    if (!this.initialized || this.paused) return;
    this.paused = true;
    this.renderer?.setAnimationLoop(null);
  }

  resume() {
    if (!this.initialized) {
      this.init();
      return;
    }
    if (!this.paused && this.renderer) {
      this.clock.start();
      this.renderer.setAnimationLoop(() => this._tick());
      return;
    }
    this.paused = false;
    this._handleResize();
    this.clock.start();
    this.renderer?.setAnimationLoop(() => this._tick());
  }

  focusStop(stopId) {
    if (!stopId) {
      this.activeStopId = null;
      this.targetYaw = null;
      this.targetPitch = null;
      this.targetDistBoost = 0;
      this._updatePinHighlights();
      this.onSelectStop?.(null);
      return;
    }

    const stop = this.journeyData.stops.find((s) => s.id === stopId);
    if (!stop) return;

    this.activeStopId = stop.id;
    const rawGoalYaw = this._lonToYaw(stop.lon);
    // Camino angular más corto (cruza el Pacífico de forma natural entre América y Tokio)
    const delta = Math.atan2(Math.sin(rawGoalYaw - this.yaw), Math.cos(rawGoalYaw - this.yaw));
    this.targetYaw = this.yaw + delta;
    this.targetPitch = THREE.MathUtils.clamp(THREE.MathUtils.degToRad(stop.lat) * 0.88, -0.72, 0.72);
    this.targetDistBoost = -0.32;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.idleTimer = 0;

    this._updatePinHighlights();
    this.onSelectStop?.(stop);
  }

  _lonToYaw(lon) {
    const az = (lon + 180) * (Math.PI / 180);
    return Math.PI * 0.5 - az;
  }

  _latLonToVec3(lat, lon, r = this.radius) {
    const pol = (90 - lat) * (Math.PI / 180);
    const az = (lon + 180) * (Math.PI / 180);
    return new THREE.Vector3(
      -r * Math.cos(az) * Math.sin(pol),
      r * Math.cos(pol),
      r * Math.sin(az) * Math.sin(pol)
    );
  }

  _createSurfaceFrame(lat, lon, altitude = 0.004) {
    const pos = this._latLonToVec3(lat, lon, this.radius + altitude);
    const up = pos.clone().normalize();

    const worldNorth = new THREE.Vector3(0, 1, 0);
    const north = worldNorth.sub(up.clone().multiplyScalar(up.y));
    if (north.lengthSq() < 1e-5) north.set(0, 0, 1);
    north.normalize();

    const east = new THREE.Vector3().crossVectors(north, up).normalize();
    const south = north.clone().negate();

    const basis = new THREE.Matrix4().makeBasis(east, up, south);
    const holder = new THREE.Group();
    holder.position.copy(pos);
    holder.quaternion.setFromRotationMatrix(basis);
    return holder;
  }

  _addLights(scene) {
    scene.add(new THREE.HemisphereLight(0xfffcf5, 0x8f887b, 1.45));

    const sun = new THREE.DirectionalLight(0xfff7e8, 1.15);
    sun.position.set(2.2, 2.4, 3.2);
    scene.add(sun);

    const rim = new THREE.DirectionalLight(0xd9c298, 0.5);
    rim.position.set(-2.4, -0.8, 1.6);
    scene.add(rim);
  }

  _buildPlanet(yawGroup, scene) {
    const loader = new THREE.TextureLoader();
    const mapTex = loader.load("./assets/globe-map.png", (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(4, this.renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    });

    const earth = new THREE.Mesh(
      new THREE.SphereGeometry(this.radius, 64, 48),
      new THREE.MeshStandardMaterial({
        map: mapTex,
        roughness: 0.92,
        metalness: 0.01
      })
    );
    this.earthMesh = earth;
    yawGroup.add(earth);

    // Aro meridiano arquitectónico tipo globo de estudio (latón fino)
    const armillary = new THREE.Mesh(
      new THREE.RingGeometry(1.145, 1.153, 96),
      new THREE.MeshBasicMaterial({
        color: 0xb89658,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide
      })
    );
    armillary.rotation.set(0.32, 0.24, -0.38);
    scene.add(armillary);

    // Sombra suave bajo el planeta para anclarlo sobre el papel algodón
    const cv = document.createElement("canvas");
    cv.width = 128;
    cv.height = 128;
    const ctx = cv.getContext("2d");
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
    grad.addColorStop(0, "rgba(20, 19, 17, 0.16)");
    grad.addColorStop(0.6, "rgba(20, 19, 17, 0.05)");
    grad.addColorStop(1, "rgba(20, 19, 17, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const shTex = new THREE.CanvasTexture(cv);
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.1, 0.44),
      new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false })
    );
    shadowPlane.position.set(0, -1.24, -0.2);
    scene.add(shadowPlane);
  }

  _buildGreatCirclePoints(latA, lonA, latB, lonB, segments = 44) {
    const uA = this._latLonToVec3(latA, lonA, 1).normalize();
    const uB = this._latLonToVec3(latB, lonB, 1).normalize();
    const dot = THREE.MathUtils.clamp(uA.dot(uB), -0.985, 0.9995);
    const omega = Math.acos(dot);
    const sinOmega = Math.sin(omega) || 1e-4;
    const peakAlt = Math.min(0.135, 0.045 + 0.13 * (omega / Math.PI));

    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const wA = Math.sin((1 - t) * omega) / sinOmega;
      const wB = Math.sin(t * omega) / sinOmega;
      const dir = uA.clone().multiplyScalar(wA).addScaledVector(uB, wB).normalize();
      const r = this.radius + 0.008 + peakAlt * Math.sin(Math.PI * t);
      pts.push(dir.multiplyScalar(r));
    }
    return pts;
  }

  _buildStopAnchorsAndRoutes(yawGroup) {
    const stops = this.journeyData.stops;

    const discGeo = new THREE.CylinderGeometry(0.036, 0.040, 0.008, 24);
    const pulseGeo = new THREE.RingGeometry(0.044, 0.054, 32);

    stops.forEach((stop, index) => {
      const frame = this._createSurfaceFrame(stop.lat, stop.lon, 0.003);

      const discMat = new THREE.MeshStandardMaterial({
        color: 0x24221f,
        roughness: 0.5,
        metalness: 0.25
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.y = 0.004;

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xc8a464,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(pulseGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.004;

      // Esfera táctil generosa para facilitar el toque con el dedo en el globo
      const hit = new THREE.Mesh(
        new THREE.SphereGeometry(0.155, 12, 12),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      hit.position.y = 0.085;
      hit.userData.stopId = stop.id;
      this.clickableMeshes.push(hit);

      const modelMount = new THREE.Group();
      modelMount.position.y = 0.008;
      // Inclinar 58° hacia el norte local para que la fachada frontal (+Z) de cada monumento mire al espectador en 3/4
      modelMount.rotation.x = -1.02;

      frame.add(disc, ring, hit, modelMount);
      yawGroup.add(frame);

      this.stopPins.set(stop.id, { frame, discMat, ringMat, modelMount });
      this.pulseRings.push({ ring, ringMat, phase: index * 0.22 });
    });

    // Arcos ortodrómicos intercontinentales: Bogotá -> México -> LA -> Tokio -> Río (y retorno suave a Bogotá)
    const routeDashMat = new THREE.LineDashedMaterial({
      color: 0xa84a3a,
      transparent: true,
      opacity: 0.42,
      dashSize: 0.032,
      gapSize: 0.022
    });

    const fullPts = [];
    for (let i = 0; i < stops.length; i++) {
      const a = stops[i];
      const b = stops[(i + 1) % stops.length];
      const segCount = i >= 2 ? 60 : 36; // más resolución en el cruce del Pacífico
      const arcPts = this._buildGreatCirclePoints(a.lat, a.lon, b.lat, b.lon, segCount);

      if (i < stops.length - 1) {
        const geo = new THREE.BufferGeometry().setFromPoints(arcPts);
        const line = new THREE.Line(geo, routeDashMat);
        line.computeLineDistances();
        yawGroup.add(line);
      }

      for (let k = 0; k < arcPts.length; k++) {
        if (i > 0 && k === 0) continue;
        fullPts.push(arcPts[k]);
      }
    }

    this.flightCurve = new THREE.CatmullRomCurve3(fullPts, true);

    // Estela viva detrás del avión 3D alrededor del mundo
    const positions = new Float32Array(this.contrailCount * 3);
    this.contrailGeo = new THREE.BufferGeometry();
    this.contrailGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const contrail = new THREE.Line(
      this.contrailGeo,
      new THREE.LineBasicMaterial({ color: 0xc8a464, transparent: true, opacity: 0.85 })
    );
    contrail.frustumCulled = false;
    yawGroup.add(contrail);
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

  _buildMiniCristo() {
    const cristo = new THREE.Group();
    const graniteMat = new THREE.MeshStandardMaterial({ color: 0x5c5852, roughness: 0.78 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.55 });

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.026, 8), graniteMat);
    base.position.y = 0.013;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.014, 0.078, 10), stoneMat);
    torso.scale.set(1, 1, 0.7);
    torso.position.y = 0.065;
    const arms = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.012, 0.009), stoneMat);
    arms.position.set(0, 0.094, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.010, 10, 10), stoneMat);
    head.position.set(0, 0.112, 0.002);

    cristo.add(base, torso, arms, head);
    return cristo;
  }

  _buildMiniHollywood() {
    const g = new THREE.Group();
    const cv = document.createElement("canvas");
    cv.width = 512;
    cv.height = 112;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "rgba(25, 24, 22, 0.88)";
    ctx.fillRect(0, 0, 512, 112);
    ctx.strokeStyle = "#C8A464";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 508, 108);
    ctx.fillStyle = "#FAF8F3";
    ctx.font = "900 62px 'Plus Jakarta Sans', 'Arial Black', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("HOLLYWOOD", 256, 58);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, 0.036),
      new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide })
    );
    sign.position.set(-0.01, 0.078, 0);
    g.add(sign);
    return g;
  }

  async _loadGlobeModels() {
    try {
      const [toucanT, coffeeT, mexicoT, camT, toriiT, shibaT, rioT, planeT] = await Promise.all([
        loadCachedGlbTemplate("./models/bogota_toucan.glb"),
        loadCachedGlbTemplate("./models/bogota_coffee.glb"),
        loadCachedGlbTemplate("./models/mexico.glb"),
        loadCachedGlbTemplate("./models/hollywood_camera.glb"),
        loadCachedGlbTemplate("./models/tokio_torii.glb"),
        loadCachedGlbTemplate("./models/tokio_shiba.glb"),
        loadCachedGlbTemplate("./models/rio.glb"),
        loadCachedGlbTemplate("./models/airplane.glb")
      ]);

      // 1. Bogotá
      const bogMount = this.stopPins.get("bogota")?.modelMount;
      if (bogMount) {
        const mToucan = this._normalizeModel(toucanT.clone(true), 0.17);
        mToucan.position.set(-0.012, 0, 0);
        mToucan.rotation.y = 0.4;
        const mCoffee = this._normalizeModel(coffeeT.clone(true), 0.08);
        mCoffee.position.set(0.036, 0, 0.012);
        bogMount.add(mToucan, mCoffee);
      }

      // 2. México
      const mexMount = this.stopPins.get("mexico")?.modelMount;
      if (mexMount) {
        const mMex = this._normalizeModel(mexicoT.clone(true), 0.19);
        mMex.rotation.y = 0.3;
        mexMount.add(mMex);
      }

      // 3. Los Ángeles (Hollywood)
      const laMount = this.stopPins.get("hollywood")?.modelMount;
      if (laMount) {
        const mCam = this._normalizeModel(camT.clone(true), 0.082);
        mCam.rotation.y = -0.45;
        laMount.add(mCam, this._buildMiniHollywood());
      }

      // 4. Tokio
      const tokMount = this.stopPins.get("tokio")?.modelMount;
      if (tokMount) {
        const mTorii = this._normalizeModel(toriiT.clone(true), 0.21);
        const mShiba = this._normalizeModel(shibaT.clone(true), 0.092);
        mShiba.position.set(0.055, 0, 0.014);
        mShiba.rotation.y = -0.35;
        tokMount.add(mTorii, mShiba);
      }

      // 5. Río de Janeiro + Cristo Redentor
      const rioMount = this.stopPins.get("rio")?.modelMount;
      if (rioMount) {
        const mRio = this._normalizeModel(rioT.clone(true), 0.22);
        mRio.scale.y = 1.45;
        mRio.rotation.y = Math.PI - 0.25;
        const mCristo = this._buildMiniCristo();
        mCristo.position.set(0.042, 0.038, 0);
        rioMount.add(mRio, mCristo);
      }

      // 6. Avión 3D orbitando la ruta real alrededor del mundo
      const mPlane = this._normalizeModel(planeT.clone(true), 0.135);
      mPlane.rotation.y = -Math.PI / 2;
      const planeHolder = new THREE.Group();
      planeHolder.add(mPlane);
      this.yawGroup.add(planeHolder);
      this.airplane = planeHolder;
    } catch (err) {
      console.error("Error cargando monumentos del globo 3D:", err);
    }
  }

  _updatePinHighlights() {
    this.stopPins.forEach((pin, id) => {
      const isSelected = id === this.activeStopId;
      pin.discMat.color.setHex(isSelected ? 0xa84a3a : 0x24221f);
      pin.frame.scale.setScalar(isSelected ? 1.16 : 1.0);
    });
  }

  _tick() {
    if (this.paused || !this.renderer || !this.scene || !this.camera) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const elapsed = this.clock.elapsedTime;

    if (!this.isDragging) {
      this.idleTimer += dt;

      if (this.targetYaw !== null && this.targetPitch !== null) {
        const k = 1 - Math.exp(-5.5 * dt);
        this.yaw += (this.targetYaw - this.yaw) * k;
        this.pitch += (this.targetPitch - this.pitch) * k;
        if (Math.abs(this.targetYaw - this.yaw) < 0.002 && Math.abs(this.targetPitch - this.pitch) < 0.002) {
          this.targetYaw = null;
          this.targetPitch = null;
        }
      } else {
        // Amortiguación de inercia táctil + rotación orbital suave cuando queda en reposo
        const damp = Math.exp(-4.2 * dt);
        this.yawVel *= damp;
        this.pitchVel *= damp;

        if (!this.activeStopId && this.idleTimer > 1.8 && Math.abs(this.yawVel) < 0.04) {
          this.yawVel += (-0.075 - this.yawVel) * Math.min(1, dt * 1.5);
          this.pitch += (0.20 - this.pitch) * Math.min(1, dt * 0.8);
        }

        this.yaw += this.yawVel * dt;
        this.pitch = THREE.MathUtils.clamp(this.pitch + this.pitchVel * dt, -0.78, 0.78);
      }
    }

    this.currentDistBoost += (this.targetDistBoost - this.currentDistBoost) * (1 - Math.exp(-5 * dt));
    this.camera.position.z = this.cameraDist + this.currentDistBoost;

    this.yawGroup.rotation.y = this.yaw;
    this.pitchGroup.rotation.x = this.pitch;

    // Pulso de marcadores sobre cada ciudad
    this.pulseRings.forEach((p) => {
      const t = (elapsed * 0.6 + p.phase) % 1;
      const s = 1 + t * 0.9;
      p.ring.scale.set(s, s, 1);
      p.ringMat.opacity = Math.max(0, 0.75 * (1 - t));
    });

    // Vuelo continuo del avión 3D por las rutas intercontinentales + estela
    if (this.flightCurve && this.airplane) {
      this.flightProgress = (this.flightProgress + dt * 0.036) % 1;
      const u = this.flightProgress;
      const pos = this.flightCurve.getPointAt(u);
      const next = this.flightCurve.getPointAt((u + 0.008) % 1);
      const radialUp = pos.clone().normalize();

      this.airplane.position.copy(pos);
      this._lookMat.lookAt(next, pos, radialUp);
      this.airplane.quaternion.setFromRotationMatrix(this._lookMat);

      if (this.contrailGeo) {
        const arr = this.contrailGeo.attributes.position.array;
        for (let i = 0; i < this.contrailCount; i++) {
          const frac = i / (this.contrailCount - 1);
          const tu = (u - frac * 0.075 + 1) % 1;
          const tp = this.flightCurve.getPointAt(tu);
          arr[i * 3] = tp.x;
          arr[i * 3 + 1] = tp.y;
          arr[i * 3 + 2] = tp.z;
        }
        this.contrailGeo.attributes.position.needsUpdate = true;
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  _handlePointerDown(e) {
    this.isDragging = true;
    this.dragMoved = false;
    this.targetYaw = null;
    this.targetPitch = null;
    this.idleTimer = 0;
    this.lastPointer = { x: e.clientX, y: e.clientY };
  }

  _handlePointerMove(e) {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
    this.lastPointer = { x: e.clientX, y: e.clientY };

    const rotX = dx * 0.0072;
    const rotY = dy * 0.0062;
    this.yaw += rotX;
    this.pitch = THREE.MathUtils.clamp(this.pitch + rotY, -0.78, 0.78);
    this.yawVel = rotX * 26;
    this.pitchVel = rotY * 22;
  }

  _handlePointerUp(event) {
    const moved = this.dragMoved;
    this.isDragging = false;
    if (moved) return;

    if (!this.renderer || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = this.earthMesh ? [this.earthMesh, ...this.clickableMeshes] : this.clickableMeshes;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length > 0 && hits[0].object.userData?.stopId) {
      this.focusStop(hits[0].object.userData.stopId);
    } else if (this.activeStopId) {
      this.focusStop(null);
    }
  }

  _computeCameraDistance(w, h) {
    const aspect = Math.max(0.45, w / Math.max(1, h));
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(18));
    // Asegura que el globo + monumentos sobresalientes entren con aire limpio en cualquier pantalla móvil
    const fitWidth = 1.42 / (tanHalf * Math.min(1, aspect));
    const fitHeight = 1.44 / tanHalf;
    return Math.max(fitWidth, fitHeight);
  }

  _handleResize() {
    if (!this.renderer || !this.camera || !this.container) return;
    const w = this.container.clientWidth || 380;
    const h = this.container.clientHeight || 360;
    if (w <= 0 || h <= 0) return;
    this.cameraDist = this._computeCameraDistance(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
