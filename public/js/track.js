import * as THREE from '/vendor/three.module.js';
import { buildWorld, disposeWorld } from './environments.js';

/**
 * Client-side track: geometry/progress helpers plus environment-aware world
 * construction. Geometry always comes from the canonical server /api/track;
 * only the visuals depend on the selected environment and quality preset.
 */

export let TRACK = null;

export async function loadTrack() {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
  try {
    const res = await fetch('/api/track', controller ? { signal: controller.signal } : undefined);
    if (res.ok) {
      const data = await res.json();
      TRACK = normalizeTrack(data);
      return TRACK;
    }
  } catch (e) {
    console.warn('Failed to fetch /api/track, using local fallback', e);
  } finally {
    if (timer) clearTimeout(timer);
  }
  TRACK = normalizeTrack(buildFallbackTrack());
  return TRACK;
}

function buildFallbackTrack() {
  const points = [];
  const segments = 240;
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const rx = 220, rz = 140;
    let x = Math.cos(t) * rx;
    let z = Math.sin(t) * rz;
    x += Math.sin(t * 3) * 35;
    z += Math.cos(t * 2) * 45;
    x += Math.cos(t * 5) * 12;
    points.push({ x, z });
  }
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    a.segLen = Math.sqrt(dx * dx + dz * dz);
    a.dist = total;
    a.heading = Math.atan2(b.x - a.x, b.z - a.z);
    total += a.segLen;
  }
  return {
    points,
    totalLength: total,
    checkpoints: [
      { id: 1, fraction: 0.25, dist: total * 0.25 },
      { id: 2, fraction: 0.5, dist: total * 0.5 },
      { id: 3, fraction: 0.75, dist: total * 0.75 },
    ],
  };
}

function normalizeTrack(data) {
  const points = data.points.map((p) => ({ ...p }));
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    a.segLen = Math.sqrt(dx * dx + dz * dz);
    a.dist = total;
    a.heading = Math.atan2(b.x - a.x, b.z - a.z);
    total += a.segLen;
  }
  return {
    points,
    totalLength: data.totalLength || total,
    checkpoints: data.checkpoints || [],
    roadWidth: data.roadWidth || 26,
    shoulderWidth: 3,
    barrierOffset: 16,
  };
}

export function getTrackProgress(x, z) {
  if (!TRACK) return { progress: 0, distanceToCenter: 0, nearestPoint: { x: 0, z: 0 }, heading: 0 };
  let bestDist = Infinity;
  let bestProgress = 0;
  let bestPoint = { x: 0, z: 0 };
  let bestHeading = 0;
  const pts = TRACK.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const segLenSq = vx * vx + vz * vz || 1;
    let t = ((x - a.x) * vx + (z - a.z) * vz) / segLenSq;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + vx * t;
    const pz = a.z + vz * t;
    const dx = x - px;
    const dz = z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDist) {
      bestDist = d2;
      bestProgress = (a.dist + t * a.segLen) % TRACK.totalLength;
      bestPoint = { x: px, z: pz };
      bestHeading = a.heading;
    }
  }
  return { progress: bestProgress, distanceToCenter: Math.sqrt(bestDist), nearestPoint: bestPoint, heading: bestHeading };
}

export function getPointAtProgress(progress) {
  if (!TRACK) return { x: 0, z: 0, heading: 0 };
  const total = TRACK.totalLength;
  let p = ((progress % total) + total) % total;
  const pts = TRACK.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (p >= a.dist && p <= a.dist + a.segLen) {
      const t = (p - a.dist) / (a.segLen || 1);
      const b = pts[(i + 1) % pts.length];
      return {
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        heading: a.heading,
      };
    }
  }
  const a = pts[0];
  return { x: a.x, z: a.z, heading: a.heading };
}

export function buildRibbonGeometry(pts, width, y) {
  const vertices = [];
  const indices = [];
  const uvs = [];
  const half = width / 2;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const px = -Math.cos(a.heading);
    const pz = Math.sin(a.heading);
    vertices.push(a.x + px * half, y, a.z + pz * half, a.x - px * half, y, a.z - pz * half);
    uvs.push(0, i / pts.length, 1, i / pts.length);
  }
  const a0 = pts[0];
  const px0 = -Math.cos(a0.heading), pz0 = Math.sin(a0.heading);
  vertices.push(a0.x + px0 * half, y, a0.z + pz0 * half, a0.x - px0 * half, y, a0.z - pz0 * half);
  uvs.push(0, 1, 1, 1);

  for (let i = 0; i < pts.length; i++) {
    const base = i * 2;
    indices.push(base, base + 2, base + 1);
    indices.push(base + 1, base + 2, base + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build the visible world for the current environment. Signature stays
 * compatible with v1 (`buildTrackGroup(scene, quality)`), with optional options
 * `{ environmentId, weather, timeOfDay }` for 3.0 environments.
 */
export function buildTrackGroup(scene, quality = 'high', options = {}) {
  if (!TRACK) return null;
  return buildWorld({
    scene,
    quality,
    track: TRACK,
    trackProgress: getTrackProgress,
    pointAtProgress: getPointAtProgress,
    buildRibbonGeometry,
    ...options,
  });
}

export { disposeWorld };
