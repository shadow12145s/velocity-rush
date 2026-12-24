import { getVehicle } from './config.js';
import { clamp, lerp } from './state.js';

/**
 * VELOCITY RUSH 4.0 arcade-sim vehicle dynamics.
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
    this.vehicle = typeof vehicleId === 'object' && vehicleId
      ? vehicleId
      : getVehicle(vehicleId);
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
      _nitroDepleted: false,
      _stuckTimer: 0,
      _stuckAnchor: null,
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
    const events = {
      wallHit: false, wallImpact: 0, wallNormal: null,
      carHit: false, carImpact: 0, carHitId: null, carNormal: null,
      collisionX: 0, collisionZ: 0,
      nitroStart: false, nitroEmpty: false, gearShift: false, driftScored: 0,
      driftIntensity: 0, recovered: false,
      surface: 'road',
    };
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

    // Timed gates tick down every step; without this a triggered cooldown would
    // stay latched forever (e.g. nitro could never be used again after emptying).
    ctx.nitroCooldown = Math.max(0, (ctx.nitroCooldown || 0) - dt);
    if (ctx.wallHitCooldown > 0) ctx.wallHitCooldown = Math.max(0, ctx.wallHitCooldown - dt);
    if (ctx.carHitCooldown > 0) ctx.carHitCooldown = Math.max(0, ctx.carHitCooldown - dt);

    // --- Nitro ---
    // Emptying the tank triggers a short lockout plus a recharge-to-threshold
    // gate, so holding nitro cannot flap endlessly at zero charge.
    const NITRO_REENABLE_MIN = 12;
    let nitroActive = false;
    const nitroCooldown = ctx.nitroCooldown || 0;
    const canNitro = ctx.nitro > 0 && !p._nitroDepleted && nitroCooldown <= 0 && throttle > 0 && speed > 5;
    if (canNitro && (input.nitro || ctx.forceNitro)) {
      nitroActive = true;
      ctx.nitro = Math.max(0, ctx.nitro - (ctx.nitroDrainRate || v.nitroDrain) * dt);
      if (ctx.nitro <= 0) {
        ctx.nitro = 0;
        ctx.nitroCooldown = 1.2;
        p._nitroDepleted = true;
        nitroActive = false;
        events.nitroEmpty = true;
      }
    } else if (!input.nitro || p._nitroDepleted) {
      // Recharge when released, or trickle-recharge through the depletion
      // lockout while held; boost unlocks again once the tank reaches threshold.
      const rechargeMult = input.nitro ? 0.45 : 1;
      ctx.nitro = Math.min(ctx.nitroMax || 100, ctx.nitro + (ctx.nitroRechargeRate || v.nitroRecharge) * rechargeMult * dt);
      if (p._nitroDepleted && ctx.nitro >= NITRO_REENABLE_MIN) p._nitroDepleted = false;
    } else if (!canNitro && throttle > 0 && speed > 5 && ctx.nitroCooldown <= 0 && ctx.nitro <= 0) {
      events.nitroEmpty = true;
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
        const impact = clamp(Math.abs(speed) * outward, 0, 90);
        const slowdown = 0.26 + Math.min(0.32, impact / 55 * 0.32);
        speed *= (1 - slowdown * Math.min(1, outward + 0.15));
        if (outward > 0.2 && impact > 1.5 && (ctx.wallHitCooldown || 0) <= 0) {
          events.wallHit = true;
          events.wallImpact = clamp(0.2 + impact / 34, 0.2, 1.5);
          events.wallNormal = { x: nx, z: nz };
          events.collisionX = p.x - nx * 0.9;
          events.collisionZ = p.z - nz * 0.9;
        }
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
      let bestHit = null;
      for (const [rid, rp] of remoteCars) {
        const s = rp.state || rp.target;
        if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z)) continue;
        const dx = p.x - s.x;
        const dz = p.z - s.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        const minDist = 3.2;
        if (dist > 0.01 && dist < minDist) {
          // Heavier cars (Titan, Nomad) hold their line better than light drift builds.
          const ownMass = v.mass || 1200;
          const otherMass = Number(s.mass || (rp.state && rp.state.mass)) || 1200;
          const share = clamp((ownMass / (ownMass + otherMass)) * 2, 0.6, 1.4);
          const push = ((minDist - dist) / 2) * share;
          const nx = dx / dist, nz = dz / dist;
          p.x += nx * push;
          p.z += nz * push;
          const before = speed;
          const relative = Math.abs(speed - (Number(s.speed) || 0));
          speed *= 1 - Math.min(0.28, 0.1 + push * 0.12 + relative * 0.004);
          p.latVel += (nx * px + nz * pz) * 1.5;
          const magnitude = Math.abs(before - speed) + push * 0.5;
          if (!bestHit || magnitude > bestHit.magnitude) {
            bestHit = {
              id: rp.id || rid,
              magnitude,
              nx, nz,
              x: s.x + dx / 2,
              z: s.z + dz / 2,
            };
          }
        }
      }
      if (bestHit && (ctx.carHitCooldown || 0) <= 0) {
        events.carHit = true;
        events.carHitId = bestHit.id;
        events.carImpact = clamp(0.2 + bestHit.magnitude * 0.09, 0.2, 1.5);
        events.carNormal = { x: bestHit.nx, z: bestHit.nz };
        events.collisionX = bestHit.x;
        events.collisionZ = bestHit.z;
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
    events.driftIntensity = p.driftActive
      ? clamp(driftAngle * 2 + (driftInput ? 0.3 : 0), 0, 1)
      : 0;

    // --- Anti-stuck recovery (nose pinned against a barrier with throttle held) ---
    // Track actual displacement during the window so a car scraping along a wall
    // at moderate speed is not mistaken for one wedged nose-first.
    const nearBarrier = trackInfo.distanceToCenter > (lateralLimit - 1.1);
    if (throttle && nearBarrier && Math.abs(speed) < 8 && Number.isFinite(trackInfo.heading)) {
      if (!p._stuckAnchor) p._stuckAnchor = { x: p.x, z: p.z };
      p._stuckTimer = (p._stuckTimer || 0) + dt;
      if (p._stuckTimer > 1.2) {
        const moved = Math.hypot(p.x - p._stuckAnchor.x, p.z - p._stuckAnchor.z);
        if (moved < 8) {
          const delta = Math.atan2(
            Math.sin(trackInfo.heading - p.heading),
            Math.cos(trackInfo.heading - p.heading)
          );
          p.heading += clamp(delta, -0.45, 0.45);
          p.latVel *= 0.4;
          speed = Math.max(speed, 2.5);
          events.recovered = true;
        }
        p._stuckTimer = 0;
        p._stuckAnchor = null;
      }
    } else {
      p._stuckTimer = 0;
      p._stuckAnchor = null;
    }

    // --- Stability / NaN guard ---
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || !Number.isFinite(p.heading) || !Number.isFinite(speed)) {
      p.x = 0; p.z = 0; p.heading = 0; speed = 0; p.latVel = 0;
    }
    p.speed = speed;
    p.nitroActive = nitroActive;
    p.progress = trackInfo.progress;
    p.offTrack = trackInfo.distanceToCenter > (halfWidth - 2.2);
    p.surface = p.offTrack ? 'shoulder' : 'road';
    events.surface = p.surface;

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
