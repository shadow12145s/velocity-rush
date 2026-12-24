import * as THREE from '/vendor/three.module.js';
import { GRAPHICS_PRESETS } from './config.js';

/**
 * Particle and atmospheric effects: rain, wet spray, speed streaks, nitro
 * flames, drift sparks and ambient neon motes. All densities scale with the
 * active graphics preset, and every GPU resource is tracked for disposal.
 */
export class EffectsManager {
  constructor(scene, quality = 'high') {
    this.scene = scene;
    this.quality = quality;
    this.resources = [];
    this.weather = 'clear';
    this.wetness = 0;
    this.rainDrops = 0;
    this.rainLines = null;
    this.rainPositions = null;
    this.speedLines = null;
    this.speedPositions = null;
    this.speedCount = 0;
    this.nitroGroup = null;
    this.sparks = null;
    this.sparkPositions = null;
    this.sparkVelocities = [];
    this.sparkLife = [];
    this.sparkCount = 0;
    this.motes = null;
    this.motePositions = null;
    this.moteCount = 0;
    this._t = 0;
    this._init();
  }

  _track(obj) {
    this.resources.push(obj);
    return obj;
  }

  _init() {
    const scale = (GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high).particleScale;

    // --- Rain (world-space line segments that follow the player) ---
    this.rainDrops = Math.max(0, Math.round(260 * scale));
    const rainGeo = this._track(new THREE.BufferGeometry());
    this.rainPositions = new Float32Array(this.rainDrops * 6);
    // Seed randomly around origin; update() re-centres on the player.
    for (let i = 0; i < this.rainDrops; i++) {
      const x = (Math.random() - 0.5) * 90;
      const y = Math.random() * 45;
      const z = (Math.random() - 0.5) * 90;
      const o = i * 6;
      this.rainPositions[o] = x; this.rainPositions[o + 1] = y; this.rainPositions[o + 2] = z;
      this.rainPositions[o + 3] = x - 0.35; this.rainPositions[o + 4] = y - 2.2; this.rainPositions[o + 5] = z;
    }
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const rainMat = this._track(new THREE.LineBasicMaterial({
      color: 0x7fe6ff, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.scene.add(this.rainLines);

    // --- High-speed streaks ---
    this.speedCount = Math.max(0, Math.round(48 * scale));
    const speedGeo = this._track(new THREE.BufferGeometry());
    this.speedPositions = new Float32Array(this.speedCount * 6);
    for (let i = 0; i < this.speedCount; i++) {
      const o = i * 6;
      const angle = (i / this.speedCount) * Math.PI * 2 + Math.random() * 0.2;
      const radius = 6 + Math.random() * 12;
      const x = Math.cos(angle) * radius;
      const y = 1 + Math.random() * 6;
      const z = Math.sin(angle) * radius;
      this.speedPositions[o] = x; this.speedPositions[o + 1] = y; this.speedPositions[o + 2] = z;
      this.speedPositions[o + 3] = x; this.speedPositions[o + 4] = y; this.speedPositions[o + 5] = z - 3;
    }
    speedGeo.setAttribute('position', new THREE.BufferAttribute(this.speedPositions, 3));
    const speedMat = this._track(new THREE.LineBasicMaterial({
      color: 0x00e5ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.speedLines = new THREE.LineSegments(speedGeo, speedMat);
    this.speedLines.frustumCulled = false;
    this.speedLines.visible = false;
    this.scene.add(this.speedLines);

    // --- Drift sparks pool ---
    this.sparkCount = Math.max(0, Math.round(120 * scale));
    const sparkGeo = this._track(new THREE.BufferGeometry());
    this.sparkPositions = new Float32Array(this.sparkCount * 3);
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparkPositions[i * 3 + 1] = -999;
      this.sparkVelocities.push({ x: 0, y: 0, z: 0 });
      this.sparkLife.push(0);
    }
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    const sparkMat = this._track(new THREE.PointsMaterial({
      color: 0x7df9ff, size: 0.34, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.sparks = new THREE.Points(sparkGeo, sparkMat);
    this.sparks.frustumCulled = false;
    this.scene.add(this.sparks);
    this._sparkCursor = 0;

    // --- Ambient neon motes ---
    this.moteCount = Math.max(0, Math.round(90 * scale));
    const moteGeo = this._track(new THREE.BufferGeometry());
    this.motePositions = new Float32Array(this.moteCount * 3);
    for (let i = 0; i < this.moteCount; i++) {
      this.motePositions[i * 3] = (Math.random() - 0.5) * 140;
      this.motePositions[i * 3 + 1] = 2 + Math.random() * 26;
      this.motePositions[i * 3 + 2] = (Math.random() - 0.5) * 140;
    }
    moteGeo.setAttribute('position', new THREE.BufferAttribute(this.motePositions, 3));
    const moteMat = this._track(new THREE.PointsMaterial({
      color: 0x4fd8ff, size: 0.22, transparent: true, opacity: 0.45,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.motes = new THREE.Points(moteGeo, moteMat);
    this.motes.frustumCulled = false;
    this.scene.add(this.motes);

    // --- Nitro exhaust flames (attached to player car mesh) ---
    const flameGroup = new THREE.Group();
    const flameGeo = this._track(new THREE.ConeGeometry(0.22, 1.3, 8));
    const flameMat = this._track(new THREE.MeshBasicMaterial({
      color: 0x00e5ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    for (const sx of [-0.55, 0.55]) {
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.rotation.x = Math.PI / 2; // point backwards (-Z)
      flame.position.set(sx, 0.5, -2.45);
      flameGroup.add(flame);
    }
    flameGroup.visible = false;
    this.nitroGroup = flameGroup;
  }

  setQuality(quality) {
    if (quality === this.quality) return;
    this.quality = quality;
    this.dispose();
    this._init();
  }

  setWeather(weather, wetness = 0) {
    this.weather = weather || 'clear';
    this.wetness = wetness || 0;
    if (this.rainLines) {
      this.rainLines.visible = this.weather === 'rain' || this.weather === 'storm';
      if (this.rainLines.material) {
        this.rainLines.material.opacity = this.weather === 'storm' ? 0.62 : 0.38;
      }
    }
    if (this.motes) this.motes.visible = this.weather !== 'storm';
  }

  attachNitro(carMesh) {
    if (!carMesh) return;
    if (this.nitroGroup.parent === carMesh) return;
    carMesh.add(this.nitroGroup);
  }

  _emitSpark(x, y, z, vx, vy, vz) {
    if (this.sparkCount <= 0) return;
    const i = this._sparkCursor;
    this._sparkCursor = (this._sparkCursor + 1) % this.sparkCount;
    this.sparkPositions[i * 3] = x;
    this.sparkPositions[i * 3 + 1] = y;
    this.sparkPositions[i * 3 + 2] = z;
    this.sparkVelocities[i] = { x: vx, y: vy, z: vz };
    this.sparkLife[i] = 0.35 + Math.random() * 0.3;
  }

  update(dt, state = {}) {
    this._t += dt;
    const { x = 0, z = 0, heading = 0, speed = 0, nitroActive = false, drifting = false, speedRatio = 0 } = state;
    const hx = Math.sin(heading);
    const hz = Math.cos(heading);

    // Rain follows the player horizontally and wraps inside a local box.
    if (this.rainLines && this.rainLines.visible) {
      const arr = this.rainPositions;
      const fall = (this.weather === 'storm' ? 58 : 40) * dt;
      const windX = this.weather === 'storm' ? -6 * dt : -2 * dt;
      for (let i = 0; i < this.rainDrops; i++) {
        const o = i * 6;
        let rx = arr[o] + windX;
        let ry = arr[o + 1] - fall;
        let rz = arr[o + 2];
        if (ry < 0) { ry = 38 + Math.random() * 8; rx = (Math.random() - 0.5) * 90; rz = (Math.random() - 0.5) * 90; }
        // wrap into [-45, 45] relative to player
        let dx = rx - x; if (dx > 45) rx -= 90; else if (dx < -45) rx += 90;
        let dz = rz - z; if (dz > 45) rz -= 90; else if (dz < -45) rz += 90;
        arr[o] = rx; arr[o + 1] = ry; arr[o + 2] = rz;
        arr[o + 3] = rx - 0.35; arr[o + 4] = ry - 2.2; arr[o + 5] = rz;
      }
      this.rainLines.geometry.attributes.position.needsUpdate = true;
    }

    // Speed streaks: visible at high speed or during nitro, oriented along heading.
    if (this.speedLines) {
      const on = (speedRatio > 0.62 || nitroActive) && speed > 12;
      this.speedLines.visible = on;
      if (on) {
        const arr = this.speedPositions;
        const len = 2.5 + speedRatio * 7 + (nitroActive ? 3 : 0);
        for (let i = 0; i < this.speedCount; i++) {
          const o = i * 6;
          const rx = arr[o], ry = arr[o + 1], rz = arr[o + 2];
          arr[o] = x + rx; arr[o + 1] = yLocal(ry); arr[o + 2] = z + rz;
          arr[o + 3] = x + rx - hx * len; arr[o + 4] = yLocal(ry); arr[o + 5] = z + rz - hz * len;
        }
        this.speedLines.geometry.attributes.position.needsUpdate = true;
        this.speedLines.material.opacity = Math.min(0.55, 0.12 + speedRatio * 0.35 + (nitroActive ? 0.15 : 0));
      }
    }

    // Nitro flames
    if (this.nitroGroup) {
      this.nitroGroup.visible = !!nitroActive;
      if (nitroActive) {
        const flicker = 0.85 + Math.random() * 0.45;
        this.nitroGroup.scale.set(1, flicker, 1);
      }
    }

    // Drift sparks
    if (this.sparks) {
      if (drifting && speed > 12 && this.sparkCount > 0) {
        const count = this.quality === 'low' ? 1 : (this.quality === 'medium' ? 2 : 4);
        for (let k = 0; k < count; k++) {
          const side = Math.random() < 0.5 ? -1 : 1;
          const px = x - hx * 1.5 + (-hz) * side * 1.0;
          const pz = z - hz * 1.5 + hx * side * 1.0;
          this._emitSpark(px, 0.22, pz,
            -hx * (3 + Math.random() * 6) + (Math.random() - 0.5) * 4,
            1 + Math.random() * 3,
            -hz * (3 + Math.random() * 6) + (Math.random() - 0.5) * 4);
        }
      }
      let dirty = false;
      for (let i = 0; i < this.sparkCount; i++) {
        if (this.sparkLife[i] <= 0) continue;
        this.sparkLife[i] -= dt;
        const v = this.sparkVelocities[i];
        const o = i * 3;
        this.sparkPositions[o] += v.x * dt;
        this.sparkPositions[o + 1] += v.y * dt;
        this.sparkPositions[o + 2] += v.z * dt;
        v.y -= 12 * dt;
        if (this.sparkLife[i] <= 0) this.sparkPositions[o + 1] = -999;
        dirty = true;
      }
      if (dirty) this.sparks.geometry.attributes.position.needsUpdate = true;
    }

    // Ambient motes slowly drift around the car.
    if (this.motes && this.motes.visible) {
      const arr = this.motePositions;
      for (let i = 0; i < this.moteCount; i++) {
        const o = i * 3;
        arr[o + 1] += Math.sin(this._t * 0.7 + i) * 0.015;
        let dx = arr[o] - x; if (dx > 70) arr[o] -= 140; else if (dx < -70) arr[o] += 140;
        let dz = arr[o + 2] - z; if (dz > 70) arr[o + 2] -= 140; else if (dz < -70) arr[o + 2] += 140;
      }
      this.motes.geometry.attributes.position.needsUpdate = true;
    }
  }

  dispose() {
    if (this.nitroGroup && this.nitroGroup.parent) this.nitroGroup.parent.remove(this.nitroGroup);
    for (const obj of [this.rainLines, this.speedLines, this.sparks, this.motes]) {
      if (obj && obj.parent) obj.parent.remove(obj);
    }
    for (const res of this.resources) {
      if (res && typeof res.dispose === 'function') res.dispose();
    }
    this.resources = [];
    this.rainLines = this.speedLines = this.sparks = this.motes = this.nitroGroup = null;
  }
}

function yLocal(y) { return y; }
