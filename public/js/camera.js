import * as THREE from '/vendor/three.module.js';
import { CAMERA_MODES } from './config.js';
import { clamp, lerp, settings } from './state.js';

/**
 * VELOCITY RUSH 3.0 camera rig.
 *
 * Four modes (3D chase, first-person cockpit, hood, 2D top-down) share the same
 * race state — switching never resets or teleports the simulation. Transitions
 * ease from the current camera snapshot over 0.8 s with cubic easing.
 */
export class CameraRig {
  constructor(owner) {
    this.owner = owner;
  }

  computeTarget() {
    const p = this.owner.player;
    if (!p) {
      return { position: new THREE.Vector3(0, 20, -20), lookAt: new THREE.Vector3(0, 0, 0), fov: 60, up: new THREE.Vector3(0, 1, 0) };
    }
    const speedRatio = clamp(Math.abs(p.speed) / 62, 0, 1);
    const hx = Math.sin(p.heading);
    const hz = Math.cos(p.heading);
    const px = -Math.cos(p.heading);
    const pz = Math.sin(p.heading);
    const mode = this.owner.cameraMode;

    if (mode === '2d') {
      const height = 170;
      return {
        position: new THREE.Vector3(p.x, height, p.z + 0.01),
        lookAt: new THREE.Vector3(p.x, 0, p.z),
        fov: 55,
        up: new THREE.Vector3(0, 0, -1),
      };
    }
    if (mode === 'fpv') {
      return {
        position: new THREE.Vector3(p.x + hx * 0.65 + px * 0.18, 1.38 + (p.suspensionPitch || 0) * 0.4, p.z + hz * 0.65 + pz * 0.18),
        lookAt: new THREE.Vector3(p.x + hx * 22, 1.1, p.z + hz * 22),
        fov: 72 + speedRatio * 10 + (p.nitroActive ? 4 : 0),
        up: new THREE.Vector3(0, 1, 0),
      };
    }
    if (mode === 'hood') {
      return {
        position: new THREE.Vector3(p.x + hx * 1.9, 1.55 + (p.suspensionPitch || 0) * 0.4, p.z + hz * 1.9),
        lookAt: new THREE.Vector3(p.x + hx * 26, 1.0, p.z + hz * 26),
        fov: 68 + speedRatio * 9 + (p.nitroActive ? 3 : 0),
        up: new THREE.Vector3(0, 1, 0),
      };
    }
    const backDist = 10 + speedRatio * 4;
    const height = 5.2 + speedRatio * 1.2;
    const lookAhead = 8 + speedRatio * 6;
    const sideOffset = -p.steerAngle * 1.2;
    return {
      position: new THREE.Vector3(
        p.x - hx * backDist + px * sideOffset,
        height,
        p.z - hz * backDist + pz * sideOffset
      ),
      lookAt: new THREE.Vector3(p.x + hx * lookAhead, 1.2, p.z + hz * lookAhead),
      fov: 60 + speedRatio * 8 + (p.nitroActive ? 4 : 0),
      up: new THREE.Vector3(0, 1, 0),
    };
  }

  getSnapshot() {
    const cam = this.owner.camera;
    if (!cam) {
      return { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 60 };
    }
    return { position: cam.position.clone(), quaternion: cam.quaternion.clone(), fov: cam.fov };
  }

  setMode(mode) {
    if (!CAMERA_MODES.includes(mode) || mode === this.owner.cameraMode) return false;
    this.owner.cameraTransition = {
      active: true,
      from: this.getSnapshot(),
      toMode: mode,
      t: 0,
      duration: 0.8,
    };
    // computeTarget() reads cameraMode, so switch it as soon as the transition begins.
    this.owner.cameraMode = mode;
    return true;
  }

  cycleMode() {
    const idx = CAMERA_MODES.indexOf(this.owner.cameraMode);
    const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    this.setMode(next);
    return next;
  }

  _lookAtFromSnapshot(snapshot) {
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(snapshot.quaternion);
    return snapshot.position.clone().add(dir.multiplyScalar(20));
  }

  update(dt) {
    const owner = this.owner;
    if (!owner.camera || !owner.player) return;
    const target = this.computeTarget();
    const trans = owner.cameraTransition;

    if (trans && trans.active) {
      trans.t += dt / trans.duration;
      const t = clamp(trans.t, 0, 1);
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const from = trans.from;
      owner.camera.position.lerpVectors(from.position, target.position, ease);
      const look = new THREE.Vector3().lerpVectors(this._lookAtFromSnapshot(from), target.lookAt, ease);
      owner.camera.up.lerp(target.up, ease);
      owner.camera.lookAt(look);
      if (owner.playerCar) owner.playerCar.visible = !(trans.toMode === 'fpv' || trans.toMode === 'hood');
      owner.camera.fov = lerp(from.fov, target.fov, ease);
      owner.camera.updateProjectionMatrix();
      if (t >= 1) {
        trans.active = false;
        owner.camera.up.copy(target.up);
        owner._lookAtCurrent = target.lookAt.clone();
      }
      return;
    }

    const posLerp = 1 - Math.pow(0.005, dt);
    const lookLerp = 1 - Math.pow(0.003, dt);
    owner.camera.position.lerp(target.position, posLerp);
    if (!owner._lookAtCurrent) owner._lookAtCurrent = target.lookAt.clone();
    owner._lookAtCurrent.lerp(target.lookAt, lookLerp);
    owner.camera.up.lerp(target.up, 1 - Math.pow(0.01, dt));
    owner.camera.lookAt(owner._lookAtCurrent);
    if (owner.playerCar) {
      owner.playerCar.visible = !(owner.cameraMode === 'fpv' || owner.cameraMode === 'hood');
    }
    owner.camera.fov = lerp(owner.camera.fov, target.fov, 1 - Math.pow(0.02, dt));
    owner.camera.updateProjectionMatrix();

    if (owner.cameraMode === '3d' && settings.shake) {
      const speedRatio = clamp(Math.abs(owner.player.speed) / 90, 0, 1);
      const nitroShake = owner.player.nitroActive ? 0.06 : 0;
      const shake = speedRatio * 0.015 + nitroShake;
      if (shake > 0.001) {
        owner.camera.position.x += (Math.random() - 0.5) * shake;
        owner.camera.position.y += (Math.random() - 0.5) * shake * 0.5;
      }
    }
  }
}

export const CAMERA_LABELS = {
  '3d': '3D CHASE',
  fpv: 'COCKPIT',
  hood: 'HOOD CAM',
  '2d': '2D TOP-DOWN',
};
