import * as THREE from '/vendor/three.module.js';
import { getVehicle, VEHICLE_LIST } from './config.js';
import { createCarMesh, disposeCarMesh } from './car.js';

/**
 * VELOCITY RUSH 3.0 Garage 3D preview.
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
    this.lastX = 0;
    this.rotY = 0.55;
    this.rotX = 0.18;
    this._raf = null;
    this._running = false;
    this._onResize = () => this.resize();
    this._init();
  }

  _init() {
    if (!this.canvas) return;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    } catch (e) {
      console.warn('Garage WebGL unavailable', e);
      this.renderer = null;
      return;
    }
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.1, 200);
    this.camera.position.set(0, 2.6, 8.6);
    this.camera.lookAt(0, 0.9, 0);

    this.scene.add(new THREE.HemisphereLight(0x8fe8ff, 0x0a1024, 1.25));
    const key = new THREE.DirectionalLight(0x9fe4ff, 2.2);
    key.position.set(5, 9, 6);
    this.scene.add(key);
    const rimA = new THREE.PointLight(0x00e5ff, 18, 24, 2);
    rimA.position.set(-5, 2.4, -4);
    this.scene.add(rimA);
    const rimB = new THREE.PointLight(0xff2bd6, 14, 24, 2);
    rimB.position.set(5, 1.8, -5);
    this.scene.add(rimB);

    // Neon showroom floor
    const floor = new THREE.Mesh(new THREE.CircleGeometry(7.5, 48), new THREE.MeshStandardMaterial({
      color: 0x0a1226, roughness: 0.35, metalness: 0.7,
    }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    this.scene.add(floor);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(5.2, 0.045, 8, 80), new THREE.MeshBasicMaterial({ color: 0x00e5ff }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    this.scene.add(ring);
    this.ring = ring;

    const grid = new THREE.GridHelper(16, 24, 0x154e78, 0x0b2238);
    grid.position.y = -0.01;
    this.scene.add(grid);

    this._bindDrag();
    this.resize();
  }

  _bindDrag() {
    if (!this.canvas) return;
    const down = (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const move = (e) => {
      if (!this.dragging) return;
      this.rotY += (e.clientX - this.lastX) * 0.012;
      this.lastX = e.clientX;
    };
    const up = () => { this.dragging = false; };
    this.canvas.addEventListener('pointerdown', down);
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('pointerleave', up);
  }

  setVehicle(vehicleId, { color, wheelStyle, spoilerStyle }) {
    const veh = getVehicle(vehicleId);
    if (this.car && this.vehicleId === veh.id && this._color === color
        && this._wheel === wheelStyle && this._spoiler === spoilerStyle) return;
    this.vehicleId = veh.id;
    this._color = color;
    this._wheel = wheelStyle;
    this._spoiler = spoilerStyle;
    if (!this.scene) return;
    if (this.car) {
      disposeCarMesh(this.car);
      this.car = null;
    }
    this.car = createCarMesh(color, 'Preview', {
      vehicleId: veh.id, wheelStyle, spoilerStyle,
    });
    this.scene.add(this.car);
  }

  resize() {
    if (!this.renderer || !this.camera || !this.canvas) return;
    const w = this.canvas.clientWidth || 320;
    const h = this.canvas.clientHeight || 220;
    this.renderer.setSize(w, h, false);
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
      if (!this.dragging) this.rotY += 0.0045;
      if (this.car) {
        this.car.rotation.y = Math.sin(this.rotY) * 0.6 + this.rotY * 0.15;
        this.car.position.y = Math.sin(performance.now() * 0.0014) * 0.02;
      }
      if (this.ring) this.ring.rotation.z += 0.004;
      this.camera.position.x = Math.sin(this.rotY * 0.35) * 1.2;
      this.camera.position.z = 8.6;
      this.camera.lookAt(0, 0.85, 0);
      this.renderer.render(this.scene, this.camera);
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
    if (this.car) disposeCarMesh(this.car);
    this.car = null;
    if (this.renderer) this.renderer.dispose();
  }
}

export function renderVehicleList(container, selectedId, onSelect) {
  if (!container) return;
  container.innerHTML = VEHICLE_LIST.map((v) => `
    <button class="vehicle-btn ${v.id === selectedId ? 'selected' : ''}" data-vehicle="${v.id}">
      <span class="vehicle-dot" style="background:${v.defaultColor}"></span>
      <span class="vehicle-btn-name">${v.name}</span>
    </button>
  `).join('');
  container.querySelectorAll('[data-vehicle]').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.getAttribute('data-vehicle')));
  });
}
