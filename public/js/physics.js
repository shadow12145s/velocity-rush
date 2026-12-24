import { getVehicle } from './config.js';
import { clamp, lerp } from './state.js';

/**
 * VELOCITY RUSH 3.0 arcade-sim vehicle dynamics.
 *
 * Preserves the tuned v1 baseline for the default "apex" vehicle while adding:
 *  - progressive throttle / brake / reverse response
 *  - speed-sensitive steering with lateral slip and tire friction
 *  - handbrake / power drift with drift-angle scoring and combo
 *  - suspension pitch, body roll and lateral weight transfer
 *  - nitro boost with recharge and cooldown
 *  - barrier reflection, car-to-car collision impulses and stability clamps
 *
 * All state lives on the plain `player` object so shared race/HUD logic,
 * server snapshots and tests can inspect it directly.
 */
export class VehiclePhysics {
  constructor(vehicleId = 'apex') {
    this.setVehicle(vehicleId);
  }

  setVehicle(vehicleId) {
    this.vehicle = getVehicle(vehicleId);
    return this.vehicle;
  }

  static initialDynamicState() {
    return {
      steerAngle: 0,
      latVel: 0,
      yawRate: 0,
      suspensionPitch: 0,
      bodyRoll: 0,
      weightTransfer: 0,
      driftActive: false,
      driftAngle: 0,
      driftScore: 0,
      driftCombo: 1,
      driftBank: 0,
      offTrack: false,
      rpm: 0,
      gear: 'N',
      lastGear: 'N',
    };
  }

  /**
   * Advance one physics step.
   * @param {object} p player state (mutated)
   * @param {number} dt delta seconds (clamped)
   * @param {object} input { up, down, left, right, brake, nitro }
   * @param {object} ctx { nitro, nitroCooldown, nitroDrainRate, nitroRechargeRate,
   *                       track, trackProgress, remoteCars, wallHitCooldown, sound }
   * @returns {object} events { wallHit, carHit, nitroStart, gearShift, driftScored }
   */
  update(p, dt, input, ctx = {}) {
    const events = { wallHit: false, carHit: false, nitroStart: false, gearShift: false, driftScored: 0 };
    dt = clamp(dt, 0.0001, 0.05);
    const v = this.vehicle;
    const track = ctx.track;
    const trackProgress = ctx.trackProgress;
    const maxSpeed = v.topSpeed;
    const accel = v.accel;
    const brakeDecel = v.brakeDecel;
    const naturalDecel = v.naturalDecel;
    const reverseMax = v.reverseMax;
    const turnRateBase = v.turnRateBase;
    const turnRateMin = v.turnRateMin || turnRateBase * 0.4;

    let speed = Number.isFinite(p.speed) ? p.speed : 0;
    const throttle = input.up ? 1 : 0;
    const braking = input.down ? 1 : 0;
    const handbrake = !!input.brake;
    const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);

    // --- Nitro ---
    let nitroActive = false;
    const nitroCooldown = ctx.nitroCooldown || 0;
    if (ctx.nitro > 2 && nitroCooldown <= 0 && throttle > 0 && speed > 5
        && (input.nitro || ctx.forceNitro)) {
      nitroActive = true;
      ctx.nitro = Math.max(0, ctx.nitro - (ctx.nitroDrainRate || v.nitroDrain) * dt);
      if (ctx.nitro <= 0) ctx.nitroCooldown = 1.2;
    } else if (!input.nitro) {
      ctx.nitro = Math.min(ctx.nitroMax || 100, ctx.nitro + (ctx.nitroRechargeRate || v.nitroRecharge) * dt);
    }
    if (nitroActive && !p.nitroActive) events.nitroStart = true;
    const effectiveMax = maxSpeed * (nitroActive ? (v.nitroBoost || 1.55) : 1);

    // --- Progressive longitudinal forces ---
    const speedRatio = clamp(Math.abs(speed) / maxSpeed, 0, 1);
    if (throttle) {
      // Slight torque taper at high speed; low-end remains strong.
      const powerCurve = 1 - speedRatio * 0.16;
      speed += accel * powerCurve * (nitroActive ? v.nitroAccelMult : 1) * dt;
    } else {
      if (speed > 0) speed -= naturalDecel * dt;
      else if (speed < 0) speed += naturalDecel * dt;
      if (Math.abs(speed) < 0.2) speed = 0;
    }
    if (braking) {
      if (speed > 0) speed -= brakeDecel * dt;
      else speed -= (accel * 0.7) * dt; // progressive reverse
    }
    speed = clamp(speed, -reverseMax, effectiveMax);

    // --- Track surface: shoulder drag ---
    const halfWidth = track ? track.roadWidth / 2 : 13;
    const preInfo = trackProgress ? trackProgress(p.x, p.z) : { distanceToCenter: 0 };
    const offTrack = preInfo.distanceToCenter > (halfWidth - 2.2);
    if (offTrack) speed *= Math.pow(0.55, dt);

    // --- Steering, tire friction, weight transfer & drift ---
    const speedAbs = Math.abs(speed);
    const steerFactor = clamp(1 - (speedAbs / (maxSpeed * 1.1)) * 0.6, turnRateMin / turnRateBase, 1);
    let turnRate = turnRateBase * steerFactor;
    const driftInput = handbrake && speedAbs > 10;
    if (driftInput) {
      turnRate *= 1.55;
      speed *= Math.pow(0.985, dt * 60);
    }

    // Lateral weight transfer reduces available steering grip under heavy cornering.
    const lateralForce = steerInput * speedRatio * speedRatio;
    p.weightTransfer = lerp(p.weightTransfer || 0, lateralForce, Math.min(1, dt * 7));
    const gripFactor = clamp(v.grip / (1 + Math.abs(p.weightTransfer) * 0.22), 0.55, 1.6);
    if (!driftInput) turnRate *= Math.min(1.12, 0.92 + gripFactor * 0.08);

    const yawRate = speedAbs > 0.4 ? steerInput * turnRate * (speed >= 0 ? 1 : -1) : 0;
    p.yawRate = lerp(p.yawRate || 0, yawRate, Math.min(1, dt * 12));
    p.heading += p.yawRate * dt;
    p.steerAngle = lerp(p.steerAngle || 0, steerInput * 0.45, Math.min(1, dt * 8));

    // Lateral slip builds under cornering / handbrake and is damped by tire friction.
    const slipTarget = driftInput
      ? steerInput * speedAbs * 0.16 * v.driftFactor
      : steerInput * speedAbs * 0.035 / gripFactor;
    const frictionDecay = Math.pow(driftInput ? 0.45 : 0.02, dt);
    p.latVel = (p.latVel || 0) * frictionDecay + slipTarget * (1 - frictionDecay) * 0.35;
    p.latVel = clamp(p.latVel, -12, 12);

    // Suspension pitch (accel squat / brake dive) and body roll
    const pitchTarget = clamp((throttle ? -0.035 : 0) + (braking && speed > 0 ? 0.055 : 0), -0.06, 0.06);
    const rollTarget = clamp(-p.weightTransfer * 0.06, -0.09, 0.09);
    p.suspensionPitch = lerp(p.suspensionPitch || 0, pitchTarget, Math.min(1, dt * 6));
    p.bodyRoll = lerp(p.bodyRoll || 0, rollTarget, Math.min(1, dt * 6));

    // --- Integrate position (heading 0 points +Z) ---
    const hx = Math.sin(p.heading);
    const hz = Math.cos(p.heading);
    const px = -hz, pz = hx;
    p.x += hx * speed * dt + px * p.latVel * dt;
    p.z += hz * speed * dt + pz * p.latVel * dt;

    // --- Barrier collision & reflection ---
    let trackInfo = trackProgress ? trackProgress(p.x, p.z) : preInfo;
    const lateralLimit = halfWidth - 0.9;
    if (trackInfo.distanceToCenter > lateralLimit) {
      const np = trackInfo.nearestPoint || { x: 0, z: 0 };
      let nx = p.x - np.x;
      let nz = p.z - np.z;
      const dist = Math.sqrt(nx * nx + nz * nz) || 1;
      nx /= dist; nz /= dist;
      const overshoot = dist - lateralLimit;
      p.x -= nx * overshoot;
      p.z -= nz * overshoot;
      p.latVel *= -0.25;

      const vx = Math.sin(p.heading), vz = Math.cos(p.heading);
      const outward = vx * nx + vz * nz;
      if (outward > 0) {
        const rx = vx - 2 * outward * nx;
        const rz = vz - 2 * outward * nz;
        if (rx * rx + rz * rz > 0.001) p.heading = Math.atan2(rx, rz);
        speed *= (1 - 0.32 * Math.min(1, outward));
        if (outward > 0.25 && (ctx.wallHitCooldown || 0) <= 0) events.wallHit = true;
      }
      trackInfo = trackProgress ? trackProgress(p.x, p.z) : trackInfo;
    }

    // Soft world boundary
    const maxBound = 520;
    if (Math.abs(p.x) > maxBound) { p.x = clamp(p.x, -maxBound, maxBound); speed *= -0.3; }
    if (Math.abs(p.z) > maxBound) { p.z = clamp(p.z, -maxBound, maxBound); speed *= -0.3; }

    // --- Collision with other cars (push apart + momentum exchange) ---
    const remoteCars = ctx.remoteCars;
    if (remoteCars && typeof remoteCars.values === 'function') {
      for (const [, rp] of remoteCars) {
        const s = rp.state || rp.target;
        if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z)) continue;
        const dx = p.x - s.x;
        const dz = p.z - s.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        const minDist = 3.2;
        if (dist > 0.01 && dist < minDist) {
          const push = (minDist - dist) / 2;
          const nx = dx / dist, nz = dz / dist;
          p.x += nx * push;
          p.z += nz * push;
          const before = speed;
          speed *= 0.85;
          p.latVel += (nx * px + nz * pz) * 1.5;
          if (Math.abs(before - speed) > 0.5) events.carHit = true;
        }
      }
    }

    // --- Drift scoring (angle between heading and travel + handbrake) ---
    const driftAngle = Math.abs(Math.atan2(p.latVel, Math.max(4, speedAbs)));
    p.driftAngle = driftAngle;
    p.driftActive = (driftInput || driftAngle > 0.12) && speedAbs > 14;
    if (p.driftActive) {
      p.driftCombo = Math.min(5, (p.driftCombo || 1) + dt * 0.45);
      const pts = Math.round(speedAbs * (driftAngle * 3 + (driftInput ? 0.7 : 0)) * v.driftFactor * p.driftCombo * dt * 2.2);
      p.driftScore = (p.driftScore || 0) + pts;
      p.driftBank = (p.driftBank || 0) + pts;
      events.driftScored = pts;
    } else {
      p.driftCombo = Math.max(1, (p.driftCombo || 1) - dt * 0.8);
      p.driftBank = 0;
    }

    // --- Stability / NaN guard ---
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || !Number.isFinite(p.heading) || !Number.isFinite(speed)) {
      p.x = 0; p.z = 0; p.heading = 0; speed = 0; p.latVel = 0;
    }
    p.speed = speed;
    p.nitroActive = nitroActive;
    p.progress = trackInfo.progress;
    p.offTrack = trackInfo.distanceToCenter > (halfWidth - 2.2);

    // Gear & RPM for HUD
    const gearIndex = speed < -0.5 ? -1 : (Math.abs(speed) < 1 ? 0 : Math.min(6, 1 + Math.floor(Math.abs(speed) / 11)));
    const gear = gearIndex < 0 ? 'R' : (gearIndex === 0 ? 'N' : String(gearIndex));
    if (gear !== p.gear) {
      p.lastGear = p.gear;
      p.gear = gear;
      if (gearIndex > 0 && (p.lastGear === 'N' || gearIndex > Math.max(0, Number(p.lastGear) || 0))) events.gearShift = true;
    }
    const gearBase = gearIndex > 0 ? ((gearIndex - 1) * 11) : 0;
    p.rpm = clamp(0.15 + ((Math.abs(speed) - gearBase) / 11) * 0.8 + (throttle ? 0.08 : 0), 0.08, 1);

    return events;
  }
}

/** Shared deterministic drift/lap scoring helper for AI and drift challenge. */
export function computeDriftPoints(speed, angle, combo, factor = 1, dt = 1 / 60) {
  if (speed < 14 || angle < 0.06) return 0;
  return Math.round(speed * angle * factor * combo * dt * 2.2);
}
