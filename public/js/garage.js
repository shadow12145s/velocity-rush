import * as THREE from '/vendor/three.module.js';
import { getVehicle, VEHICLE_LIST } from './config.js';
import { createCarMesh, disposeCarMesh } from './car.js';
import { buildProceduralHDRI, PlanarReflector, ColorGradingPipeline } from './graphics.js';

/**
 * VELOCITY RUSH 4.0 Garage 3D preview.
 *
 * A small dedicated WebGL renderer shows the selected vehicle with live paint,
 * wheel and spoiler customization. Drag to orbit. Render loop pauses while the
 * garage screen is hidden (start/stop called by main.js), and resources are
 * disposed/rebuilt cleanly whenever the vehicle spec changes shape.
 */
export class GaragePreview {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.car = null;
    this.vehicleId = null;
    this.spin = 0;
    this.dragging = false;
    this._dragPointer = null;
    this.lastX = 0;
    this.rotY = 0.52;
    this.rotX = 0.18;
    this.viewMode = 'hero'; // 'hero' (full-screen home) | 'garage' (customize)
    this._raf = null;
    this._running = false;
    this._onResize = () => this.resize();
    this._init();
  }

  _init() {
    if (!this.canvas) return;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.16;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    } catch (e) {
      console.warn('Garage WebGL unavailable', e);
      this.renderer = null;
      return;
    }
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x04121b);
    this.scene.fog = new THREE.FogExp2(0x04131c, 0.032);
    this.hdri = buildProceduralHDRI(this.renderer, {
      palette: { skyTop: 0x040b18, skyHorizon: 0x0b2236, sun: 0xc2f6ff, neonPrimary: 0x00f0ff, neonSecondary: 0xff2bd6, hemiGround: 0x06101b },
    }, 'showroom');
    if (this.hdri) this.scene.environment = this.hdri.texture;
    this.camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.1, 200);
    this.camera.position.set(1.8, 1.55, 6.4);
    this.camera.lookAt(-0.35, 0.72, 0);

    // Cyberpunk showroom lighting (cyan key + magenta bounce + warm back accent + soft shadow)
    this.scene.add(new THREE.HemisphereLight(0x88f0ff, 0x06101b, 1.25));
    const key = new THREE.DirectionalLight(0xc2f6ff, 2.45);
    key.position.set(4.5, 8.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 24;
    key.shadow.camera.left = -6;
    key.shadow.camera.right = 6;
    key.shadow.camera.top = 6;
    key.shadow.camera.bottom = -6;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.025;
    key.shadow.radius = 3.5;
    this.scene.add(key);
    const rimCyan = new THREE.PointLight(0x00f0ff, 28, 28, 1.8);
    rimCyan.position.set(-5.5, 2.6, 3.2);
    this.scene.add(rimCyan);
    const rimMag = new THREE.PointLight(0xff2bd6, 22, 26, 1.8);
    rimMag.position.set(5.5, 2.0, -4.5);
    this.scene.add(rimMag);
    const warmBack = new THREE.PointLight(0xffa43b, 14, 20, 2);
    warmBack.position.set(-2.5, 2.8, -6.5);
    this.scene.add(warmBack);

    // Reflective showroom floor + cyan/magenta radial light pools + real planar reflection
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(42, 42),
      new THREE.MeshPhysicalMaterial({ color: 0x071822, roughness: 0.18, metalness: 0.84, clearcoat: 0.9, clearcoatRoughness: 0.1, envMapIntensity: 1.5 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.14;
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.planarReflector = new PlanarReflector({
      quality: 'medium',
      planeY: -0.128,
      wetness: 0.75,
      width: 28,
      depth: 28,
    });
    if (this.planarReflector.mesh) this.scene.add(this.planarReflector.mesh);
    this.colorGrading = new ColorGradingPipeline(this.renderer, 'medium', 'neon_city');

    const poolMatCyan = new THREE.MeshBasicMaterial({
      color: 0x00e5ff, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const poolCyan = new THREE.Mesh(new THREE.CircleGeometry(6.2, 40), poolMatCyan);
    poolCyan.rotation.x = -Math.PI / 2;
    poolCyan.position.set(-3.4, -0.125, 1.5);
    this.scene.add(poolCyan);

    const poolMatMag = new THREE.MeshBasicMaterial({
      color: 0xff2bd6, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const poolMag = new THREE.Mesh(new THREE.CircleGeometry(5.5, 40), poolMatMag);
    poolMag.rotation.x = -Math.PI / 2;
    poolMag.position.set(3.2, -0.124, -1.6);
    this.scene.add(poolMag);

    // Angled display deck under the car (inspired by Night City garage platform)
    const deckGroup = new THREE.Group();
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x0a212c, roughness: 0.38, metalness: 0.65 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.14, 7.6), deckMat);
    deck.position.y = -0.07;
    deck.receiveShadow = true;
    deckGroup.add(deck);
    const edgeCyan = new THREE.MeshBasicMaterial({ color: 0x00f0ff });
    const edgeMag = new THREE.MeshBasicMaterial({ color: 0xff2bd6 });
    const trimF = new THREE.Mesh(new THREE.BoxGeometry(4.84, 0.04, 0.05), edgeCyan);
    trimF.position.set(0, -0.01, 3.8);
    const trimL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 7.64), edgeCyan);
    trimL.position.set(-2.4, -0.01, 0);
    const trimR = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 7.64), edgeMag);
    trimR.position.set(2.4, -0.01, 0);
    deckGroup.add(trimF, trimL, trimR);
    this.scene.add(deckGroup);
    this.deckGroup = deckGroup;

    // Subtle spinning neon ring under the deck
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.9, 0.045, 8, 80),
      new THREE.MeshBasicMaterial({ color: 0xff2bd6, transparent: true, opacity: 0.72 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.11;
    this.scene.add(ring);
    this.ring = ring;

    // Architectural back wall + geometric neon triangle lattice
    const backWall = new THREE.Mesh(
      new THREE.PlaneGeometry(34, 14),
      new THREE.MeshStandardMaterial({ color: 0x061620, roughness: 0.65, metalness: 0.35 })
    );
    backWall.position.set(0, 6.2, -9.5);
    this.scene.add(backWall);

    const trussMat = new THREE.MeshBasicMaterial({ color: 0x3bf0ff });
    const panelBack = new THREE.Mesh(
      new THREE.PlaneGeometry(7.2, 3.6),
      new THREE.MeshBasicMaterial({ color: 0xffb84d, transparent: true, opacity: 0.18 })
    );
    panelBack.position.set(-2.8, 2.2, -9.2);
    this.scene.add(panelBack);

    // Geometric wireframe triangles on back wall & ceiling
    const triGeo = new THREE.RingGeometry(1.15, 1.24, 3);
    for (let i = 0; i < 6; i++) {
      const tri = new THREE.Mesh(triGeo, trussMat);
      tri.position.set(-5.2 + i * 1.15, 2.2 + (i % 2 === 0 ? 0.35 : -0.35), -9.05);
      tri.rotation.z = i % 2 === 0 ? 0 : Math.PI;
      this.scene.add(tri);
    }
    // Neon ceiling beams
    for (let i = 0; i < 4; i++) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 9.5), trussMat);
      beam.position.set(-4.2 + i * 2.8, 6.2, -3.5);
      beam.rotation.y = (i % 2 === 0 ? 0.38 : -0.38);
      this.scene.add(beam);
    }
    // Side showroom pillars
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x091d28, roughness: 0.35, metalness: 0.7 });
    for (const px of [-6.8, 6.8]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 10, 0.9), pillarMat);
      pillar.position.set(px, 4.8, -4.5);
      this.scene.add(pillar);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 9.6, 0.08), edgeCyan);
      strip.position.set(px + (px < 0 ? 0.46 : -0.46), 4.8, -4.04);
      this.scene.add(strip);
    }

    this._bindDrag();
    this.resize();
  }

  setViewMode(mode) {
    this.viewMode = mode === 'garage' ? 'garage' : 'hero';
    if (this.viewMode === 'hero' && !this.dragging) {
      this.rotY = 0.52;
    }
    this.resize();
  }

  _bindDrag() {
    if (!this.canvas || typeof this.canvas.addEventListener !== 'function') return;
    const down = (e) => {
      if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
      this.dragging = true;
      this._dragPointer = e.pointerId;
      this.lastX = e.clientX;
      if (e.preventDefault) e.preventDefault();
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const move = (e) => {
      if (!this.dragging) return;
      if (this._dragPointer != null && e.pointerId !== this._dragPointer) return;
      this.rotY += (e.clientX - this.lastX) * 0.012;
      this.lastX = e.clientX;
    };
    const up = (e) => {
      if (this._dragPointer != null && e && e.pointerId !== this._dragPointer) return;
      this.dragging = false;
      this._dragPointer = null;
      try { if (e && this.canvas.releasePointerCapture) this.canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    this._dragHandlers = { down, move, up };
    this.canvas.addEventListener('pointerdown', down);
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('pointerleave', up);
    this.canvas.addEventListener('lostpointercapture', up);
  }

  setVehicle(vehicleId, options = {}) {
    const veh = getVehicle(vehicleId);
    const opts = options || {};
    const appearance = {
      color: opts.color || '#00e5ff',
      finish: opts.finish || 'gloss',
      stripeStyle: opts.stripeStyle || 'none',
      underglowColor: opts.underglowColor || '#00e5ff',
      wheelStyle: opts.wheelStyle || 'spoke',
      spoilerStyle: opts.spoilerStyle || 'wing',
      decal: opts.decal || 'none',
      rimColor: opts.rimColor || '#c8d8e8',
      windowTint: opts.windowTint || 'medium',
      headlightColor: opts.headlightColor || '#dafaff',
      taillightColor: opts.taillightColor || '#ff2a5c',
      upgradeLevels: opts.upgradeLevels || {},
    };
    const key = veh.id + '|' + JSON.stringify(appearance);
    if (this.car && this._key === key) return;
    this.vehicleId = veh.id;
    this._color = appearance.color;
    this._wheel = appearance.wheelStyle;
    this._spoiler = appearance.spoilerStyle;
    this._key = key;
    if (!this.scene) return;
    if (this.car) {
      disposeCarMesh(this.car);
      this.car = null;
    }
    this.car = createCarMesh(appearance.color, 'Preview', {
      vehicleId: veh.id,
      ...appearance,
    });
    this.scene.add(this.car);
  }

  resize() {
    if (!this.renderer || !this.camera || !this.canvas) return;
    const gl = this.renderer.getContext && this.renderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) return;
    const w = this.canvas.clientWidth || 320;
    const h = this.canvas.clientHeight || 220;
    this.renderer.setSize(w, h, false);
    if (this.colorGrading) this.colorGrading.resize(w, h, this.renderer.getPixelRatio ? this.renderer.getPixelRatio() : 1);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  start() {
    if (this._running || !this.renderer) return;
    this._running = true;
    window.addEventListener('resize', this._onResize);
    this.resize();
    const loop = () => {
      if (!this._running) return;
      const isHero = this.viewMode === 'hero';
      if (!this.dragging) this.rotY += isHero ? 0.0022 : 0.0045;
      if (this.car) {
        if (isHero) {
          this.car.rotation.y = 0.56 + Math.sin(this.rotY * 0.65) * 0.32 + (this.dragging ? (this.rotY - 0.52) : 0);
        } else {
          this.car.rotation.y = Math.sin(this.rotY) * 0.6 + this.rotY * 0.15;
        }
        this.car.position.y = Math.sin(performance.now() * 0.0014) * 0.015;
      }
      if (this.ring) this.ring.rotation.z += 0.004;
      if (isHero) {
        this.camera.position.x = 1.6 + Math.sin(this.rotY * 0.3) * 0.65;
        this.camera.position.y = 1.52;
        this.camera.position.z = 6.35;
        this.camera.lookAt(-0.35, 0.72, 0);
      } else {
        this.camera.position.x = Math.sin(this.rotY * 0.35) * 1.2;
        this.camera.position.y = 2.6;
        this.camera.position.z = 8.6;
        this.camera.lookAt(0, 0.85, 0);
      }
      if (this.planarReflector && this.planarReflector.isActive()) {
        this.planarReflector.update(this.renderer, this.scene, this.camera, 0.016, null);
      }
      if (this.colorGrading) this.colorGrading.render(this.scene, this.camera, false);
      else this.renderer.render(this.scene, this.camera);
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    this._running = false;
    if (typeof window !== 'undefined') window.removeEventListener('resize', this._onResize);
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  dispose() {
    this.stop();
    if (this._dragHandlers && this.canvas && typeof this.canvas.removeEventListener === 'function') {
      const { down, move, up } = this._dragHandlers;
      this.canvas.removeEventListener('pointerdown', down);
      this.canvas.removeEventListener('pointermove', move);
      this.canvas.removeEventListener('pointerup', up);
      this.canvas.removeEventListener('pointercancel', up);
      this.canvas.removeEventListener('pointerleave', up);
      this.canvas.removeEventListener('lostpointercapture', up);
      this._dragHandlers = null;
    }
    if (this.planarReflector) { this.planarReflector.dispose(); this.planarReflector = null; }
    if (this.colorGrading) { this.colorGrading.dispose(); this.colorGrading = null; }
    if (this.hdri) { this.hdri.dispose(); this.hdri = null; }
    if (this.car) disposeCarMesh(this.car);
    this.car = null;
    if (this.renderer) this.renderer.dispose();
  }
}

export function renderCategoryTabs(container, categories, active, onSelect) {
  if (!container) return;
  container.innerHTML = categories.map((c) => `
    <button class="category-tab ${c === active ? 'active' : ''}" data-category="${c}">${String(c).toUpperCase()}</button>
  `).join('');
  container.querySelectorAll('[data-category]').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.getAttribute('data-category')));
  });
}

export function renderVehicleList(container, selectedId, onSelect, category = 'All') {
  if (!container) return;
  const list = (!category || category === 'All')
    ? VEHICLE_LIST
    : VEHICLE_LIST.filter((v) => v.category === category);
  container.innerHTML = list.map((v) => {
    const [code, ...rest] = v.name.split(' ');
    return `
    <button class="vehicle-btn ${v.id === selectedId ? 'selected' : ''}" data-vehicle="${v.id}" title="${v.name} — ${v.subtitle}">
      <span class="vehicle-dot" style="background:${v.defaultColor};color:${v.defaultColor}"></span>
      <span class="vehicle-btn-name">${rest.join(' ')}</span>
      <span class="vehicle-class">${code} · ${v.category || ''}</span>
    </button>`;
  }).join('');
  container.querySelectorAll('[data-vehicle]').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.getAttribute('data-vehicle')));
  });
}
