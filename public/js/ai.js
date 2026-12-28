import * as THREE from '/vendor/three.module.js';
import { createCarMesh, updateCarWheels, disposeCarMesh } from './car.js';
import { VehiclePhysics } from './physics.js';
import { checkLapCrossing } from './lap.js';
import { clamp } from './state.js';

/**
 * AI Racing opponents. Each AI uses the same VehiclePhysics and lap rules as
 * the human player, steering toward look-ahead waypoints with lane offsets and
 * avoiding nearby cars; they are rendered as normal cars on the same track.
 */
export class AIRacer {
  constructor({ id, name, vehicleId, color, skill = 0.9, lane = 0, spawnIndex = 0, track, getPointAtProgress, getTrackProgress, getSpawnPoint }) {
    this.id = id;
    this.name = name;
    this.skill = clamp(skill, 0.55, 1);
    this.lane = lane;
    this.track = track;
    this.getPointAtProgress = getPointAtProgress;
    this.getTrackProgress = getTrackProgress;
    this.physics = new VehiclePhysics(vehicleId);
    this.state = {
      id, name,
      x: 0, y: 0, z: 0, heading: 0, speed: 0, steerAngle: 0,
      nitroActive: false, lap: 0, nextCheckpoint: 1, checkpointsHit: 0,
      finished: false, finishTimeMs: null, bestLapMs: null, lastLapMs: null,
      lapStartMs: null, progress: 0, position: 1,
      carColor: color,
      ...VehiclePhysics.initialDynamicState(),
    };
    this.nitro = 100;
    this.nitroCooldown = 0;
    this.mesh = createCarMesh(color, name, { vehicleId });
    const start = getSpawnPoint(spawnIndex);
    this.reset(start);
  }

  reset(start) {
    const s = this.state;
    s.x = start.x; s.z = start.z; s.heading = start.heading; s.speed = 0;
    s.lap = 0; s.nextCheckpoint = 1; s.checkpointsHit = 0;
    s.finished = false; s.finishTimeMs = null; s.bestLapMs = null; s.lastLapMs = null;
    s.lapStartMs = null; s.progress = this.getTrackProgress(s.x, s.z).progress;
    s.driftScore = 0;
    this.nitro = 100;
    this.nitroCooldown = 0;
    this.mesh.position.set(s.x, 0, s.z);
    this.mesh.rotation.y = s.heading;
  }

  addToScene(scene) {
    if (this.mesh.parent !== scene) scene.add(this.mesh);
  }

  update(dt, ctx = {}) {
    const s = this.state;
    if (s.finished || !ctx.raceStarted) {
      // Coast to a stop after finishing.
      if (s.finished && s.speed > 0.2) {
        this.physics.update(s, dt, {}, { track: this.track, trackProgress: this.getTrackProgress, nitro: 0, nitroMax: 100, nitroCooldown: 1 });
        this.mesh.position.set(s.x, 0, s.z);
        this.mesh.rotation.y = s.heading;
        updateCarWheels(this.mesh, s.speed, s.steerAngle, dt);
      }
      return;
    }

    const speed = Math.max(0, s.speed);
    const lookAhead = clamp(16 + speed * 0.55, 16, 48);
    let targetProgress = s.progress + lookAhead;
    const look = this.getPointAtProgress(targetProgress);
    const px = -Math.cos(look.heading), pz = Math.sin(look.heading);
    // Lane offset + track-aligned lateral avoidance of nearby cars
    let laneOffset = this.lane;
    const others = [ctx.player, ...Array.from((ctx.remoteCars || []).values()).map(r => r.state || r.target)];
    for (const other of others) {
      if (!other || other.id === s.id || !Number.isFinite(other.x)) continue;
      const dx = s.x - other.x, dz = s.z - other.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.01 && d2 < 64) {
        const latSep = dx * px + dz * pz;
        laneOffset += Math.sign(latSep || 1) * (1 - Math.sqrt(d2) / 8) * 3.2;
      }
    }
    laneOffset = clamp(laneOffset, -8, 8);
    const tx = look.x + px * laneOffset;
    const tz = look.z + pz * laneOffset;

    // Steering decision from angular error
    const desired = Math.atan2(tx - s.x, tz - s.z);
    let diff = ((desired - s.heading + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    const absDiff = Math.abs(diff);
    const steerDeadzone = 0.045;

    // Skill controls corner speed & throttle discipline
    const cornerLimit = (34 + this.skill * 18) / (1 + absDiff * 1.3);
    const input = {
      up: absDiff < 1.15 && speed < cornerLimit * 1.05,
      down: absDiff > 1.35 && speed > 18,
      left: diff > steerDeadzone,
      right: diff < -steerDeadzone,
      brake: absDiff > 0.5 && speed > 26,
      nitro: absDiff < 0.16 && speed > 28 && this.nitro > 35,
    };

    const prevProgress = s.progress;
    const nitroResource = { nitro: this.nitro, nitroCooldown: this.nitroCooldown, nitroMax: 100 };
    this.physics.update(s, dt, input, Object.assign(nitroResource, {
      track: this.track,
      trackProgress: this.getTrackProgress,
      remoteCars: ctx.remoteCars,
      wallHitCooldown: 0,
    }));
    this.nitro = nitroResource.nitro;
    this.nitroCooldown = nitroResource.nitroCooldown;

    const newProgress = this.getTrackProgress(s.x, s.z).progress;
    if (ctx.raceStartAt) {
      checkLapCrossing(s, newProgress, this.track, {
        prevProgress,
        totalLaps: ctx.totalLaps || 3,
        raceStartAt: ctx.raceStartAt,
      });
    }
    s.progress = newProgress;

    this.mesh.position.set(s.x, 0, s.z);
    this.mesh.rotation.y = s.heading;
    // Suspension feedback
    this.mesh.rotation.z = s.bodyRoll || 0;
    this.mesh.rotation.x = s.suspensionPitch || 0;
    updateCarWheels(this.mesh, s.speed, s.steerAngle, dt);
    return s;
  }

  dispose(scene) {
    disposeCarMesh(this.mesh);
    if (scene && this.mesh.parent === scene) scene.remove(this.mesh);
  }
}

export const AI_PROFILES = [
  { id: 'ai_nova', name: 'NOVA', vehicleId: 'phantom', color: '#2b8cff', skill: 0.95, lane: -3 },
  { id: 'ai_flux', name: 'FLUX', vehicleId: 'vortex', color: '#00f5d4', skill: 0.88, lane: 3 },
  { id: 'ai_kilo', name: 'KILO', vehicleId: 'titan', color: '#ffb02e', skill: 0.82, lane: 0 },
];
