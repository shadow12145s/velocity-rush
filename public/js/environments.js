import * as THREE from '/vendor/three.module.js';
import { GRAPHICS_PRESETS, getEnvironment } from './config.js';

/**
 * VELOCITY RUSH 4.0 world builder.
 *
 * Builds the 5 neon-futuristic environments around the one canonical track
 * geometry from /api/track. Visual density and shadow cost scale with the
 * graphics preset; all materials/geometries live inside the returned group so
 * switching environment or quality can dispose them cleanly.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRoadPBRTextures(palette, wetness) {
  if (typeof document === 'undefined') return { map: null, bumpMap: null, roughnessMap: null };
  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    return c;
  };
  const colC = makeCanvas();
  const bumpC = makeCanvas();
  const roughC = makeCanvas();
  const ctx = colC.getContext('2d');
  const bCtx = bumpC.getContext('2d');
  const rCtx = roughC.getContext('2d');

  const base = '#' + new THREE.Color(palette.road).getHexString();
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 256, 256);
  const dryRough = Math.round(Math.min(240, Math.max(90, (0.78 - wetness * 0.25) * 255)));
  rCtx.fillStyle = `rgb(${dryRough},${dryRough},${dryRough})`;
  rCtx.fillRect(0, 0, 256, 256);

  // Asphalt micro-grain + aggregate bump
  const rand = mulberry32(9173);
  for (let i = 0; i < 2800; i++) {
    const v = rand();
    const x = rand() * 256;
    const y = rand() * 256;
    const w = 1 + rand() * 2;
    const h = 1 + rand() * 3;
    ctx.fillStyle = v > 0.5 ? `rgba(180,220,255,${0.02 + rand() * 0.04})` : `rgba(0,0,0,${0.04 + rand() * 0.07})`;
    ctx.fillRect(x, y, w, h);
    const bv = v > 0.5 ? 160 + Math.round(rand() * 55) : 65 + Math.round(rand() * 45);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(x, y, w, h);
  }
  // Subtle tire wear tracks
  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  ctx.fillRect(60, 0, 28, 256);
  ctx.fillRect(168, 0, 28, 256);
  rCtx.fillStyle = 'rgba(60,60,60,0.28)';
  rCtx.fillRect(60, 0, 28, 256);
  rCtx.fillRect(168, 0, 28, 256);

  // Faint cyan energy lanes
  ctx.fillStyle = 'rgba(0,229,255,0.09)';
  ctx.fillRect(18, 0, 2, 256);
  ctx.fillRect(236, 0, 2, 256);

  // Glossy puddles (low roughness in roughnessMap + flat bumpMap)
  if (wetness > 0.25) {
    for (let i = 0; i < 28; i++) {
      const x = rand() * 256;
      const y = rand() * 256;
      const rad = 14 + rand() * 24;
      const g = ctx.createRadialGradient(x, y, 1, x, y, rad);
      g.addColorStop(0, `rgba(90,210,255,${0.07 * wetness})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);

      const rg = rCtx.createRadialGradient(x, y, 2, x, y, rad);
      rg.addColorStop(0, 'rgba(18,18,18,0.92)');
      rg.addColorStop(1, 'rgba(18,18,18,0)');
      rCtx.fillStyle = rg;
      rCtx.fillRect(x - rad, y - rad, rad * 2, rad * 2);

      const bg = bCtx.createRadialGradient(x, y, 2, x, y, rad);
      bg.addColorStop(0, 'rgba(128,128,128,0.85)');
      bg.addColorStop(1, 'rgba(128,128,128,0)');
      bCtx.fillStyle = bg;
      bCtx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
  }

  const wrap = (c, isColor) => {
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 48);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  return {
    map: wrap(colC, true),
    bumpMap: wrap(bumpC, false),
    roughnessMap: wrap(roughC, false),
  };
}

function buildSkyDome(palette, radius = 900) {
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const top = new THREE.Color(palette.skyTop);
  const horizon = new THREE.Color(palette.skyHorizon);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / radius; // -1..1
    const t = Math.max(0, Math.min(1, (y + 0.08) / 0.75));
    c.copy(horizon).lerp(top, Math.pow(t, 0.7));
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'skyDome';
  return mesh;
}

function buildStars(count, radius = 820) {
  const geo = new THREE.BufferGeometry();
  const arr = new Float32Array(count * 3);
  const rand = mulberry32(4242);
  for (let i = 0; i < count; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(0.08 + rand() * 0.9);
    arr[i * 3] = Math.sin(phi) * Math.cos(theta) * radius;
    arr[i * 3 + 1] = Math.cos(phi) * radius;
    arr[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * radius;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xa8dcff, size: 1.6, transparent: true, opacity: 0.7, fog: false }));
}

function buildEdgeStrip(points, track, half, side, offset, y, width, mat) {
  const verts = [];
  const indices = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const px = -Math.cos(a.heading);
    const pz = Math.sin(a.heading);
    const inner = offset * side;
    const outer = (offset + width) * side;
    verts.push(
      a.x + px * inner, y, a.z + pz * inner,
      a.x + px * outer, y, a.z + pz * outer
    );
  }
  const a0 = points[0];
  const px0 = -Math.cos(a0.heading), pz0 = Math.sin(a0.heading);
  verts.push(
    a0.x + px0 * offset * side, y, a0.z + pz0 * offset * side,
    a0.x + px0 * (offset + width) * side, y, a0.z + pz0 * (offset + width) * side
  );
  for (let i = 0; i < points.length; i++) {
    const b = i * 2;
    if (side > 0) indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    else indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}

/**
 * Build the world group. `track` / `trackProgress` / `pointAtProgress` /
 * `buildRibbonGeometry` are injected by track.js to avoid circular imports.
 */
export function buildWorld({ scene, quality = 'high', track, trackProgress, pointAtProgress, buildRibbonGeometry, environmentId = 'neon_city', weather = null, timeOfDay = null }) {
  const env = getEnvironment(environmentId);
  const preset = GRAPHICS_PRESETS[quality] || GRAPHICS_PRESETS.high;
  const pal = env.palette;
  const w = weather || env.weather;
  const wet = w === 'storm' ? Math.min(1, env.wetness + 0.25) : env.wetness;
  const tod = timeOfDay != null ? timeOfDay : (env.dayNight ? (env.id === 'tech_highway' ? 0.76 : (env.id === 'mountain_tech' ? 0.27 : 0.04)) : 0.0);

  const group = new THREE.Group();
  group.name = 'trackGroup';
  group.userData.environment = env.id;
  group.userData.weather = w;
  group.userData.timeOfDay = tod;

  // --- Sky & stars ---
  group.add(buildSkyDome(pal));
  group.add(buildStars(preset.sceneryScale > 0.5 ? 420 : 160));

  // --- Ground plane ---
  const groundMat = new THREE.MeshStandardMaterial({ color: pal.ground, roughness: 0.95, metalness: 0.05 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.08;
  ground.receiveShadow = preset.shadows;
  group.add(ground);

  // --- Shoulders & road ---
  const pts = track.points;
  const roadWidth = track.roadWidth || 26;
  const half = roadWidth / 2;
  const shoulder = new THREE.Mesh(
    buildRibbonGeometry(pts, roadWidth + 4.5, 0),
    new THREE.MeshStandardMaterial({ color: pal.shoulder, roughness: 0.85, metalness: 0.1 })
  );
  shoulder.receiveShadow = preset.shadows;
  group.add(shoulder);

  const roadTex = makeRoadPBRTextures(pal, wet);
  const roadMat = new THREE.MeshPhysicalMaterial({
    color: pal.road,
    map: roadTex.map || null,
    bumpMap: roadTex.bumpMap || null,
    bumpScale: 0.06,
    roughnessMap: roadTex.roughnessMap || null,
    roughness: Math.max(0.25, env.roadRoughness),
    metalness: Math.min(0.85, env.roadMetalness + wet * 0.25),
    clearcoat: wet > 0.25 ? Math.min(0.9, wet * 0.95) : 0.12,
    clearcoatRoughness: Math.max(0.08, 0.32 - wet * 0.22),
    envMapIntensity: 0.9 + wet * 0.75,
    emissive: new THREE.Color(pal.neonPrimary).multiplyScalar(0.025),
  });
  const road = new THREE.Mesh(buildRibbonGeometry(pts, roadWidth, 0.02), roadMat);
  road.receiveShadow = preset.shadows;
  road.name = 'road';
  group.add(road);

  // --- Glowing neon edge borders ---
  const neonPrimary = new THREE.MeshBasicMaterial({ color: pal.neonPrimary, side: THREE.DoubleSide });
  const neonSecondary = new THREE.MeshBasicMaterial({ color: pal.neonSecondary, side: THREE.DoubleSide });
  const whiteLine = new THREE.MeshBasicMaterial({ color: 0xe8f8ff, side: THREE.DoubleSide });
  for (const side of [-1, 1]) {
    group.add(buildEdgeStrip(pts, track, half, side, half - 1.1, 0.045, 0.28, whiteLine));
    group.add(buildEdgeStrip(pts, track, half, side, half + 0.15, 0.05, 0.45, side < 0 ? neonPrimary : neonSecondary));
    if (wet > 0.3) {
      // Wet reflection sheen just inside the neon border
      const refl = new THREE.MeshBasicMaterial({
        color: side < 0 ? pal.neonPrimary : pal.neonSecondary,
        transparent: true, opacity: 0.12 * wet, side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      group.add(buildEdgeStrip(pts, track, half, side, half - 3.6, 0.035, 2.4, refl));
    }
  }

  // --- Dashed center data-line ---
  const dashMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary, transparent: true, opacity: 0.55 });
  const dashGeo = new THREE.PlaneGeometry(0.22, 4.2);
  for (let i = 0; i < pts.length; i += 6) {
    const a = pts[i];
    const dash = new THREE.Mesh(dashGeo, dashMat);
    dash.rotation.x = -Math.PI / 2;
    dash.rotation.z = -a.heading;
    dash.position.set(a.x, 0.045, a.z);
    group.add(dash);
  }

  // --- Start / finish gate ---
  const start = pts[0];
  const hx = Math.sin(start.heading), hz = Math.cos(start.heading);
  const px = -Math.cos(start.heading), pz = Math.sin(start.heading);
  const checkerGeo = new THREE.PlaneGeometry(1.3, 1.3);
  const lightTile = new THREE.MeshBasicMaterial({ color: 0xf2fbff });
  const darkTile = new THREE.MeshBasicMaterial({ color: 0x0b1220 });
  for (let row = 0; row < 2; row++) {
    for (let col = -9; col <= 9; col++) {
      const tile = new THREE.Mesh(checkerGeo, (row + col) % 2 === 0 ? lightTile : darkTile);
      tile.rotation.x = -Math.PI / 2;
      tile.rotation.z = -start.heading;
      tile.position.set(
        start.x + px * (col * 1.3) + hx * ((row - 0.5) * 1.3),
        0.055,
        start.z + pz * (col * 1.3) + hz * ((row - 0.5) * 1.3)
      );
      group.add(tile);
    }
  }
  buildGate(group, start, half + 1.8, pal.neonPrimary, 9.5, 0.55);
  // Neon finish-line rails framing the checkered strip (distinct finish marker).
  const finishRailMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
  const finishRailGeo = new THREE.BoxGeometry(roadWidth + 1.2, 0.09, 0.16);
  for (const offset of [-1.4, 1.4]) {
    const rail = new THREE.Mesh(finishRailGeo, finishRailMat);
    rail.position.set(start.x + hx * offset, 0.09, start.z + hz * offset);
    rail.rotation.y = start.heading;
    group.add(rail);
  }
  const pillarGeo = new THREE.BoxGeometry(0.28, 9.2, 0.28);
  for (const s of [-1, 1]) {
    const pillar = new THREE.Mesh(pillarGeo, finishRailMat);
    pillar.position.set(start.x + px * s * (half + 1.8), 4.6, start.z + pz * s * (half + 1.8));
    group.add(pillar);
  }
  // Start banner ribbon
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(roadWidth + 3, 1.4, 0.4),
    new THREE.MeshStandardMaterial({ color: 0x0b162c, emissive: pal.neonPrimary, emissiveIntensity: 0.55, metalness: 0.5, roughness: 0.3 })
  );
  banner.position.set(start.x, 8.6, start.z);
  banner.rotation.y = start.heading;
  group.add(banner);

  // --- Checkpoints ---
  for (const cp of track.checkpoints || []) {
    const pt = pointAtProgress(cp.dist);
    buildGate(group, pt, half + 1.5, pal.neonSecondary, 5.2, 0.3);
  }

  // --- Neon barriers ---
  buildBarriers(group, pts, env, preset, quality, roadWidth);

  // --- Environment-specific scenery ---
  buildScenery(group, pts, env, preset, quality, trackProgress, roadWidth);

  // --- Fog (updated when time of day changes; volumetric mist + light shafts layer on top) ---
  scene.fog = new THREE.Fog(pal.fog, env.fogNear, preset.fogFar);
  scene.add(group);
  return group;
}

function buildGate(group, pt, halfWidth, colorHex, height, thickness) {
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex, emissive: colorHex, emissiveIntensity: 1.15, roughness: 0.25, metalness: 0.5,
  });
  const px = -Math.cos(pt.heading), pz = Math.sin(pt.heading);
  const postGeo = new THREE.BoxGeometry(thickness, height, thickness);
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, mat);
    post.position.set(pt.x + px * halfWidth * side, height / 2, pt.z + pz * halfWidth * side);
    group.add(post);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(halfWidth * 2 + thickness, thickness, thickness), mat);
  beam.position.set(pt.x, height, pt.z);
  beam.rotation.y = pt.heading;
  group.add(beam);
}

function buildBarriers(group, pts, env, preset, quality, roadWidth = 26) {
  const pal = env.palette;
  const offset = roadWidth / 2 + 1.3;
  const step = quality === 'low' ? 14 : (quality === 'medium' ? 9 : (quality === 'high' ? 6 : 5));
  const bodyA = new THREE.MeshStandardMaterial({ color: pal.barrierA, emissive: pal.barrierA, emissiveIntensity: 0.12, roughness: 0.45, metalness: 0.55 });
  const bodyB = new THREE.MeshStandardMaterial({ color: pal.barrierB, roughness: 0.55, metalness: 0.45 });
  const stripMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
  const bodyGeo = new THREE.BoxGeometry(1.4, 1.05, 3.4);
  const stripGeo = new THREE.BoxGeometry(0.16, 0.18, 3.42);

  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < pts.length; i += step) {
      const a = pts[i];
      const px = -Math.cos(a.heading), pz = Math.sin(a.heading);
      const barrier = new THREE.Mesh(bodyGeo, (Math.floor(i / step) % 2 === 0) ? bodyA : bodyB);
      barrier.position.set(a.x + px * offset * side, 0.52, a.z + pz * offset * side);
      barrier.rotation.y = a.heading;
      barrier.castShadow = preset.shadows && quality === 'ultra';
      group.add(barrier);
      if (quality !== 'low') {
        const strip = new THREE.Mesh(stripGeo, stripMat);
        strip.position.set(a.x + px * (offset - 0.75 * side), 0.78, a.z + pz * (offset - 0.75 * side));
        strip.rotation.y = a.heading;
        group.add(strip);
      }
    }
  }
}

function buildScenery(group, pts, env, preset, quality, trackProgress, roadWidth) {
  const pal = env.palette;
  const rand = mulberry32(1337 + env.id.length * 97);
  const density = preset.sceneryScale;
  const clearOfRoad = (x, z, margin) => {
    if (typeof trackProgress !== 'function') return true;
    return trackProgress(x, z).distanceToCenter > roadWidth / 2 + margin;
  };
  const placeAround = (count, margin, fn) => {
    let placed = 0, attempts = 0;
    while (placed < count && attempts < count * 7) {
      attempts++;
      const idx = Math.floor(rand() * pts.length);
      const a = pts[idx];
      const px = -Math.cos(a.heading), pz = Math.sin(a.heading);
      const side = rand() < 0.5 ? -1 : 1;
      const dist = margin + rand() * 110;
      const x = a.x + px * dist * side + (rand() - 0.5) * 8;
      const z = a.z + pz * dist * side + (rand() - 0.5) * 8;
      if (!clearOfRoad(x, z, margin)) continue;
      placed++;
      fn(x, z, a, placed, rand);
    }
    return placed;
  };

  switch (env.scenery) {
    case 'city': {
      const towerMat = new THREE.MeshStandardMaterial({ color: 0x0e162b, roughness: 0.45, metalness: 0.6 });
      const winA = new THREE.MeshBasicMaterial({ color: pal.neonPrimary, transparent: true, opacity: 0.65 });
      const winB = new THREE.MeshBasicMaterial({ color: pal.neonSecondary, transparent: true, opacity: 0.65 });
      const towerGeo = new THREE.BoxGeometry(1, 1, 1);
      const bandGeo = new THREE.BoxGeometry(1.02, 0.28, 1.02);
      placeAround(Math.round(120 * density), 30, (x, z, a, n, r) => {
        const w = 8 + r() * 14, d = 8 + r() * 14, h = 22 + r() * 78;
        const tower = new THREE.Mesh(towerGeo, towerMat);
        tower.scale.set(w, h, d);
        tower.position.set(x, h / 2, z);
        tower.rotation.y = r() * 0.4;
        group.add(tower);
        const bands = quality === 'low' ? 1 : Math.min(5, Math.floor(h / 14));
        for (let b = 1; b <= bands; b++) {
          const band = new THREE.Mesh(bandGeo, (n + b) % 3 === 0 ? winB : winA);
          band.scale.set(w, 1, d);
          band.position.set(x, (h / (bands + 1)) * b, z);
          band.rotation.y = tower.rotation.y;
          group.add(band);
        }
      });
      break;
    }
    case 'highway': {
      const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1a2a44, roughness: 0.6, metalness: 0.5 });
      const lampMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
      const pillarGeo = new THREE.BoxGeometry(2.4, 18, 2.4);
      const lampGeo = new THREE.BoxGeometry(0.4, 0.4, 7);
      const stride = quality === 'low' ? 14 : 7;
      for (let i = 0; i < pts.length; i += stride) {
        const a = pts[i];
        const px = -Math.cos(a.heading), pz = Math.sin(a.heading);
        for (const side of [-1, 1]) {
          const pxPos = a.x + px * (roadWidth / 2 + 5) * side;
          const pzPos = a.z + pz * (roadWidth / 2 + 5) * side;
          const pillar = new THREE.Mesh(pillarGeo, pillarMat);
          pillar.position.set(pxPos, 9, pzPos);
          group.add(pillar);
          if (quality !== 'low') {
            const lamp = new THREE.Mesh(lampGeo, lampMat);
            lamp.position.set(a.x + px * (roadWidth / 2 + 2) * side, 17.8, a.z + pz * (roadWidth / 2 + 2) * side);
            lamp.rotation.y = a.heading;
            group.add(lamp);
          }
        }
        // Overhead gantry every 4th post
        if (i % (stride * 4) === 0) {
          const gantry = new THREE.Mesh(new THREE.BoxGeometry(roadWidth + 12, 0.6, 1.2), pillarMat);
          gantry.position.set(a.x, 18, a.z);
          gantry.rotation.y = a.heading;
          group.add(gantry);
        }
      }
      break;
    }
    case 'circuit': {
      const gridMat = new THREE.LineBasicMaterial({ color: pal.neonPrimary, transparent: true, opacity: 0.22 });
      const gVerts = [];
      const extent = 420;
      const step = quality === 'low' ? 80 : 40;
      for (let v = -extent; v <= extent; v += step) {
        gVerts.push(-extent, 0.01, v, extent, 0.01, v, v, 0.01, -extent, v, 0.01, extent);
      }
      const gGeo = new THREE.BufferGeometry();
      gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gVerts, 3));
      group.add(new THREE.LineSegments(gGeo, gridMat));
      const monoMat = new THREE.MeshStandardMaterial({ color: 0x0b1430, emissive: pal.neonSecondary, emissiveIntensity: 0.35, metalness: 0.7, roughness: 0.3 });
      const pylonMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
      placeAround(Math.round(70 * density), 28, (x, z, a, n, r) => {
        const h = 12 + r() * 42;
        const mono = new THREE.Mesh(new THREE.BoxGeometry(3.5, h, 3.5), monoMat);
        mono.position.set(x, h / 2, z);
        group.add(mono);
        if (quality !== 'low') {
          const cap = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.4, 4.2), pylonMat);
          cap.position.set(x, h + 0.3, z);
          group.add(cap);
        }
      });
      const stride = quality === 'low' ? 18 : 9;
      for (let i = 0; i < pts.length; i += stride) {
        buildGate(group, pts[i], roadWidth / 2 + 2.5, pal.neonPrimary, 6.5, 0.22);
      }
      break;
    }
    case 'mountain': {
      const peakMat = new THREE.MeshStandardMaterial({ color: 0x1c2e44, roughness: 0.95, flatShading: true });
      const pineMat = new THREE.MeshStandardMaterial({ color: 0x0f2b33, roughness: 0.95 });
      const pineGeo = new THREE.ConeGeometry(2.8, 9, 7);
      const relayMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
      placeAround(Math.round(90 * density), 26, (x, z, a, n, r) => {
        if (n % 5 === 0) {
          const h = 35 + r() * 65;
          const peak = new THREE.Mesh(new THREE.ConeGeometry(18 + r() * 22, h, 6), peakMat);
          peak.position.set(x, h / 2 - 2, z);
          group.add(peak);
        } else {
          const tree = new THREE.Mesh(pineGeo, pineMat);
          tree.position.set(x, 4.5, z);
          group.add(tree);
        }
        if (n % 9 === 0) {
          const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.5, 24, 6), pineMat);
          mast.position.set(x + 10, 12, z + 10);
          group.add(mast);
          const beacon = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 1.2), relayMat);
          beacon.position.set(x + 10, 24.3, z + 10);
          group.add(beacon);
        }
      });
      break;
    }
    case 'industrial':
    default: {
      const steelMat = new THREE.MeshStandardMaterial({ color: 0x1c2434, roughness: 0.6, metalness: 0.7 });
      const amberMat = new THREE.MeshBasicMaterial({ color: pal.neonSecondary });
      const cyanMat = new THREE.MeshBasicMaterial({ color: pal.neonPrimary });
      placeAround(Math.round(100 * density), 30, (x, z, a, n, r) => {
        if (n % 4 === 0) {
          const h = 20 + r() * 40;
          const stack = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 3.4, h, 10), steelMat);
          stack.position.set(x, h / 2, z);
          group.add(stack);
          const ring = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 0.7, 10), amberMat);
          ring.position.set(x, h - 1.5, z);
          group.add(ring);
        } else {
          const w = 10 + r() * 16, h = 10 + r() * 18, d = 10 + r() * 16;
          const building = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), steelMat);
          building.position.set(x, h / 2, z);
          group.add(building);
          if (quality !== 'low') {
            const strip = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.35, d + 0.3), n % 2 ? cyanMat : amberMat);
            strip.position.set(x, h - 1.2, z);
            group.add(strip);
          }
        }
      });
      break;
    }
  }
}

const _sunCol = new THREE.Color();
const _tmpColA = new THREE.Color();
const _tmpColB = new THREE.Color();
const _tmpColC = new THREE.Color();

/** Adjust sun/hemisphere/fog/background for a time-of-day value (0 = midnight, 0.5 = noon). */
export function applyTimeOfDay(scene, lights, env, tod) {
  if (!scene || !lights || !lights.sun || !env) return;
  const pal = env.palette;
  const t = ((Number(tod) % 1) + 1) % 1;
  const sunHeight = Math.sin((t - 0.25) * Math.PI * 2); // -1 at midnight, +1 at noon
  const daylight = Math.max(0, Math.min(1, (sunHeight + 0.15) / 0.85));
  const angle = (t - 0.25) * Math.PI * 2;
  const night = 1 - daylight;
  // Golden hour peaks while the sun sits near the horizon (sunrise & sunset).
  const golden = env.dayNight ? Math.max(0, 1 - Math.abs(sunHeight - 0.1) / 0.3) : 0;

  // Directional sunlight orbits the track; elevation follows the sun.
  lights.sun.position.set(Math.cos(angle) * 240, 30 + Math.max(0.04, sunHeight) * 240, Math.sin(angle) * 170);
  lights.sun.intensity = env.dayNight ? (0.32 + daylight * 1.28) : 0.9;
  _sunCol.setHex(pal.neonPrimary).lerp(_tmpColA.setHex(pal.sun), daylight);
  if (golden > 0.01) _sunCol.lerp(_tmpColB.setHex(0xff9a4d), golden * 0.85);
  lights.sun.color.copy(_sunCol);

  lights.hemi.intensity = env.dayNight ? (0.42 + daylight * 0.72) : 0.56;
  if (lights.hemi.color) lights.hemi.color.setHex(pal.hemiSky).lerp(_tmpColA.setHex(0xbfe4ff), daylight * 0.5);
  if (lights.hemi.groundColor) lights.hemi.groundColor.setHex(pal.hemiGround);

  // Map-specific neon bounce/fill lighting for wet-road reflections.
  if (lights.fill) {
    lights.fill.intensity = 0.2 + night * 0.3;
    lights.fill.color.setHex(pal.neonSecondary);
  }
  if (lights.neonLight) {
    const base = env.id === 'neon_city' ? 1.5
      : env.id === 'digital_circuit' ? 1.35
        : env.id === 'industrial_cyber' ? 1.2
          : env.id === 'mountain_tech' ? 0.9
            : 1.0;
    lights.neonLight.intensity = base * (0.55 + night * 0.8);
    lights.neonLight.distance = env.id === 'mountain_tech' ? 48 : 60;
    lights.neonLight.color.setHex(pal.neonPrimary);
  }

  if (scene.fog) {
    _tmpColA.setHex(pal.fog).lerp(_tmpColB.setHex(0x5b83ad), daylight * (env.dayNight ? 0.36 : 0));
    if (golden > 0.01) _tmpColA.lerp(_tmpColC.setHex(0xc97a52), golden * (env.dayNight ? 0.22 : 0));
    scene.fog.color.copy(_tmpColA);
  }
  if (scene.background && scene.background.isColor) {
    _tmpColA.setHex(pal.skyHorizon).lerp(_tmpColB.setHex(0x6ea8dc), daylight * (env.dayNight ? 0.42 : 0));
    if (golden > 0.01) _tmpColA.lerp(_tmpColC.setHex(0xe08a5a), golden * (env.dayNight ? 0.28 : 0));
    scene.background.copy(_tmpColA);
  }
  if (lights.stars) lights.stars.visible = daylight < 0.25;
}

/** Dispose every geometry/material/texture owned by a world group. */
export function disposeWorld(group) {
  if (!group) return;
  const disposed = new Set();
  group.traverse((obj) => {
    if (obj.geometry && typeof obj.geometry.dispose === 'function' && !disposed.has(obj.geometry)) {
      obj.geometry.dispose();
      disposed.add(obj.geometry);
    }
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const m of mats) {
      if (!m || disposed.has(m)) continue;
      if (m.map && !disposed.has(m.map)) { m.map.dispose(); disposed.add(m.map); }
      if (m.bumpMap && !disposed.has(m.bumpMap)) { m.bumpMap.dispose(); disposed.add(m.bumpMap); }
      if (m.roughnessMap && !disposed.has(m.roughnessMap)) { m.roughnessMap.dispose(); disposed.add(m.roughnessMap); }
      m.dispose();
      disposed.add(m);
    }
  });
}
