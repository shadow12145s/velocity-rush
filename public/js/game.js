import * as THREE from '/vendor/three.module.js';
import {
  TRACK, getTrackProgress, getPointAtProgress, buildTrackGroup, disposeWorld,
} from './track.js';
import { createCarMesh, updateCarWheels, disposeCarMesh } from './car.js';
import { profile, settings, localStats, saveLocalStats, clamp, lerp, formatTime } from './state.js';
import { startEngine, stopEngine, updateEngine, sfxNitro, sfxCollision, sfxCheckpoint, sfxLap, sfxFinish, sfxGo, sfxCountdown, sfxGear } from './audio.js';
import { GRAPHICS_PRESETS, DRIFT_DURATION_MS, getVehicle, getEnvironment, CAMERA_MODES } from './config.js';
import { VehiclePhysics } from './physics.js';
import { CameraRig, CAMERA_LABELS } from './camera.js';
import { EffectsManager } from './effects.js';
import { applyTimeOfDay } from './environments.js';
import { checkLapCrossing } from './lap.js';
import { AIRacer, AI_PROFILES } from './ai.js';

export { CAMERA_MODES, CAMERA_LABELS };

/**
 * VELOCITY RUSH 3.0 main game engine.
 *
 * Orchestrates world rendering, vehicle physics, cameras, effects, solo/mode
 * race state and multiplayer synchronization. Pure logic lives in dedicated
 * modules (physics, camera, lap, environments, effects, ai).
 */
export class Game {
  constructor({ canvas, minimap, onRaceFinished, onHudUpdate, onCountdown, onRaceMessage, onSoloSubmitted, network }) {
    this.canvas = canvas;
    this.minimap = minimap;
    this.onRaceFinished = onRaceFinished;
    this.onHudUpdate = onHudUpdate;
    this.onCountdown = onCountdown;
    this.onRaceMessage = onRaceMessage;
    this.onSoloSubmitted = onSoloSubmitted;
    this.network = network;

    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.clock = new THREE.Clock();

    this.trackGroup = null;
    this.playerCar = null;
    this.player = null;
    this.remotePlayers = new Map(); // id -> { mesh, target, state, label }
    this.aiRacers = [];

    this.mode = 'single'; // single | multiplayer | private | practice | time_trial | drift | ai_race
    this.roomCode = null;
    this.totalLaps = 3;
    this.isHost = false;
    this.raceActive = false;
    this.raceStarted = false;
    this.raceFinished = false;
    this.paused = false;
    this.raceStartAt = 0;
    this.countdownValue = 0;

    this.input = {
      up: false, down: false, left: false, right: false,
      brake: false, nitro: false,
    };

    this.cameraMode = CAMERA_MODES.includes(settings.camera) ? settings.camera : '3d';
    this.cameraTransition = { active: false, from: null, to: null, t: 0, duration: 0.9 };
    this.cameraRig = new CameraRig(this);

    this.nitroMax = 100;
    this.nitro = 100;
    this.nitroRechargeRate = 10;
    this.nitroDrainRate = 34;
    this.nitroCooldown = 0;

    this.physics = new VehiclePhysics(profile.vehicleId || 'apex');
    this.effects = null;
    this.environmentId = settings.environment || 'neon_city';
    this.weather = settings.weather || 'auto';
    this.timeOfDay = null;
    this._dayNightClock = 0;
    this.worldLights = {};
    this.driftScore = 0;
    this.driftCombo = 1;
    this.driftEndAt = null;

    this.lastHudUpdate = 0;
    this.lastNetworkSend = 0;
    this.lastStandings = [];
    this.localFinishSent = false;
    this._raceResultsHandled = false;
    this._countdownTimer = null;
    this._wallHitCooldown = 0;
    this._lookAtCurrent = null;
    this._prevProgress = null;

    this.debug = false;
    this._raf = null;
    this._running = false;
    this._resize = this.resize.bind(this);

    this.quality = settings.quality || 'high';
  }

  async init() {
    const env = getEnvironment(this.environmentId);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(env.palette.skyHorizon);
    this.scene.fog = new THREE.Fog(env.palette.fog, env.fogNear, GRAPHICS_PRESETS[this.quality].fogFar);

    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1500);
    this.camera.position.set(0, 20, -30);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: GRAPHICS_PRESETS[this.quality].antialias, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.getPixelRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = GRAPHICS_PRESETS[this.quality].shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.setupLights();
    this.trackGroup = buildTrackGroup(this.scene, this.quality, this._worldOptions());
    this.createPlayerCar();
    this.effects = new EffectsManager(this.scene, this.quality);
    this.effects.attachNitro(this.playerCar);
    this.effects.setWeather(this.effectiveWeather(), env.wetness);
    this._syncEnvironmentLighting();

    window.addEventListener('resize', this._resize);
    this.applyQuality(this.quality);
    this.resize();
  }

  _worldOptions() {
    const env = getEnvironment(this.environmentId);
    return {
      environmentId: this.environmentId,
      weather: this.effectiveWeather(),
      timeOfDay: this.timeOfDay != null ? this.timeOfDay : undefined,
      wetness: env.wetness,
    };
  }

  effectiveWeather() {
    const env = getEnvironment(this.environmentId);
    return this.weather === 'auto' ? env.weather : this.weather;
  }

  getPixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    return Math.min(GRAPHICS_PRESETS[this.quality]?.pixelRatioCap || 2, dpr);
  }

  applyQuality(quality) {
    const changed = quality !== this.quality;
    this.quality = quality;
    const preset = GRAPHICS_PRESETS[quality] || GRAPHICS_PRESETS.high;
    if (!this.renderer) return;
    this.renderer.setPixelRatio(this.getPixelRatio());
    this.renderer.shadowMap.enabled = preset.shadows;
    if (this.sun) {
      this.sun.castShadow = preset.shadows;
      if (this.sun.shadow && this.sun.shadow.mapSize) this.sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    }
    if (this.scene && this.scene.fog) this.scene.fog.far = preset.fogFar;
    if (this.effects) this.effects.setQuality(quality);
    // Scenery and barrier density are baked into the world group at build time.
    if (changed && this.scene && this.trackGroup) this.rebuildTrack(quality);
    if (this.effects && this.playerCar) this.effects.attachNitro(this.playerCar);
  }

  rebuildTrack(quality) {
    if (!this.scene || !TRACK) return;
    if (this.trackGroup) {
      this.scene.remove(this.trackGroup);
      disposeWorld(this.trackGroup);
    }
    this.trackGroup = buildTrackGroup(this.scene, quality, this._worldOptions());
    this._syncEnvironmentLighting();
  }

  setEnvironment(id) {
    const env = getEnvironment(id);
    if (!env) return;
    this.environmentId = env.id;
    this.timeOfDay = null;
    this._dayNightClock = 0;
    if (this.scene) {
      this.scene.background = new THREE.Color(env.palette.skyHorizon);
      if (this.scene.fog) this.scene.fog.color.setHex(env.palette.fog);
    }
    if (this.renderer && this.scene) this.rebuildTrack(this.quality);
    if (this.effects) this.effects.setWeather(this.effectiveWeather(), env.wetness);
    this._syncEnvironmentLighting();
  }

  setWeather(weather) {
    this.weather = weather || 'auto';
    const env = getEnvironment(this.environmentId);
    if (this.effects) this.effects.setWeather(this.effectiveWeather(), env.wetness);
  }

  setTimeOfDay(tod) {
    this.timeOfDay = tod == null ? null : clamp(tod, 0, 1);
    this._syncEnvironmentLighting();
  }

  _syncEnvironmentLighting() {
    if (!this.scene || !this.worldLights.sun) return;
    const env = getEnvironment(this.environmentId);
    const tod = this.timeOfDay != null ? this.timeOfDay : (env.dayNight ? (env.id === 'tech_highway' ? 0.76 : (env.id === 'mountain_tech' ? 0.27 : 0.04)) : 0);
    const stars = this.trackGroup ? this.trackGroup.children.find((c) => c.type === 'Points' && c.name !== 'motes') : null;
    this.worldLights.stars = stars;
    applyTimeOfDay(this.scene, this.worldLights, env, tod);
  }

  setupLights() {
    const env = getEnvironment(this.environmentId);
    const preset = GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high;
    const hemi = new THREE.HemisphereLight(env.palette.hemiSky, env.palette.hemiGround, 0.85);
    hemi.position.set(0, 200, 0);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(env.palette.sun, 1.15);
    sun.position.set(120, 220, 80);
    sun.castShadow = preset.shadows;
    sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 600;
    sun.shadow.camera.left = -220;
    sun.shadow.camera.right = 220;
    sun.shadow.camera.top = 220;
    sun.shadow.camera.bottom = -220;
    this.scene.add(sun);
    this.sun = sun;

    const fill = new THREE.DirectionalLight(env.palette.neonPrimary, 0.4);
    fill.position.set(-120, 100, -80);
    this.scene.add(fill);

    // Follow light gives nearby neon reflections on wet roads.
    const neonLight = new THREE.PointLight(env.palette.neonPrimary, 1.1, 55, 1.6);
    neonLight.position.set(0, 6, 0);
    this.scene.add(neonLight);
    this.worldLights = { hemi, sun, fill, neonLight, stars: null };
  }

  createPlayerCar() {
    if (this.playerCar) {
      if (this.effects && this.effects.nitroGroup && this.effects.nitroGroup.parent === this.playerCar) {
        this.playerCar.remove(this.effects.nitroGroup);
      }
      disposeCarMesh(this.playerCar);
    }
    const veh = getVehicle(profile.vehicleId || 'apex');
    this.physics.setVehicle(veh.id);
    this.nitroDrainRate = veh.nitroDrain;
    this.nitroRechargeRate = veh.nitroRecharge;
    this.playerCar = createCarMesh(profile.carColor || veh.defaultColor, profile.name, {
      vehicleId: veh.id,
      wheelStyle: profile.wheelStyle || 'spoke',
      spoilerStyle: profile.spoilerStyle || 'wing',
    });
    this.scene.add(this.playerCar);
    if (this.effects) this.effects.attachNitro(this.playerCar);
    this.resetPlayerState();
  }

  resetPlayerState() {
    const start = this.getSpawnPoint(0);
    const veh = getVehicle(profile.vehicleId || 'apex');
    this.player = {
      id: this.network?.playerId || 'local',
      name: profile.name || 'Racer',
      x: start.x,
      y: 0,
      z: start.z,
      heading: start.heading,
      speed: 0, // m/s
      nitroActive: false,
      lap: 0,
      nextCheckpoint: 1,
      checkpointsHit: 0,
      finished: false,
      finishTimeMs: null,
      bestLapMs: null,
      lastLapMs: null,
      lapStartMs: null,
      progress: 0,
      position: 1,
      carColor: profile.carColor || veh.defaultColor,
      carId: veh.id,
      totalLaps: this.totalLaps,
      ...VehiclePhysics.initialDynamicState(),
    };
    this.playerCar.position.set(this.player.x, 0, this.player.z);
    this.playerCar.rotation.y = this.player.heading;
    this.playerCar.rotation.x = 0;
    this.playerCar.rotation.z = 0;
    this.nitro = this.nitroMax;
    this.nitroCooldown = 0;
    this.localFinishSent = false;
    this.driftScore = 0;
    this.driftCombo = 1;
    this.driftEndAt = null;
  }

  getSpawnPoint(index) {
    const startPt = TRACK.points[0];
    const back = 10 + Math.floor(index / 2) * 10;
    const side = (index % 2 === 0 ? -1 : 1) * 4;
    const hx = Math.sin(startPt.heading);
    const hz = Math.cos(startPt.heading);
    const px = -hz;
    const pz = hx;
    return {
      x: startPt.x - hx * back + px * side,
      z: startPt.z - hz * back + pz * side,
      heading: startPt.heading,
    };
  }

  // ----- Race lifecycle -----
  startSolo(mode = 'single') {
    this.mode = mode;
    this.roomCode = null;
    this.isHost = true;
    this.totalLaps = (mode === 'practice' || mode === 'drift') ? 99 : 3;
    this.resetRaceCommon();
    if (mode === 'ai_race') this.spawnAIRacers();
    if (mode === 'drift') this.driftEndAt = Date.now() + DRIFT_DURATION_MS;
    this.beginRaceCountdown(3, true);
  }

  spawnAIRacers() {
    this.clearAIRacers();
    if (!this.scene || !TRACK) return;
    AI_PROFILES.forEach((prof, i) => {
      const ai = new AIRacer({
        ...prof,
        spawnIndex: i + 1,
        track: TRACK,
        getPointAtProgress,
        getTrackProgress,
        getSpawnPoint: (idx) => this.getSpawnPoint(idx),
      });
      ai.addToScene(this.scene);
      this.aiRacers.push(ai);
    });
  }

  clearAIRacers() {
    for (const ai of this.aiRacers) ai.dispose(this.scene);
    this.aiRacers = [];
  }

  startMultiplayerRace({ roomCode, totalLaps, startAt, isHost }) {
    this.mode = 'multiplayer';
    this.roomCode = roomCode;
    this.totalLaps = totalLaps || 3;
    this.isHost = !!isHost;
    this.clearAIRacers();
    this.resetRaceCommon();
    this.raceStartAt = startAt || Date.now();
    this.raceStarted = true;
    this.raceActive = true;
    this.countdownValue = 0;
    startEngine();
    sfxGo();
    this.onCountdown && this.onCountdown({ value: 0, go: true });
  }

  resetRaceCommon() {
    this.clearRemotePlayers();
    this.clearAIRacers();
    this.resetPlayerState();
    this.player.totalLaps = this.totalLaps;
    this.raceActive = false;
    this.raceStarted = false;
    this.raceFinished = false;
    this.paused = false;
    this.raceStartAt = 0;
    this.countdownValue = 0;
    this.localFinishSent = false;
    this._localFinishHandled = false;
    this.lastStandings = [];
    this._prevProgress = null;
    this._raceCounted = false;
    this._raceResultsHandled = false;
    this._nitroSoundActive = false;
    this._wallHitCooldown = 0;
    this._lookAtCurrent = null;
    this.cameraTransition = { active: false, from: null, toMode: null, t: 0, duration: 0.8 };
    this.clock.getDelta(); // reset delta
  }

  beginRaceCountdown(seconds = 3, autoGo = true) {
    this.cancelCountdown();
    this.countdownValue = seconds;
    this.raceActive = false;
    this.raceStarted = false;
    this.onCountdown && this.onCountdown({ value: this.countdownValue, go: false });
    sfxCountdown();
    let remaining = seconds;
    const timer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        this.countdownValue = remaining;
        this.onCountdown && this.onCountdown({ value: remaining, go: false });
        sfxCountdown();
      } else {
        clearInterval(timer);
        this._countdownTimer = null;
        this.countdownValue = 0;
        this.raceActive = true;
        this.raceStarted = true;
        this.raceStartAt = Date.now();
        this.player.lapStartMs = this.raceStartAt;
        for (const ai of this.aiRacers) ai.state.lapStartMs = this.raceStartAt;
        if (this.mode === 'drift') this.driftEndAt = this.raceStartAt + DRIFT_DURATION_MS;
        startEngine();
        sfxGo();
        this.onCountdown && this.onCountdown({ value: 0, go: true });
      }
    }, 1000);
    this._countdownTimer = timer;
  }

  cancelCountdown() {
    if (this._countdownTimer) { clearInterval(this._countdownTimer); this._countdownTimer = null; }
  }

  stop() {
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    stopEngine();
  }

  run() {
    if (this._running) return;
    this._running = true;
    const loop = () => {
      if (!this._running) return;
      const dt = Math.min(0.05, this.clock.getDelta());
      this.update(dt);
      this.render();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  resize() {
    if (!this.renderer || !this.camera) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    if (!this.renderer || !this.scene || !this.camera) return;
    this.renderer.render(this.scene, this.camera);
  }

  // ----- Camera (delegated to CameraRig) -----
  setCameraMode(mode) {
    return this.cameraRig.setMode(mode);
  }

  toggleCameraMode() {
    return this.cameraRig.cycleMode();
  }

  getCameraSnapshot() {
    return this.cameraRig.getSnapshot();
  }

  computeCameraTarget() {
    return this.cameraRig.computeTarget();
  }

  updateCamera(dt) {
    this.cameraRig.update(dt);
  }

  // ----- Input -----
  setInput(key, value) {
    if (key in this.input) this.input[key] = value;
  }

  clearInput() {
    for (const k of Object.keys(this.input)) this.input[k] = false;
  }

  // ----- Physics / update -----
  update(dt) {
    if (!this.player) return;
    if (this.paused) {
      this.updateCamera(dt);
      this.emitHud();
      return;
    }
    const canDrive = this.raceStarted && !this.player.finished;
    this.updateCarPhysics(dt, canDrive);
    this.updateAIRacers(dt);
    this.updateRemotePlayers(dt);
    this.updateEffects(dt);
    this.updateDayNightCycle(dt);
    this.updateCamera(dt);
    this.updateMiniMap();
    this.emitHud();
    this.maybeSendNetwork();

    // Drift challenge ends on time limit even if laps remain.
    if (this.mode === 'drift' && this.raceStarted && !this.raceFinished && this.driftEndAt && Date.now() >= this.driftEndAt) {
      this.finishLocalRace(true);
    }
  }

  updateCarPhysics(dt, canDrive) {
    const p = this.player;
    const input = canDrive ? this.input : { up: false, down: false, left: false, right: false, brake: false, nitro: false };
    const nitroResource = { nitro: this.nitro, nitroCooldown: this.nitroCooldown, nitroMax: this.nitroMax };
    const events = this.physics.update(p, dt, input, Object.assign(nitroResource, {
      track: TRACK,
      trackProgress: getTrackProgress,
      remoteCars: this.remotePlayers,
      wallHitCooldown: this._wallHitCooldown,
    }));
    this.nitro = nitroResource.nitro;
    this.nitroCooldown = nitroResource.nitroCooldown;
    if (events.wallHit) {
      this._wallHitCooldown = 0.25;
      if (settings.sound) sfxCollision();
    }
    if (events.carHit && settings.sound) sfxCollision();
    if (events.nitroStart && settings.sound) sfxNitro();
    if (events.gearShift && settings.sound) sfxGear();
    this.driftScore = p.driftScore || 0;
    this.driftCombo = p.driftCombo || 1;

    // Apply body suspension tilt + wheel animation
    this.playerCar.position.set(p.x, 0, p.z);
    this.playerCar.rotation.y = p.heading;
    this.playerCar.rotation.x = p.suspensionPitch || 0;
    this.playerCar.rotation.z = p.bodyRoll || 0;
    updateCarWheels(this.playerCar, p.speed, p.steerAngle, dt);

    if (this.raceStarted && !p.finished) {
      this.updateLapProgress(p.progress);
    }
    updateEngine(
      clamp(Math.abs(p.speed) / getVehicle(p.carId).topSpeed, 0, 1),
      !!input.up,
      p.driftActive ? clamp(Math.abs(p.driftAngle || 0) * 1.6, 0, 1) : 0,
      !!p.nitroActive
    );
  }

  updateAIRacers(dt) {
    if (!this.aiRacers.length || !this.raceStarted) return;
    const ctx = {
      raceStarted: this.raceStarted,
      raceStartAt: this.raceStartAt,
      totalLaps: this.totalLaps,
      player: this.player,
      remoteCars: new Map(this.aiRacers.map(ai => [ai.id, ai])),
    };
    for (const ai of this.aiRacers) {
      ai.update(dt, ctx);
      if (ai.state.finished && !ai._finishAnnounced) {
        ai._finishAnnounced = true;
        if (this.mode === 'ai_race') this.onRaceMessage && this.onRaceMessage(`${ai.name} FINISHED`, 1200);
      }
    }
  }

  updateEffects(dt) {
    if (!this.effects || !this.player) return;
    const p = this.player;
    const veh = getVehicle(p.carId);
    this.effects.update(dt, {
      x: p.x, z: p.z, heading: p.heading, speed: p.speed,
      nitroActive: p.nitroActive,
      drifting: p.driftActive,
      speedRatio: clamp(Math.abs(p.speed) / veh.topSpeed, 0, 1),
    });
    if (this.worldLights.neonLight) {
      this.worldLights.neonLight.position.set(p.x, Math.max(4, 5 + Math.sin(this._dayNightClock * 2) * 0.5), p.z);
    }
  }

  updateDayNightCycle(dt) {
    const env = getEnvironment(this.environmentId);
    if (!env.dayNight || this.timeOfDay != null || this.paused) return;
    this._dayNightClock += dt;
    // Slow cinematic cycle (~10 minutes per full day) when weather is auto.
    const tod = (((this._dayNightClock / 600) + (env.id === 'tech_highway' ? 0.76 : 0.04)) % 1);
    this._syncEnvironmentLightingAt(tod);
  }

  _syncEnvironmentLightingAt(tod) {
    if (!this.scene) return;
    applyTimeOfDay(this.scene, this.worldLights, getEnvironment(this.environmentId), tod);
  }

  updateLapProgress(newProgress) {
    const p = this.player;
    const events = checkLapCrossing(p, newProgress, TRACK, {
      prevProgress: this._prevProgress != null ? this._prevProgress : newProgress,
      totalLaps: this.totalLaps,
      raceStartAt: this.raceStartAt || Date.now(),
    });
    this._prevProgress = newProgress;

    if (events.checkpoint) {
      sfxCheckpoint();
      this.onRaceMessage && this.onRaceMessage('CHECKPOINT', 900);
    }
    if (events.startLap1) {
      this.onRaceMessage && this.onRaceMessage('LAP 1 / ' + (this.totalLaps > 10 ? '∞' : this.totalLaps), 1200);
    }
    if (events.lap > 0) {
      sfxLap();
      this.onRaceMessage && this.onRaceMessage(`LAP ${Math.min(events.lap, this.totalLaps)} / ${this.totalLaps}`, 1200);
      if (events.newBest && this.mode === 'practice' && (localStats.bestLapMs == null || events.lapTimeMs < localStats.bestLapMs)) {
        localStats.bestLapMs = events.lapTimeMs;
        saveLocalStats();
      }
    }
    if (events.finished) this.finishLocalRace();
  }

  finishLocalRace(timedOut = false) {
    if (this._localFinishHandled) return;
    this._localFinishHandled = true;
    this.player.finished = true;
    this.player.finishTimeMs = Date.now() - (this.raceStartAt || Date.now());
    this.player.lap = Math.min(this.player.lap, this.totalLaps);
    sfxFinish();
    this.onRaceMessage && this.onRaceMessage('FINISH!', 2000);

    // Local stats are authoritative only for solo modes; multiplayer uses server standings.
    if (this.mode !== 'multiplayer') {
      localStats.races = (localStats.races || 0) + 1;
      if (this.player.bestLapMs != null && (localStats.bestLapMs == null || this.player.bestLapMs < localStats.bestLapMs)) {
        localStats.bestLapMs = this.player.bestLapMs;
      }
      localStats.wins = (localStats.wins || 0) + 1;
      saveLocalStats();
    }

    if (this.mode === 'multiplayer') {
      if (!this.localFinishSent) {
        this.localFinishSent = true;
        this.network?.notifyFinished({
          totalTimeMs: this.player.finishTimeMs,
          bestLapMs: this.player.bestLapMs,
          lapsCompleted: this.player.lap,
          driftScore: this.driftScore,
        });
      }
    } else {
      this.raceActive = false;
      const standings = this.buildLocalFinalStandings();
      const result = standings.find(s => s.isMe) || this.buildSoloResult();
      this.submitSoloResult(result, { timedOut }).then((saved) => {
        if (saved && this.onSoloSubmitted) this.onSoloSubmitted(result);
      });
      this.onRaceFinished && this.onRaceFinished({
        mode: this.mode,
        standings,
        localPlayerId: this.player.id,
        driftScore: this.driftScore,
      });
    }
  }

  buildSoloResult() {
    const p = this.player;
    return {
      id: p.id,
      name: p.name,
      position: 1,
      totalTimeMs: p.finishTimeMs || 0,
      bestLapMs: p.bestLapMs,
      lastLapMs: p.lastLapMs,
      lap: p.lap,
      totalLaps: this.totalLaps,
      carColor: profile.carColor,
      carId: p.carId,
      driftScore: this.driftScore,
      finished: true,
      isMe: true,
    };
  }

  buildLocalFinalStandings() {
    if (this.mode !== 'ai_race') return [this.buildSoloResult()];
    const all = [
      { ...this.buildSoloResult() },
      ...this.aiRacers.map(ai => ({
        id: ai.id,
        name: ai.name,
        position: 0,
        totalTimeMs: ai.state.finishTimeMs || (Date.now() - (this.raceStartAt || Date.now())),
        bestLapMs: ai.state.bestLapMs,
        lap: ai.state.lap,
        carColor: ai.state.carColor,
        carId: ai.physics.vehicle.id,
        driftScore: ai.state.driftScore || 0,
        finished: ai.state.finished,
        isMe: false,
      })),
    ];
    all.sort((a, b) => {
      if (a.finished && b.finished) return a.totalTimeMs - b.totalTimeMs;
      if (a.finished) return -1;
      if (b.finished) return 1;
      if (b.lap !== a.lap) return b.lap - a.lap;
      return 0;
    });
    all.forEach((s, i) => { s.position = i + 1; });
    return all;
  }

  async submitSoloResult(result, extra = {}) {
    try {
      const res = await fetch('/api/solo-result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: result.name,
          playerId: result.id,
          totalTimeMs: result.totalTimeMs,
          bestLapMs: result.bestLapMs,
          lapsCompleted: result.lap,
          mode: this.mode,
          carColor: result.carColor,
          carId: result.carId || profile.vehicleId || 'apex',
          environment: this.environmentId,
          driftScore: this.driftScore,
          position: result.position || 1,
          finished: !extra.timedOut,
          opponents: this.mode === 'ai_race' ? this.aiRacers.length : 0,
        }),
      });
      if (!res.ok) {
        console.warn('Solo result rejected by server', res.status);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('Failed to submit solo result', e);
      return false;
    }
  }

  // ----- Remote players (multiplayer) -----
  upsertRemotePlayer(state) {
    if (!state || !state.id) return;
    if (state.id === (this.network?.playerId)) return;
    let rp = this.remotePlayers.get(state.id);
    if (!rp) {
      const mesh = createCarMesh(state.carColor || '#2b8cff', state.name || 'Racer', { vehicleId: state.carId });
      this.scene.add(mesh);
      rp = {
        id: state.id,
        mesh,
        target: { x: state.x, z: state.z, heading: state.heading, speed: state.speed || 0 },
        state: { ...state },
        lastSeen: Date.now(),
      };
      this.remotePlayers.set(state.id, rp);
    }
    rp.target.x = state.x;
    rp.target.z = state.z;
    rp.target.heading = state.heading;
    rp.target.speed = state.speed || 0;
    rp.target.nitroActive = !!state.nitroActive;
    rp.state = { ...rp.state, ...state };
    rp.lastSeen = Date.now();
    if (state.name) rp.state.name = state.name;
  }

  removeRemotePlayer(id) {
    const rp = this.remotePlayers.get(id);
    if (!rp) return;
    disposeCarMesh(rp.mesh);
    this.remotePlayers.delete(id);
  }

  clearRemotePlayers() {
    for (const [id] of this.remotePlayers) this.removeRemotePlayer(id);
    this.remotePlayers.clear();
  }

  syncRoomPlayers(players) {
    if (!Array.isArray(players)) return;
    const seen = new Set();
    for (const p of players) {
      if (!p || p.id === this.network?.playerId) continue;
      seen.add(p.id);
      this.upsertRemotePlayer(p);
    }
    for (const id of Array.from(this.remotePlayers.keys())) {
      if (!seen.has(id)) this.removeRemotePlayer(id);
    }
  }

  applyStandings(standings) {
    if (!Array.isArray(standings)) return;
    this.lastStandings = standings;
    if (this.mode === 'multiplayer' && this.network?.playerId) {
      const me = standings.find(s => s.id === this.network.playerId);
      if (me) {
        this.player.position = me.position;
        if (me.finished && !this.player.finished) {
          this.player.finished = true;
          this.player.finishTimeMs = me.finishTimeMs;
          this.player.lap = me.lap || this.totalLaps;
          if (!this.localFinishSent) {
            this.localFinishSent = true;
            this.onRaceMessage && this.onRaceMessage('FINISH!', 2000);
            sfxFinish();
          }
        }
        if (me.lap != null) this.player.lap = Math.max(this.player.lap, me.lap);
        this.player.bestLapMs = me.bestLapMs != null ? me.bestLapMs : this.player.bestLapMs;
      }
    }
  }

  handleServerRaceFinished(payload, { countStats = true } = {}) {
    if (this._raceResultsHandled) return;
    this._raceResultsHandled = true;

    const standings = (payload && payload.standings) ? payload.standings : this.lastStandings;
    this.raceActive = false;
    this.raceStarted = false;
    stopEngine();

    const myId = this.network?.playerId;
    const me = standings.find(s => s.id === myId);
    if (me) {
      this.player.position = me.position || this.player.position;
      this.player.finished = !!me.finished;
      this.player.finishTimeMs = me.finishTimeMs != null ? me.finishTimeMs : me.totalTimeMs;
      if (me.bestLapMs != null) {
        this.player.bestLapMs = this.player.bestLapMs == null
          ? me.bestLapMs
          : Math.min(this.player.bestLapMs, me.bestLapMs);
        if (localStats.bestLapMs == null || me.bestLapMs < localStats.bestLapMs) {
          localStats.bestLapMs = me.bestLapMs;
        }
      }
      if (countStats && me.finished && me.position === 1) {
        localStats.wins = (localStats.wins || 0) + 1;
      }
    }
    if (countStats && !this._raceCounted) {
      localStats.races = (localStats.races || 0) + 1;
      this._raceCounted = true;
    }
    saveLocalStats();

    this.onRaceFinished && this.onRaceFinished({
      mode: this.mode,
      standings,
      localPlayerId: myId,
      roomCode: payload?.roomCode,
    });
  }

  snapLocalPlayerToServer(serverState) {
    if (!this.player || !serverState) return;
    const p = this.player;
    if (Number.isFinite(serverState.x)) p.x = serverState.x;
    if (Number.isFinite(serverState.z)) p.z = serverState.z;
    if (Number.isFinite(serverState.heading)) p.heading = serverState.heading;
    p.speed = 0;
    p.steerAngle = 0;
    p.latVel = 0;
    p.lap = serverState.lap || 0;
    p.nextCheckpoint = serverState.nextCheckpoint != null ? serverState.nextCheckpoint : 1;
    p.checkpointsHit = serverState.checkpointsHit || 0;
    if (serverState.progress != null) p.progress = serverState.progress;
    p.finished = !!serverState.finished;
    if (serverState.finishTimeMs != null) p.finishTimeMs = serverState.finishTimeMs;
    if (serverState.bestLapMs != null) p.bestLapMs = serverState.bestLapMs;
    this._prevProgress = null;
    this._wallHitCooldown = 0;
    this.playerCar.position.set(p.x, 0, p.z);
    this.playerCar.rotation.y = p.heading;
  }

  updateRemotePlayers(dt) {
    for (const [id, rp] of this.remotePlayers) {
      const s = rp.state;
      const t = rp.target;
      const lerpAmt = 1 - Math.pow(0.001, dt);
      s.x = lerp(s.x, t.x, lerpAmt);
      s.z = lerp(s.z, t.z, lerpAmt);
      let dh = t.heading - s.heading;
      dh = ((dh + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (dh < -Math.PI) dh += Math.PI * 2;
      s.heading += dh * lerpAmt;
      s.speed = lerp(s.speed || 0, t.speed || 0, lerpAmt);

      rp.mesh.position.set(s.x, 0, s.z);
      rp.mesh.rotation.y = s.heading;
      updateCarWheels(rp.mesh, s.speed, 0, dt);
    }
  }

  // ----- Minimap -----
  updateMiniMap() {
    const mm = this.minimap;
    if (!mm || !settings.minimap) return;
    const ctx = mm.getContext('2d');
    const w = mm.width, h = mm.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(6,12,24,0.72)';
    ctx.fillRect(0, 0, w, h);

    const pts = TRACK.points;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
    const pad = 30;
    minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
    const scale = Math.min((w - 20) / (maxX - minX), (h - 20) / (maxZ - minZ));
    const ox = (w - (maxX - minX) * scale) / 2 - minX * scale;
    const oy = (h - (maxZ - minZ) * scale) / 2 - minZ * scale;
    const tx = (x) => x * scale + ox;
    const ty = (z) => z * scale + oy;

    ctx.beginPath();
    ctx.strokeStyle = 'rgba(0,229,255,0.28)';
    ctx.lineWidth = 7;
    ctx.lineJoin = 'round';
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i === 0) ctx.moveTo(tx(p.x), ty(p.z)); else ctx.lineTo(tx(p.x), ty(p.z));
    }
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(190,240,255,0.75)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const s = pts[0];
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(tx(s.x) - 3, ty(s.z) - 3, 6, 6);

    for (const [, rp] of this.remotePlayers) {
      const st = rp.state;
      ctx.fillStyle = st.carColor || '#2b8cff';
      ctx.beginPath(); ctx.arc(tx(st.x), ty(st.z), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    for (const ai of this.aiRacers) {
      ctx.fillStyle = ai.state.carColor || '#00f5d4';
      ctx.beginPath(); ctx.arc(tx(ai.state.x), ty(ai.state.z), 3.5, 0, Math.PI * 2); ctx.fill();
    }

    if (this.player) {
      const p = this.player;
      const px = tx(p.x), py = ty(p.z);
      ctx.strokeStyle = '#00e5ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.sin(p.heading) * 8, py + Math.cos(p.heading) * 8);
      ctx.stroke();
      ctx.fillStyle = '#00e5ff';
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  // ----- HUD / state -----
  emitHud() {
    const now = performance.now();
    if (now - this.lastHudUpdate < 80) return;
    this.lastHudUpdate = now;
    if (!this.player) return;
    const p = this.player;

    const standings = this.buildStandingsForHud();
    const myPos = this.mode === 'multiplayer'
      ? (standings.find(s => s.id === this.network?.playerId)?.position || p.position || 1)
      : (standings.find(s => s.isMe)?.position || 1);
    const totalPlayers = standings.length || (1 + this.remotePlayers.size);

    this.onHudUpdate && this.onHudUpdate({
      speedKmh: Math.round(Math.abs(p.speed) * 3.6),
      gear: p.gear || (p.speed < -0.5 ? 'R' : (Math.abs(p.speed) < 1 ? 'N' : String(Math.min(6, 1 + Math.floor(Math.abs(p.speed) / 11))))),
      rpm: p.rpm || 0,
      lap: Math.min(p.lap || 0, this.totalLaps),
      totalLaps: this.totalLaps,
      position: myPos,
      totalPlayers,
      timeMs: this.raceStarted ? (Date.now() - (this.raceStartAt || Date.now())) : 0,
      bestLapMs: p.bestLapMs,
      lastLapMs: p.lastLapMs,
      nitro: this.nitro,
      nitroMax: this.nitroMax,
      mode: this.mode,
      roomCode: this.roomCode,
      standings,
      finished: p.finished,
      driftScore: this.driftScore,
      driftCombo: this.driftCombo,
      driftActive: !!p.driftActive,
      driftRemainingMs: this.mode === 'drift' && this.driftEndAt ? Math.max(0, this.driftEndAt - Date.now()) : null,
      cameraMode: this.cameraMode,
      environment: this.environmentId,
      weather: this.effectiveWeather(),
    });
  }

  buildStandingsForHud() {
    if (this.mode === 'multiplayer' && this.lastStandings.length > 0) {
      return this.lastStandings.map(s => ({
        id: s.id,
        name: s.name,
        position: s.position,
        lap: s.lap,
        totalLaps: s.totalLaps || this.totalLaps,
        finished: s.finished,
        color: this.getPlayerColor(s.id),
        isMe: s.id === this.network?.playerId,
      }));
    }
    const list = [{
      id: this.player.id,
      name: this.player.name,
      position: 1,
      lap: this.player.lap,
      totalLaps: this.totalLaps,
      finished: this.player.finished,
      color: profile.carColor,
      isMe: true,
    }];
    if (this.mode === 'ai_race') {
      for (const ai of this.aiRacers) {
        list.push({
          id: ai.id, name: ai.name, position: 0, lap: ai.state.lap,
          totalLaps: this.totalLaps, finished: ai.state.finished,
          color: ai.state.carColor, isMe: false, _progress: ai.state.progress,
        });
      }
      list.sort((a, b) => {
        if (a.finished && b.finished) return 0;
        if (a.finished) return -1;
        if (b.finished) return 1;
        if (b.lap !== a.lap) return b.lap - a.lap;
        return 0;
      });
      list.forEach((s, i) => { s.position = i + 1; });
    }
    return list;
  }

  computeLocalPosition() {
    const me = this.buildStandingsForHud().find(s => s.isMe);
    return me ? me.position : 1;
  }

  getPlayerColor(id) {
    if (id === this.network?.playerId) return profile.carColor;
    const rp = this.remotePlayers.get(id);
    return rp?.state?.carColor || '#4fd8ff';
  }

  maybeSendNetwork() {
    if (this.mode !== 'multiplayer' || !this.network?.isConnected()) return;
    if (!this.raceStarted) return;
    const now = performance.now();
    if (now - this.lastNetworkSend < 66) return;
    this.lastNetworkSend = now;
    const p = this.player;
    this.network.sendUpdate({
      x: p.x,
      z: p.z,
      heading: p.heading,
      speed: Math.abs(p.speed),
      nitroActive: !!p.nitroActive,
      lap: p.lap,
      progress: p.progress,
      driftScore: this.driftScore,
      carId: p.carId,
    });
  }

  // ----- Public helpers -----
  getPlayerState() { return this.player; }

  resetToStart() {
    this.cancelCountdown();
    this.resetRaceCommon();
    this._prevProgress = null;
    this._raceCounted = false;
  }

  dispose() {
    this.stop();
    window.removeEventListener('resize', this._resize);
    this.clearRemotePlayers();
    this.clearAIRacers();
    if (this.effects) this.effects.dispose();
    if (this.playerCar) disposeCarMesh(this.playerCar);
    if (this.trackGroup) { this.scene?.remove(this.trackGroup); disposeWorld(this.trackGroup); }
    if (this.renderer) this.renderer.dispose();
  }
}
