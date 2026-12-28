import * as THREE from '/vendor/three.module.js';
import { GRAPHICS_PRESETS } from './config.js';

/**
 * Particle and atmospheric effects: rain, wet spray, speed streaks, nitro
 * flames + trails, drift sparks, tire smoke, shoulder dust, collision bursts
 * and pickup sparkles. All densities scale with the active graphics preset,
 * every pool uses a single BufferGeometry/Points draw call and every GPU
 * resource is tracked for disposal.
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
    this.speedOffsets = null;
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
    this.pools = {};
    this._smokeAcc = 0;
    this._dustAcc = 0;
    this._sprayAcc = 0;
    this._trailAcc = 0;
    this._t = 0;
    this._init();
  }

  _makeSoftSprite(innerAlpha = 1, power = 2.0) {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
    g.addColorStop(0, `rgba(255,255,255,${innerAlpha})`);
    g.addColorStop(0.35, `rgba(255,255,255,${Math.pow(0.65, power) * innerAlpha})`);
    g.addColorStop(0.7, `rgba(255,255,255,${Math.pow(0.28, power) * innerAlpha})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = this._track(new THREE.CanvasTexture(c));
    return tex;
  }

  _track(obj) {
    this.resources.push(obj);
    return obj;
  }

  _init() {
    const preset = GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high;
    const scale = preset.particleScale;

    // --- Rain (world-space line segments that follow the player) ---
    this.rainDrops = Math.max(0, Math.round(260 * scale));
    const rainGeo = this._track(new THREE.BufferGeometry());
    this.rainPositions = new Float32Array(this.rainDrops * 6);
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
    this.speedOffsets = new Float32Array(this.speedCount * 3);
    for (let i = 0; i < this.speedCount; i++) {
      const o = i * 6;
      const off = i * 3;
      const angle = (i / Math.max(1, this.speedCount)) * Math.PI * 2 + Math.random() * 0.2;
      const radius = 6 + Math.random() * 12;
      const x = Math.cos(angle) * radius;
      const y = 1 + Math.random() * 6;
      const z = Math.sin(angle) * radius;
      this.speedOffsets[off] = x; this.speedOffsets[off + 1] = y; this.speedOffsets[off + 2] = z;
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
    this.sparkVelocities = [];
    this.sparkLife = [];
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparkPositions[i * 3 + 1] = -999;
      this.sparkVelocities.push({ x: 0, y: 0, z: 0 });
      this.sparkLife.push(0);
    }
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    const sparkTex = this._makeSoftSprite(1.0, 2.2);
    const smokeTex = this._makeSoftSprite(0.78, 1.35);
    const sparkMat = this._track(new THREE.PointsMaterial({
      color: 0x7df9ff, size: 0.62, map: sparkTex || null, transparent: true, opacity: 0.92,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.sparks = new THREE.Points(sparkGeo, sparkMat);
    this.sparks.frustumCulled = false;
    this.scene.add(this.sparks);
    this._sparkCursor = 0;

    // --- Pooled soft-sprite particle systems (one draw call each) ---
    const mk = (count, size, color, opacity, additive, gravity, drag, map) => this._createPool(
      Math.max(8, Math.round(count * Math.max(0.35, scale))),
      { size, color, opacity, additive, gravity, drag, map }
    );
    this.pools.smoke = mk(110, 3.2, 0xb6c4d8, 0.34, false, -0.9, 0.985, smokeTex);
    this.pools.dust = mk(90, 2.6, 0xb79a70, 0.36, false, 1.5, 0.975, smokeTex);
    this.pools.spray = mk(100, 2.2, 0xbceeff, 0.34, true, 1.1, 0.965, smokeTex);
    this.pools.trail = mk(96, 1.35, 0x32dcff, 0.85, true, -0.3, 0.965, sparkTex);
    this.pools.impact = mk(84, 1.05, 0xffb347, 0.98, true, 9.5, 0.975, sparkTex);
    this.pools.pickup = mk(40, 1.25, 0x3dffc8, 0.98, true, -0.6, 0.955, sparkTex);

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
      color: 0x4fd8ff, size: 0.42, map: sparkTex || null, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.motes = new THREE.Points(moteGeo, moteMat);
    this.motes.frustumCulled = false;
    this.scene.add(this.motes);

    // --- Nitro exhaust flames (attached to player car mesh) ---
    const flameGroup = new THREE.Group();
    const flameGeo = this._track(new THREE.ConeGeometry(0.24, 1.5, 8));
    const flameMat = this._track(new THREE.MeshBasicMaterial({
      color: 0x00e5ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    const innerMat = this._track(new THREE.MeshBasicMaterial({
      color: 0xd6fbff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    for (const sx of [-0.55, 0.55]) {
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.rotation.x = Math.PI / 2; // point backwards (-Z)
      flame.position.set(sx, 0.5, -2.55);
      flameGroup.add(flame);
      const core = new THREE.Mesh(flameGeo, innerMat);
      core.rotation.x = Math.PI / 2;
      core.scale.set(0.45, 0.62, 0.45);
      core.position.set(sx, 0.5, -2.42);
      flameGroup.add(core);
    }
    flameGroup.visible = false;
    this.nitroGroup = flameGroup;
  }

  _createPool(count, { size, color, opacity, additive, gravity, drag, map }) {
    const geo = this._track(new THREE.BufferGeometry());
    const positions = new Float32Array(count * 3);
    const velocities = [];
    const life = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3 + 1] = -999;
      velocities.push({ x: 0, y: 0, z: 0 });
    }
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = this._track(new THREE.PointsMaterial({
      color, size, map: map || null, transparent: true, opacity,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: false, sizeAttenuation: true,
    }));
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    this.scene.add(points);
    return { points, positions, velocities, life, count, cursor: 0, gravity, drag, dirty: false };
  }

  _emit(pool, x, y, z, vx, vy, vz, life) {
    if (!pool || pool.count <= 0) return;
    const i = pool.cursor;
    pool.cursor = (pool.cursor + 1) % pool.count;
    const o = i * 3;
    pool.positions[o] = x; pool.positions[o + 1] = y; pool.positions[o + 2] = z;
    const v = pool.velocities[i];
    v.x = vx; v.y = vy; v.z = vz;
    pool.life[i] = life;
    pool.dirty = true;
  }

  _updatePool(pool, dt) {
    if (!pool) return;
    let active = false;
    for (let i = 0; i < pool.count; i++) {
      if (pool.life[i] <= 0) continue;
      active = true;
      pool.life[i] -= dt;
      const o = i * 3;
      if (pool.life[i] <= 0) {
        pool.positions[o + 1] = -999;
        continue;
      }
      const v = pool.velocities[i];
      pool.positions[o] += v.x * dt;
      pool.positions[o + 1] += v.y * dt;
      pool.positions[o + 2] += v.z * dt;
      v.y -= pool.gravity * dt;
      const drag = Math.pow(pool.drag, dt * 60);
      v.x *= drag; v.z *= drag;
    }
    if (active || pool.dirty) {
      pool.points.geometry.attributes.position.needsUpdate = true;
      pool.dirty = active;
    }
  }

  setQuality(quality) {
    if (quality === this.quality) return;
    this.quality = quality;
    this.dispose();
    this.resources = [];
    this.pools = {};
    this.sparkVelocities = [];
    this.sparkLife = [];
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
    if (!carMesh || !this.nitroGroup) return;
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

  /** Burst of sparks/smoke at a barrier or car impact point. */
  emitCollision(x, z, strength = 1, normal = null) {
    const s = Math.max(0.25, Math.min(1.6, Number(strength) || 1));
    const impact = this.pools.impact;
    const smoke = this.pools.smoke;
    const n = Math.round(10 + 18 * s);
    const nx = normal && Number.isFinite(normal.x) ? normal.x : 0;
    const nz = normal && Number.isFinite(normal.z) ? normal.z : 0;
    for (let i = 0; i < n; i++) {
      if (impact) {
        const ang = Math.random() * Math.PI * 2;
        const speed = (3 + Math.random() * 8) * (0.6 + s);
        this._emit(
          impact, x, 0.55 + Math.random() * 0.5, z,
          Math.cos(ang) * speed + nx * speed * 0.8,
          1.5 + Math.random() * 5 * s,
          Math.sin(ang) * speed + nz * speed * 0.8,
          0.28 + Math.random() * 0.45
        );
      }
      if (smoke) {
        this._emit(
          smoke, x + (Math.random() - 0.5) * 1.2, 0.4 + Math.random() * 0.6, z + (Math.random() - 0.5) * 1.2,
          (Math.random() - 0.5) * 2.4 + nx * 2, 0.4 + Math.random() * 1.4, (Math.random() - 0.5) * 2.4 + nz * 2,
          0.5 + Math.random() * 0.6
        );
      }
    }
  }

  /** Sparkle burst when a nitro pickup is collected. */
  emitPickup(x, y, z, color = 0x00e5ff) {
    const pool = this.pools.pickup;
    if (!pool) return;
    try { pool.points.material.color.setHex(color); } catch { /* ignore */ }
    for (let i = 0; i < 22; i++) {
      const ang = (i / 22) * Math.PI * 2;
      const speed = 2.5 + Math.random() * 5.5;
      this._emit(
        pool, x, y + 0.8, z,
        Math.cos(ang) * speed, 1.2 + Math.random() * 3.8, Math.sin(ang) * speed,
        0.4 + Math.random() * 0.45
      );
    }
  }

  update(dt, state = {}) {
    this._t += dt;
    const {
      x = 0, z = 0, heading = 0, speed = 0, nitroActive = false, drifting = false,
      speedRatio = 0, surface = 'road', braking = false, topSpeed = 62, nitroColor = 0x00e5ff,
    } = state;
    const hx = Math.sin(heading);
    const hz = Math.cos(heading);
    const px = -hz;
    const pz = hx;
    const scale = (GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high).particleScale;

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
      if (on && this.speedOffsets) {
        const arr = this.speedPositions;
        const offs = this.speedOffsets;
        const len = 2.5 + speedRatio * 7 + (nitroActive ? 3 : 0);
        for (let i = 0; i < this.speedCount; i++) {
          const o = i * 6;
          const off = i * 3;
          const rx = offs[off], ry = offs[off + 1], rz = offs[off + 2];
          arr[o] = x + rx; arr[o + 1] = ry; arr[o + 2] = z + rz;
          arr[o + 3] = x + rx - hx * len; arr[o + 4] = ry; arr[o + 5] = z + rz - hz * len;
        }
        this.speedLines.geometry.attributes.position.needsUpdate = true;
        this.speedLines.material.opacity = Math.min(0.55, 0.12 + speedRatio * 0.35 + (nitroActive ? 0.15 : 0));
      }
    }

    // Nitro flames
    if (this.nitroGroup) {
      this.nitroGroup.visible = !!nitroActive;
      if (nitroActive) {
        const flicker = 0.85 + Math.random() * 0.5;
        this.nitroGroup.scale.set(1 + Math.random() * 0.08, flicker * 1.15, 1);
        if (this.nitroGroup.children[0]?.material) this.nitroGroup.children[0].material.color.setHex(nitroColor);
      }
    }

    // Drift sparks
    if (this.sparks) {
      if (drifting && speed > 12 && this.sparkCount > 0) {
        const count = this.quality === 'low' ? 1 : (this.quality === 'medium' ? 2 : 4);
        for (let k = 0; k < count; k++) {
          const side = Math.random() < 0.5 ? -1 : 1;
          const sx = x - hx * 1.5 + px * side * 1.0;
          const sz = z - hz * 1.5 + pz * side * 1.0;
          this._emitSpark(sx, 0.22, sz,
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

    const absSpeed = Math.abs(speed);

    // Tire smoke: drift + heavy braking at the rear wheels.
    const smoke = this.pools.smoke;
    if (smoke) {
      const driftingRate = drifting && speed > 12 ? 26 + speedRatio * 18 : 0;
      const brakingRate = braking && speed > 20 ? 10 : 0;
      const rate = (driftingRate + brakingRate) * scale;
      if (rate > 0) {
        this._smokeAcc += dt * rate;
        while (this._smokeAcc >= 1) {
          this._smokeAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          const ex = x - hx * 1.5 + px * side * 0.82;
          const ez = z - hz * 1.5 + pz * side * 0.82;
          this._emit(smoke, ex, 0.28, ez,
            -hx * (1.5 + Math.random() * 2.5) + px * side * (0.8 + Math.random() * 1.8) + (Math.random() - 0.5),
            0.55 + Math.random() * 1.1,
            -hz * (1.5 + Math.random() * 2.5) + pz * side * (0.8 + Math.random() * 1.8) + (Math.random() - 0.5),
            0.6 + Math.random() * 0.6);
        }
      } else {
        this._smokeAcc = 0;
      }
    }

    // Shoulder dust: kicked up when driving on the dirt shoulder.
    const dust = this.pools.dust;
    if (dust) {
      const rate = surface === 'shoulder' && absSpeed > 6 ? (12 + speedRatio * 26) * scale : 0;
      if (rate > 0) {
        this._dustAcc += dt * rate;
        while (this._dustAcc >= 1) {
          this._dustAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          const ex = x - hx * 1.7 + px * side * 0.9;
          const ez = z - hz * 1.7 + pz * side * 0.9;
          this._emit(dust, ex, 0.2, ez,
            -hx * (1.2 + Math.random() * 2) + (Math.random() - 0.5) * 1.6 + px * side * 0.7,
            0.6 + Math.random() * 1.4,
            -hz * (1.2 + Math.random() * 2) + (Math.random() - 0.5) * 1.6 + pz * side * 0.7,
            0.55 + Math.random() * 0.7);
        }
      } else {
        this._dustAcc = 0;
      }
    }

    // Nitro exhaust trail particles.
    const trail = this.pools.trail;
    if (trail) {
      const rate = nitroActive && speed > 4 ? (60 + speedRatio * 45) * scale : 0;
      if (rate > 0) {
        this._trailAcc += dt * rate;
        while (this._trailAcc >= 1) {
          this._trailAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          const ex = x - hx * 2.55 + px * side * 0.55;
          const ez = z - hz * 2.55 + pz * side * 0.55;
          this._emit(trail, ex, 0.5 + Math.random() * 0.15, ez,
            -hx * (2 + Math.random() * 3) + (Math.random() - 0.5) * 0.9,
            (Math.random() - 0.35) * 0.7,
            -hz * (2 + Math.random() * 3) + (Math.random() - 0.5) * 0.9,
            0.28 + Math.random() * 0.3);
        }
      } else {
        this._trailAcc = 0;
      }
    }

    // Wet-road tire spray mist (rain / storm / wet asphalt).
    const spray = this.pools.spray;
    if (spray) {
      const wetActive = this.weather === 'rain' || this.weather === 'storm' || this.wetness > 0.35;
      const rate = wetActive && absSpeed > 14 ? (14 + speedRatio * 30) * scale : 0;
      if (rate > 0) {
        this._sprayAcc += dt * rate;
        while (this._sprayAcc >= 1) {
          this._sprayAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          const ex = x - hx * 1.65 + px * side * 0.92;
          const ez = z - hz * 1.65 + pz * side * 0.92;
          this._emit(spray, ex, 0.25, ez,
            -hx * (2.5 + Math.random() * 4.0) + px * side * (0.4 + Math.random() * 1.2),
            0.8 + Math.random() * 1.8,
            -hz * (2.5 + Math.random() * 4.0) + pz * side * (0.4 + Math.random() * 1.2),
            0.35 + Math.random() * 0.38);
        }
      } else {
        this._sprayAcc = 0;
      }
    }

    this._updatePool(smoke, dt);
    this._updatePool(dust, dt);
    this._updatePool(spray, dt);
    this._updatePool(trail, dt);
    this._updatePool(this.pools.impact, dt);
    this._updatePool(this.pools.pickup, dt);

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
    const objects = [this.rainLines, this.speedLines, this.sparks, this.motes];
    for (const key of Object.keys(this.pools || {})) {
      if (this.pools[key]?.points) objects.push(this.pools[key].points);
    }
    for (const obj of objects) {
      if (obj && obj.parent) obj.parent.remove(obj);
    }
    for (const res of this.resources) {
      if (res && typeof res.dispose === 'function') res.dispose();
    }
    this.resources = [];
    this.pools = {};
    this.rainLines = this.speedLines = this.sparks = this.motes = this.nitroGroup = null;
  }
}
