/**
 * Track definition shared conceptually with client.
 * The server keeps a copy for checkpoint validation.
 * The track is a closed loop defined by sampled centerline points.
 */
const ROAD_WIDTH = 26;

function buildTrack() {
  // Generate a smooth oval-ish circuit with curves
  const points = [];
  const segments = 240;
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    // Base ellipse with perturbations for interesting curves
    const rx = 220;
    const rz = 140;
    let x = Math.cos(t) * rx;
    let z = Math.sin(t) * rz;
    // add chicanes/curves
    x += Math.sin(t * 3) * 35;
    z += Math.cos(t * 2) * 45;
    x += Math.cos(t * 5) * 12;
    points.push({ x, z });
  }
  // compute cumulative distances for progress calculation
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    a.segLen = Math.sqrt(dx * dx + dz * dz);
    a.dist = total;
    // heading of segment (direction of travel)
    a.heading = Math.atan2(b.x - a.x, b.z - a.z);
    total += a.segLen;
  }
  const totalLength = total;

  // checkpoints at 25%, 50%, 75% + start/finish at 0%
  const checkpointFractions = [0.25, 0.5, 0.75];
  const checkpoints = checkpointFractions.map((f, idx) => ({
    id: idx + 1,
    fraction: f,
    dist: f * totalLength,
  }));

  return { points, totalLength, checkpoints, segments, roadWidth: ROAD_WIDTH };
}

const TRACK = buildTrack();

function getTrackProgress(x, z) {
  // Find nearest centerline segment point and return progress distance along track.
  let bestDist = Infinity;
  let bestProgress = 0;
  let nearestPoint = { x: 0, z: 0 };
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
      nearestPoint = { x: px, z: pz };
    }
  }
  return { progress: bestProgress, distanceToCenter: Math.sqrt(bestDist), nearestPoint };
}

function getPointAtProgress(progress) {
  const total = TRACK.totalLength;
  const p = ((progress % total) + total) % total;
  const pts = TRACK.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (p >= a.dist && p <= a.dist + a.segLen) {
      const t = (p - a.dist) / (a.segLen || 1);
      const b = pts[(i + 1) % pts.length];
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, heading: a.heading };
    }
  }
  const a = pts[0];
  return { x: a.x, z: a.z, heading: a.heading };
}

module.exports = { TRACK, ROAD_WIDTH, getTrackProgress, getPointAtProgress };
