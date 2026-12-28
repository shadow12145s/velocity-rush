import * as THREE from '/vendor/three.module.js';
import {
  TRACK, getTrackProgress, getPointAtProgress as _trackPointAtProgress, buildTrackGroup, disposeWorld,
} from './track.js';
import { createCarMesh, updateCarWheels, disposeCarMesh, setCarBrakeLights } from './car.js';
import { profile, settings, localStats, saveLocalStats, clamp, lerp, formatTime } from './state.js';
import { startEngine, stopEngine, updateEngine, updateRoad, sfxNitro, sfxEmpty, sfxPickup, sfxCollision, sfxCheckpoint, sfxLap, sfxFinish, sfxVictory, sfxGo, sfxCountdown, sfxGear } from './audio.js';
import {
  GRAPHICS_PRESETS, DRIFT_DURATION_MS, getVehicle, getEnvironment, CAMERA_MODES,
  getUpgradedVehicle, getProfileAppearance, normalizeAppearance, normalizeUpgrades,
  PICKUPS, PICKUP_RESPAWN_MS, PICKUP_RADIUS,
} from './config.js';
import { VehiclePhysics } from './physics.js';
import { CameraRig, CAMERA_LABELS } from './camera.js';
import { EffectsManager } from './effects.js';
import { applyTimeOfDay } from './environments.js';
import { checkLapCrossing } from './lap.js';
import { AIRacer, AI_PROFILES } from './ai.js';
import { measureViewport, getEffectivePixelRatio, shouldResize } from './viewport.js';
import {
  buildProceduralHDRI,
  PlanarReflector,
  VolumetricFogSystem,
  ColorGradingPipeline,
} from './graphics.js';

export { CAMERA_MODES, CAMERA_LABELS };

/**
 * VELOCITY RUSH 4.0 main game engine.
 *
 * Orchestrates world rendering, vehicle physics, cameras, effects, solo/mode
 * race state and multiplayer synchronization. Pure logic lives in dedicated
 * modules (physics, camera, lap, environments, effects, ai).
 */
export class Game {
  constructor({ canvas, minimap, onRaceFinished, onHudUpdate, onCountdown, onRaceMessage, onSoloSubmitted, onQualityChange, network }) {
    this.canvas = canvas;
    this.minimap = minimap;
    this.onRaceFinished = onRaceFinished;
    this.onHudUpdate = onHudUpdate;
    this.onCountdown = onCountdown;
    this.onRaceMessage = onRaceMessage;
    this.onSoloSubmitted = onSoloSubmitted;
    this.onQualityChange = onQualityChange;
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
    this._nitroLatched = false;

    this.physics = new VehiclePhysics(profile.vehicleId || 'apex');
    this.vehicle = null;
    this.effects = null;
    this.environmentId = settings.environment || 'neon_city';
    this.weather = settings.weather || 'auto';
    this.timeOfDay = null;
    this._dayNightClock = 0;
    this.worldLights = {};
    this.hdri = null;
    this.planarReflector = null;
    this.volumetricFog = null;
    this.colorGrading = null;
    this._isLowEnd = false;
    this._followPos = { x: 0, z: 0 };
    this._lastFrameDt = 0.016;
    this.driftScore = 0;
    this.driftCombo = 1;
    this.driftEndAt = null;

    // Nitro pickup pads (local authority in solo, server authority online).
    this.pickups = new Map();
    this._pickupResources = [];
    this._pickupViewDistance = 320;
    this._pickupRequestAt = new Map();

    // Local visual FX throttles / timers.
    this._lastEmptySfxAt = 0;
    this._carHitCooldown = 0;
    this._perf = { acc: 0, frames: 0, slowWindows: 0, startedAt: 0 };

    this.lastHudUpdate = 0;
    this.lastMiniMapUpdate = 0;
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
    this._menuSuspended = false;
    this._resize = this.resize.bind(this);
    this._onContextRestored = this.onContextRestored.bind(this);
    this._onContextLost = this.onContextLost.bind(this);
    this._resizeObserver = null;
    this._onPageShow = () => this.resize(true);
    this._onVisibilityChange = () => { if (!document.hidden) this.resize(true); };
    this._lastW = 0;
    this._lastH = 0;
    this._lastDpr = 0;

    this._contextLost = false;
    this._contextLostAt = 0;

    this._webglSupported = null;   // lazily detected
    this._initError = null;        // set if init fails; surfaced as error UI

    this.quality = settings.quality || 'high';
  }

  /** Detect whether the browser can create a WebGL rendering context.
   *  Called before constructing WebGLRenderer so we can show a readable
   *  error instead of a black screen on devices without WebGL. */
  static isWebGLSupported() {
    if (typeof window === 'undefined' || !window.OffscreenCanvas && !document) return false;
    const canvas = document.createElement('canvas');
    if (!canvas) return false;
    const gl =
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl') ||
      canvas.getContext('webgl2');
    if (!gl) return false;
    try {
      // A real context must be able to clear; a lost context cannot.
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } catch {
      return false;
    } finally {
      try {
        const ext = gl.getExtension && gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch { /* ignore */ }
    }
    return true;
  }

  /** Measure the real CSS layout size of the game viewport (never zero). */
  getViewportSize() {
    return measureViewport(this.canvas.parentElement || this.canvas, this.canvas, window);
  }

  async init() {
    // --- WebGL support check before anything touches the GPU ---
    if (!Game.isWebGLSupported()) {
      this._initError = 'WebGL is not supported by this browser.';
      console.error(this._initError);
      return;
    }

    try {
      const env = getEnvironment(this.environmentId);
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(env.palette.skyHorizon);
      this.scene.fog = new THREE.Fog(env.palette.fog, env.fogNear, GRAPHICS_PRESETS[this.quality].fogFar);

      // Let CSS own the canvas layout size; renderer.setSize(..., false) only
      // updates the WebGL drawing buffer.
      this.canvas.style.width = '';
      this.canvas.style.height = '';
      const { w, h } = this.getViewportSize();

      this.camera = new THREE.PerspectiveCamera(60, w / h, 0.1, 1500);
      this.camera.position.set(0, 20, -30);

      // Respect the user's selected graphics preset directly instead of forcing
      // low-end fallbacks based on navigator.deviceMemory.
      const preset = GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high;
      const isLowEnd = this.quality === 'low';
      this._isLowEnd = isLowEnd;
      const antialias = preset.antialias;
      const dprCap = preset.pixelRatioCap;

      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias,
        powerPreference: 'high-performance',
        stencil: false,
        depth: true,
      });
      this.renderer.setPixelRatio(this.getPixelRatio(dprCap));
      this.renderer.setSize(w, h, false);
      this.renderer.shadowMap.enabled = !isLowEnd && preset.shadows;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.12;

      this.setupLights();
      this.trackGroup = buildTrackGroup(this.scene, this.quality, this._worldOptions());
      this.createPlayerCar();
      this.effects = new EffectsManager(this.scene, this.quality);
      this.effects.attachNitro(this.playerCar);
      this.effects.setWeather(this.effectiveWeather(), env.wetness);
      this.setupPickups();
      this._setupGraphicsPipeline(env);
      this._syncEnvironmentLighting();
      this._perf.startedAt = performance.now();

      window.addEventListener('resize', this._resize);
      window.addEventListener('orientationchange', this._resize);
      window.addEventListener('pageshow', this._onPageShow);
      document.addEventListener('visibilitychange', this._onVisibilityChange);
      // Android Chrome can resize the fullscreen element without a reliable
      // window.resize event. Observe the actual game viewport instead.
      if (typeof ResizeObserver !== 'undefined') {
        this._resizeObserver = new ResizeObserver(() => this.resize(true));
        this._resizeObserver.observe(this.canvas.parentElement || this.canvas);
      }
      if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
        window.visualViewport.addEventListener('resize', this._resize);
      }
      for (const ev of ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange']) {
        document.addEventListener(ev, this._resize);
      }
      this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);
      this.canvas.addEventListener('webglcontextlost', this._onContextLost);
      this.applyQuality(this.quality);
      this.resize();
    } catch (err) {
      this._initError = err && err.message ? err.message : 'Failed to initialize the game engine.';
      console.error('Game init failed:', err);
    }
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

  getPixelRatio(dprCap = null) {
    const preset = GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high;
    const cap = dprCap != null ? dprCap : preset.pixelRatioCap;
    return getEffectivePixelRatio(window.devicePixelRatio, cap);
  }

  _setupGraphicsPipeline(env) {
    // 1. Procedural HDRI environment map for PBR clearcoat/metal/wet asphalt reflections
    if (this.hdri) { this.hdri.dispose(); this.hdri = null; }
    this.hdri = buildProceduralHDRI(this.renderer, env, 'world');
    if (this.scene) this.scene.environment = this.hdri ? this.hdri.texture : null;

    // 2. Real Planar Reflection (mirrored camera into scaled WebGLRenderTarget)
    if (this.planarReflector) { this.planarReflector.dispose(); this.planarReflector = null; }
    const wet = this.effectiveWeather() === 'storm' ? Math.min(1, env.wetness + 0.25) : env.wetness;
    this.planarReflector = new PlanarReflector({
      quality: this._isLowEnd ? 'low' : this.quality,
      planeY: 0.028,
      wetness: wet,
      width: 140,
      depth: 140,
    });
    this.planarReflector.setTint(env.palette.neonPrimary);
    if (this.planarReflector.mesh && this.scene) this.scene.add(this.planarReflector.mesh);

    // 3. Volumetric Fog & Light Shafts
    if (this.volumetricFog) { this.volumetricFog.dispose(); this.volumetricFog = null; }
    this.volumetricFog = new VolumetricFogSystem(this.scene, env, this._isLowEnd ? 'low' : this.quality);

    // 4. Filmic Color Grading post-pass (ACES, split-toning, vignette, halation, nitro CA)
    if (this.colorGrading) { this.colorGrading.dispose(); this.colorGrading = null; }
    this.colorGrading = new ColorGradingPipeline(this.renderer, this._isLowEnd ? 'low' : this.quality, env.id);
  }

  applyQuality(quality) {
    const changed = quality !== this.quality;
    this.quality = quality;
    this._isLowEnd = quality === 'low';
    const preset = GRAPHICS_PRESETS[quality] || GRAPHICS_PRESETS.high;
    if (!this.renderer) return;
    this._lastDpr = 0;
    this.renderer.setPixelRatio(this.getPixelRatio());
    const allowShadows = !this._isLowEnd && preset.shadows;
    this.renderer.shadowMap.enabled = allowShadows;
    if (this.sun) {
      this.sun.castShadow = allowShadows;
      if (this.sun.shadow && this.sun.shadow.mapSize
          && (this.sun.shadow.mapSize.x !== preset.shadowMapSize || this.sun.shadow.mapSize.y !== preset.shadowMapSize)) {
        this.sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
        if (this.sun.shadow.map) {
          this.sun.shadow.map.dispose();
          this.sun.shadow.map = null;
        }
      }
    }
    if (this.scene && this.scene.fog) this.scene.fog.far = preset.fogFar;
    if (this.effects) this.effects.setQuality(quality);
    if (changed && this.scene && this.trackGroup) this.rebuildTrack(quality);
    if (changed && this.scene) {
      const env = getEnvironment(this.environmentId);
      const qEff = this._isLowEnd ? 'low' : quality;
      const wet = this.effectiveWeather() === 'storm' ? Math.min(1, env.wetness + 0.25) : env.wetness;
      if (this.planarReflector) this.planarReflector.setQuality(qEff, wet);
      if (this.volumetricFog) {
        this.volumetricFog.dispose();
        this.volumetricFog = new VolumetricFogSystem(this.scene, env, qEff);
      }
      if (this.colorGrading) this.colorGrading.setQuality(qEff);
    }
    if (this.effects && this.playerCar) this.effects.attachNitro(this.playerCar);
    this.resize();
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
    if (env.id === this.environmentId && this.trackGroup) return;
    this.environmentId = env.id;
    this.timeOfDay = null;
    this._dayNightClock = 0;
    if (this.scene) {
      this.scene.background = new THREE.Color(env.palette.skyHorizon);
      if (this.scene.fog) this.scene.fog.color.setHex(env.palette.fog);
    }
    if (this.renderer && this.scene) {
      this.rebuildTrack(this.quality);
      this._setupGraphicsPipeline(env);
    }
    if (this.effects) this.effects.setWeather(this.effectiveWeather(), env.wetness);
    this._syncEnvironmentLighting();
  }

  setWeather(weather) {
    this.weather = weather || 'auto';
    const env = getEnvironment(this.environmentId);
    if (this.effects) this.effects.setWeather(this.effectiveWeather(), env.wetness);
    if (this.planarReflector) {
      const wet = this.effectiveWeather() === 'storm' ? Math.min(1, env.wetness + 0.25) : env.wetness;
      this.planarReflector.setQuality(this._isLowEnd ? 'low' : this.quality, wet);
    }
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
    this._syncEnvironmentLightingAt(tod);
  }

  _syncEnvironmentLightingAt(tod) {
    if (!this.scene) return;
    const env = getEnvironment(this.environmentId);
    applyTimeOfDay(this.scene, this.worldLights, env, tod);
    // Keep the sun's shadow camera centred on the car so the shadow map budget
    // is spent on nearby scenery instead of the whole 500 m circuit.
    if (this.sun && this.player) {
      const target = this.sun.target;
      if (!target.parent) this.scene.add(target);
      target.position.set(this.player.x, 0, this.player.z);
      target.updateMatrixWorld();
      this.sun.position.x += this.player.x;
      this.sun.position.z += this.player.z;
    }
  }

  setupLights() {
    const env = getEnvironment(this.environmentId);
    const preset = GRAPHICS_PRESETS[this.quality] || GRAPHICS_PRESETS.high;
    const hemi = new THREE.HemisphereLight(env.palette.hemiSky, env.palette.hemiGround, 0.85);
    hemi.position.set(0, 200, 0);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(env.palette.sun, 1.15);
    sun.position.set(120, 220, 80);
    sun.castShadow = !this._isLowEnd && preset.shadows;
    sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 480;
    // Tighter shadow frustum following the car = much sharper PCFSoft shadows
    sun.shadow.camera.left = -95;
    sun.shadow.camera.right = 95;
    sun.shadow.camera.top = 95;
    sun.shadow.camera.bottom = -95;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.035;
    sun.shadow.radius = 3.5;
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
    const veh = getUpgradedVehicle(profile.vehicleId || 'apex', profile.upgrades);
    this.vehicle = veh;
    this.physics.setVehicle(veh);
    const appearance = getProfileAppearance(profile);
    this.nitroMax = veh.nitroMax || 100;
    this.nitroDrainRate = veh.nitroDrain;
    this.nitroRechargeRate = veh.nitroRecharge;
    this.playerCar = createCarMesh(appearance.color, profile.name, {
      vehicleId: veh.id,
      ...appearance,
      upgradeLevels: veh.upgradeLevels,
    });
    if (this.scene) this.scene.add(this.playerCar);
    if (this.effects) this.effects.attachNitro(this.playerCar);
    this.resetPlayerState();
  }

  resetPlayerState() {
    const start = this.getSpawnPoint(0);
    const veh = getUpgradedVehicle(profile.vehicleId || 'apex', profile.upgrades);
    this.vehicle = veh;
    this.physics.setVehicle(veh);
    const appearance = getProfileAppearance(profile);
    this.nitroMax = veh.nitroMax || 100;
    this.nitroDrainRate = veh.nitroDrain;
    this.nitroRechargeRate = veh.nitroRecharge;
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
      carColor: appearance.color,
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
    this.peakSpeedKmh = 0;
    this._wrongWay = false;
    this.cameraRig?.snap();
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
  startSolo(mode = 'single', options = {}) {
    this.mode = mode;
    this.roomCode = null;
    this.isHost = true;
    const requestedLaps = Number(options.laps);
    this.totalLaps = (mode === 'practice' || mode === 'drift')
      ? 99
      : (Number.isFinite(requestedLaps) && requestedLaps >= 1 ? Math.min(10, Math.round(requestedLaps)) : 3);
    this.aiDifficulty = options.aiDifficulty || 'pro';
    this.resetRaceCommon();
    if (mode === 'ai_race') this.spawnAIRacers(this.aiDifficulty);
    if (mode === 'drift') this.driftEndAt = Date.now() + DRIFT_DURATION_MS;
    this.beginRaceCountdown(3, true);
  }

  spawnAIRacers(difficulty = 'pro') {
    this.clearAIRacers();
    if (!this.scene || !TRACK) return;
    const mult = difficulty === 'rookie' ? 0.78 : (difficulty === 'ace' ? 1.08 : 1.0);
    AI_PROFILES.forEach((prof, i) => {
      const ai = new AIRacer({
        ...prof,
        skill: Math.min(1, Math.max(0.55, prof.skill * mult)),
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
    startEngine(this.player?.carId || profile.vehicleId || 'apex');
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
    this._carHitCooldown = 0;
    this._lookAtCurrent = null;
    this.cameraTransition = { active: false, from: null, toMode: null, t: 0, duration: 0.8 };
    this.resetPickups();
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
        startEngine(profile.vehicleId || 'apex');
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

  isRunning() { return this._running; }

  /** Pause 3D updates/rendering while the opaque menu covers the canvas to save GPU/battery. */
  setMenuSuspended(suspended) {
    this._menuSuspended = !!suspended;
    if (!this._menuSuspended) {
      this.clock.getDelta();
      this._perf.startedAt = performance.now();
    }
  }

  /** Force a single render frame immediately. Used after the loading screen
   *  is removed so the user never sees a blank canvas. */
  forceRender() {
    if (!this._contextLost) this.render();
  }

  run() {
    if (this._running) return;
    this._running = true;
    const loop = () => {
      if (!this._running) return;
      if (!this._menuSuspended) {
        const dt = Math.min(0.05, this.clock.getDelta());
        this._lastFrameDt = dt;
        this.update(dt);
        this.render(dt);
        this._samplePerformance(dt);
      }
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  /**
   * Adaptive quality: if average frame rate stays under 42 FPS for two
   * consecutive 2.5 s windows, drop one graphics preset (never below low).
   * Only active when settings.adaptiveQuality is on and never upgrades, so
   * weak devices settle at a stable setting.
   */
  _samplePerformance(dt) {
    if (!this.renderer || !(dt > 0)) return;
    const perf = this._perf || (this._perf = { acc: 0, frames: 0, slowWindows: 0, startedAt: 0 });
    if (performance.now() - perf.startedAt < 4000) return;
    perf.acc += dt;
    perf.frames += 1;
    if (perf.acc < 2.5) return;
    const fps = perf.frames / perf.acc;
    perf.acc = 0;
    perf.frames = 0;
    if (!settings.adaptiveQuality) { perf.slowWindows = 0; return; }
    const order = ['low', 'medium', 'high', 'ultra'];
    const idx = order.indexOf(this.quality);
    if (fps < 42 && idx > 0) {
      perf.slowWindows += 1;
      if (perf.slowWindows >= 2) {
        perf.slowWindows = 0;
        const next = order[idx - 1];
        this.applyQuality(next);
        this.onQualityChange && this.onQualityChange(next, fps);
        perf.startedAt = performance.now();
      }
    } else {
      perf.slowWindows = 0;
    }
  }

  /**
   * Resize the WebGL drawing buffer and camera projection from the real CSS
   * layout size. Skips redundant setSize() calls because reassigning
   * canvas.width clears the backbuffer and can cause a one-frame black flash.
   * Always forces an immediate render when dimensions change so the new
   * buffer is never shown blank.
   *
   * @param {boolean} force - bypass the shouldResize cache; used after
   *   fullscreen transitions or context restoration where cached dimensions
   *   may be stale.
   */
  resize(force = false) {
    if (!this.renderer || !this.camera || !this.canvas) return false;
    const gl = this.renderer.getContext && this.renderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) return false;
    const { w, h } = this.getViewportSize();
    const dpr = this.getPixelRatio();
    if (!force && !shouldResize({ w: this._lastW, h: this._lastH, dpr: this._lastDpr }, { w, h, dpr })) return false;
    this._lastW = w;
    this._lastH = h;
    this._lastDpr = dpr;
    // updateStyle=false: CSS (#game-root / #game-canvas) owns layout size.
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    if (this.colorGrading) this.colorGrading.resize(w, h, dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
    return true;
  }

  onContextRestored() {
    this._contextLost = false;
    this._contextLostAt = 0;
    this._lastW = 0;
    this._lastH = 0;
    this._lastDpr = 0;
    this.resize();
    this.render();
  }

  /** Called when the GPU WebGL context is lost. Marks rendering as paused
   *  and schedules recovery on the next frame. */
  onContextLost(event) {
    // Required by the WebGL specification: preventDefault opts into browser
    // context restoration. Without it, a transient Android GPU reset can
    // permanently leave the canvas black.
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    this._contextLost = true;
    this._contextLostAt = Date.now();
    // Prevent default so the browser doesn't try its own (often broken) restore.
    // The webglcontextrestored event will drive recovery; if it never fires,
    // recoverContext() is attempted from render() after a short grace period.
  }

  /** Attempt to recover from a lost WebGL context. Called from render() when
   *  the context has been lost for more than the grace period. Returns true
   *  if recovery is in progress or complete. */
  recoverContext() {
    if (!this._contextLost) return false;
    const now = Date.now();
    // Give the browser up to 500 ms to fire webglcontextrestored on its own.
    // On low-end Android a longer wait leaves the screen black too long.
    if (now - this._contextLostAt < 500) return true;
    const gl = this.renderer && this.renderer.getContext && this.renderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      this._contextLostAt = now;
      return true;
    }
    this._lastW = 0;
    this._lastH = 0;
    this._lastDpr = 0;
    this._contextLost = false;
    this.resize(true);
    this.render();
    return true;
  }

  render(dt = this._lastFrameDt || 0.016) {
    if (!this.renderer || !this.scene || !this.camera) return;
    const gl = this.renderer.getContext && this.renderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      this.recoverContext();
      return;
    }
    let followPos = null;
    if (this.player) {
      this._followPos.x = this.player.x;
      this._followPos.z = this.player.z;
      followPos = this._followPos;
    }
    if (this.planarReflector && this.planarReflector.isActive()) {
      this.planarReflector.update(this.renderer, this.scene, this.camera, dt, followPos);
    }
    if (this.volumetricFog) {
      this.volumetricFog.update(dt, followPos);
    }
    if (this.colorGrading) {
      this.colorGrading.render(this.scene, this.camera, !!(this.player && this.player.nitroActive), dt);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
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

  setCameraZoom(value) {
    return this.cameraRig.setZoom(value);
  }

  adjustCameraZoom(delta) {
    return this.cameraRig.adjustZoom(delta);
  }

  getCameraZoom() {
    return this.cameraRig.getZoom();
  }

  setCameraRotate2d(value) {
    this.cameraRotate2d = !!value;
    return this.cameraRotate2d;
  }

  // ----- Input -----
  setInput(key, value) {
    if (key in this.input) this.input[key] = value;
    if (key === 'nitro' && !value) this._nitroLatched = false;
  }

  /** One-tap nitro toggle: stays armed/active until tapped again or depleted. */
  toggleNitro() {
    if (!this._nitroLatched && this.nitro <= 0) {
      if (settings.sound) sfxEmpty();
      return false;
    }
    this._nitroLatched = !this._nitroLatched;
    this.input.nitro = this._nitroLatched;
    return this._nitroLatched;
  }

  clearInput() {
    this._nitroLatched = false;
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
    this.updatePickups(dt, canDrive);
    this.updateAIRacers(dt);
    this.updateRemotePlayers(dt);
    this.updateEffects(dt);
    this.updateDayNightCycle(dt);
    this.updateCamera(dt);
    const now = performance.now();
    if (now - (this.lastMiniMapUpdate || 0) >= 100) {
      this.lastMiniMapUpdate = now;
      this.updateMiniMap();
    }
    this.emitHud();
    this.maybeSendNetwork();

    // Drift challenge ends on time limit even if laps remain.
    if (this.mode === 'drift' && this.raceStarted && !this.raceFinished && this.driftEndAt && Date.now() >= this.driftEndAt) {
      this.finishLocalRace(true);
    }
  }

  updateCarPhysics(dt, canDrive) {
    const p = this.player;
    const veh = this.vehicle || getUpgradedVehicle(p.carId || profile.vehicleId || 'apex', profile.upgrades);
    const input = canDrive ? this.input : { up: false, down: false, left: false, right: false, brake: false, nitro: false };
    const nitroResource = {
      nitro: this.nitro,
      nitroCooldown: this.nitroCooldown,
      nitroMax: this.nitroMax,
      nitroDrainRate: this.nitroDrainRate || veh.nitroDrain,
      nitroRechargeRate: this.nitroRechargeRate || veh.nitroRecharge,
    };
    const events = this.physics.update(p, dt, input, Object.assign(nitroResource, {
      track: TRACK,
      trackProgress: getTrackProgress,
      remoteCars: this.remotePlayers,
      wallHitCooldown: this._wallHitCooldown,
      carHitCooldown: this._carHitCooldown || 0,
    }));
    this.nitro = nitroResource.nitro;
    this.nitroCooldown = nitroResource.nitroCooldown;
    this._wallHitCooldown = nitroResource.wallHitCooldown || 0;
    this._carHitCooldown = nitroResource.carHitCooldown || 0;

    if (events.wallHit) {
      this._wallHitCooldown = 0.25;
      this._handleCollision(events.wallImpact, 'wall', events.wallNormal, events.collisionX, events.collisionZ);
    }
    if (events.carHit) {
      this._carHitCooldown = 0.3;
      this._handleCollision(events.carImpact, 'car', events.carNormal, events.collisionX, events.collisionZ);
    }
    if (events.nitroStart && settings.sound) sfxNitro();
    if (events.nitroEmpty && p._nitroDepleted && this._nitroLatched) {
      // One-tap boost stops cleanly when the tank hits empty (no auto-retrigger loop).
      this._nitroLatched = false;
      this.input.nitro = false;
    }
    if (events.nitroEmpty && settings.sound) {
      const now = performance.now();
      if (now - this._lastEmptySfxAt > 900) {
        this._lastEmptySfxAt = now;
        sfxEmpty();
      }
    }
    if (events.gearShift && settings.sound) sfxGear();
    this.driftScore = p.driftScore || 0;
    this.driftCombo = p.driftCombo || 1;
    const speedKmh = Math.round(Math.abs(p.speed) * 3.6);
    if (speedKmh > (this.peakSpeedKmh || 0)) this.peakSpeedKmh = speedKmh;
    if (TRACK && this.raceStarted && !p.finished && p.speed > 4) {
      const ti = getTrackProgress(p.x, p.z);
      const dot = Math.sin(p.heading) * Math.sin(ti.heading) + Math.cos(p.heading) * Math.cos(ti.heading);
      this._wrongWay = dot < -0.45;
    } else {
      this._wrongWay = false;
    }

    // Apply body suspension tilt + wheel animation
    this.playerCar.position.set(p.x, 0, p.z);
    this.playerCar.rotation.y = p.heading;
    this.playerCar.rotation.x = p.suspensionPitch || 0;
    this.playerCar.rotation.z = p.bodyRoll || 0;
    updateCarWheels(this.playerCar, p.speed, p.steerAngle, dt);
    setCarBrakeLights(this.playerCar, !!(input.brake || input.down));

    if (this.raceStarted && !p.finished) {
      this.updateLapProgress(p.progress);
    }
    const topSpeed = Math.max(1, veh.topSpeed || 62);
    const speedRatio = clamp(Math.abs(p.speed) / topSpeed, 0, 1);
    const driftAmount = events.driftIntensity != null
      ? events.driftIntensity
      : (p.driftActive ? clamp(Math.abs(p.driftAngle || 0) * 1.6, 0, 1) : 0);
    updateEngine(speedRatio, !!input.up, driftAmount, !!p.nitroActive, p.carId);
    updateRoad(speedRatio, p.surface || (p.offTrack ? 'shoulder' : 'road'), !!input.up, !!(input.brake || input.down));
  }

  _handleCollision(strength, kind = 'wall', normal = null, cx = null, cz = null) {
    const s = clamp(Number(strength) || 0.5, 0.2, 1.5);
    const p = this.player;
    if (!p) return;
    const x = Number.isFinite(cx) ? cx : p.x;
    const z = Number.isFinite(cz) ? cz : p.z;
    if (settings.sound) sfxCollision(s, kind);
    if (this.effects) this.effects.emitCollision(x, z, s, normal);
    if (this.cameraRig && typeof this.cameraRig.addShake === 'function') {
      this.cameraRig.addShake(s * (kind === 'car' ? 0.38 : 0.3));
    }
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
    const veh = this.vehicle || getVehicle(p.carId);
    const appearance = getProfileAppearance(profile);
    this.effects.update(dt, {
      x: p.x, z: p.z, heading: p.heading, speed: p.speed,
      nitroActive: p.nitroActive,
      drifting: p.driftActive,
      speedRatio: clamp(Math.abs(p.speed) / Math.max(1, veh.topSpeed || 62), 0, 1),
      surface: p.surface || (p.offTrack ? 'shoulder' : 'road'),
      braking: !!(this.input.brake || this.input.down),
      topSpeed: veh.topSpeed || 62,
      nitroColor: parseInt(appearance.underglowColor.slice(1), 16),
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
    this.onRaceMessage && this.onRaceMessage('FINISH!', 2000);
    if (this.effects) {
      this.effects.emitPickup(this.player.x, 0.5, this.player.z, 0xf2fbff);
      this.effects.emitPickup(this.player.x, 0.5, this.player.z, 0x00e5ff);
    }

    if (this.mode === 'multiplayer') {
      sfxFinish();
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
      if (result.position === 1 && !timedOut) sfxVictory();
      else sfxFinish();
      // Local stats are authoritative only for solo modes; multiplayer uses server standings.
      localStats.races = (localStats.races || 0) + 1;
      if (this.player.bestLapMs != null && (localStats.bestLapMs == null || this.player.bestLapMs < localStats.bestLapMs)) {
        localStats.bestLapMs = this.player.bestLapMs;
      }
      if ((this.peakSpeedKmh || 0) > (localStats.topSpeedKmh || 0)) {
        localStats.topSpeedKmh = this.peakSpeedKmh;
      }
      if (result.position === 1 && !timedOut) {
        localStats.wins = (localStats.wins || 0) + 1;
      }
      saveLocalStats();
      this.submitSoloResult(result, { timedOut }).then((saved) => {
        if (saved && this.onSoloSubmitted) this.onSoloSubmitted(result);
      });
      this.onRaceFinished && this.onRaceFinished({
        mode: this.mode,
        standings,
        localPlayerId: this.player.id,
        driftScore: this.driftScore,
        peakSpeedKmh: this.peakSpeedKmh || 0,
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
      { ...this.buildSoloResult(), _progress: this.player.progress || 0 },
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
        _progress: ai.state.progress || 0,
      })),
    ];
    all.sort((a, b) => {
      if (a.finished && b.finished) return a.totalTimeMs - b.totalTimeMs;
      if (a.finished) return -1;
      if (b.finished) return 1;
      if (b.lap !== a.lap) return b.lap - a.lap;
      return (b._progress || 0) - (a._progress || 0);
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

  // ----- Nitro pickup pads -----
  _pickupWorldPosition(def) {
    const pt = _trackPointAtProgress((def.fraction || 0) * TRACK.totalLength);
    const hx = Math.sin(pt.heading);
    const hz = Math.cos(pt.heading);
    return { x: pt.x - hz * (def.side || 0), z: pt.z + hx * (def.side || 0) };
  }

  setupPickups() {
    this.disposePickupVisuals();
    if (!this.scene || !TRACK || !Array.isArray(PICKUPS)) return;
    for (const def of PICKUPS) {
      const pos = this._pickupWorldPosition(def);
      const x = pos.x;
      const z = pos.z;
      const group = new THREE.Group();
      group.position.set(x, 1.35, z);

      const ringGeo = new THREE.TorusGeometry(1.15, 0.12, 8, 24);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x00e5ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      const coreGeo = new THREE.OctahedronGeometry(0.48, 0);
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0x8ff7ff, emissive: 0x00d8ff, emissiveIntensity: 1.5, roughness: 0.2, metalness: 0.4,
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      const beamGeo = new THREE.CylinderGeometry(0.14, 0.5, 9, 8, 1, true);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0x00e5ff, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.y = 3.8;
      group.add(ring, core, beam);
      this.scene.add(group);
      this._pickupResources.push(ringGeo, ringMat, coreGeo, coreMat, beamGeo, beamMat);
      this.pickups.set(def.id, {
        id: def.id, x, z, mesh: group, ring, core, beam,
        phase: def.id * 1.7, availableAt: 0, lastGrantAt: 0,
        radius: def.radius || PICKUP_RADIUS,
        respawnMs: def.respawnMs || PICKUP_RESPAWN_MS,
        nitroGain: def.nitroGain || 30,
      });
    }
  }

  disposePickupVisuals() {
    for (const pk of this.pickups.values()) {
      if (pk.mesh) {
        if (pk.mesh.parent) pk.mesh.parent.remove(pk.mesh);
        pk.mesh = null;
      }
    }
    for (const res of this._pickupResources) {
      try { if (res && typeof res.dispose === 'function') res.dispose(); } catch { /* ignore */ }
    }
    this._pickupResources = [];
    this.pickups.clear();
    this._pickupRequestAt.clear();
  }

  resetPickups() {
    for (const pk of this.pickups.values()) {
      pk.availableAt = 0;
      pk.lastGrantAt = 0;
      if (pk.mesh) pk.mesh.visible = true;
    }
    this._pickupRequestAt.clear();
  }

  /** Apply an authoritative/room pickup snapshot (respawnInMs preferred over absolute clocks). */
  syncPickupStates(list) {
    if (!Array.isArray(list)) return;
    const now = Date.now();
    for (const item of list) {
      if (!item) continue;
      const pk = this.pickups.get(Number(item.id));
      if (!pk) continue;
      if (Number.isFinite(Number(item.x))) pk.x = Number(item.x);
      if (Number.isFinite(Number(item.z))) pk.z = Number(item.z);
      if (pk.mesh && (Number.isFinite(Number(item.x)) || Number.isFinite(Number(item.z)))) {
        pk.mesh.position.x = pk.x;
        pk.mesh.position.z = pk.z;
      }
      if (item.respawnInMs != null && Number.isFinite(Number(item.respawnInMs))) {
        pk.availableAt = now + Math.max(0, Number(item.respawnInMs));
      } else if (item.availableAt != null && Number.isFinite(Number(item.availableAt))) {
        pk.availableAt = Number(item.availableAt) > 0 ? Math.min(Number(item.availableAt), now + 600000) : 0;
      } else {
        pk.availableAt = 0;
      }
    }
  }

  /**
   * Apply a pickup claim (solo local claim or server pickup:collected event).
   * Grants nitro only to the collector and at most once per claim window so a
   * broadcast + ack pair cannot double-charge the tank.
   */
  applyPickupCollected(data) {
    if (!data) return;
    const pk = this.pickups.get(Number(data.id));
    const now = Date.now();
    let respawn = Number(data.respawnInMs);
    if (!Number.isFinite(respawn)) {
      respawn = Number.isFinite(Number(data.until)) ? Number(data.until) - now : PICKUP_RESPAWN_MS;
    }
    respawn = Math.max(0, Math.min(600000, Number.isFinite(respawn) ? respawn : PICKUP_RESPAWN_MS));
    if (pk) pk.availableAt = now + respawn;

    const collectorId = data.playerId;
    const localIds = [this.network?.playerId, this.player?.id, 'local'].filter((v) => v != null).map(String);
    const mine = collectorId != null && localIds.includes(String(collectorId));
    if (this.effects && pk) {
      this.effects.emitPickup(pk.x, 1.2, pk.z, mine ? 0x00e5ff : 0x4fd8ff);
    }
    if (!mine) return;
    if (pk && now - (pk.lastGrantAt || 0) < 200) return;
    if (pk) pk.lastGrantAt = now;
    const gain = Math.max(0, Number(data.nitroGain) || (pk && pk.nitroGain) || 30);
    if (this.player) this.nitro = Math.min(this.nitroMax, this.nitro + gain);
    if (settings.sound) sfxPickup();
    if (this.cameraRig && typeof this.cameraRig.addShake === 'function') this.cameraRig.addShake(0.06);
    this.onRaceMessage && this.onRaceMessage(`NITRO +${Math.round(gain)}`, 900);
  }

  _collectPickupSolo(pk, now) {
    const respawn = pk.respawnMs || PICKUP_RESPAWN_MS;
    pk.availableAt = now + respawn;
    this.applyPickupCollected({
      id: pk.id,
      playerId: this.player?.id || 'local',
      respawnInMs: respawn,
      nitroGain: pk.nitroGain || 30,
    });
  }

  _requestPickup(pk, now) {
    const last = this._pickupRequestAt.get(pk.id) || 0;
    if (now - last < 350 || !this.network || typeof this.network.collectPickup !== 'function') return;
    this._pickupRequestAt.set(pk.id, now);
    Promise.resolve(this.network.collectPickup(pk.id)).then((res) => {
      if (res && res.ok) {
        // Duplicate-safe: server usually delivered pickup:collected first.
        this.applyPickupCollected({
          id: res.id != null ? res.id : pk.id,
          playerId: res.playerId,
          respawnInMs: res.respawnInMs != null ? res.respawnInMs : PICKUP_RESPAWN_MS,
          nitroGain: res.nitroGain,
        });
      } else if (res && res.availableInMs != null) {
        pk.availableAt = Date.now() + Math.max(0, Number(res.availableInMs) || 0);
      }
    }).catch(() => {});
  }

  updatePickups(dt, canDrive) {
    if (!this.pickups.size) return;
    const now = Date.now();
    const p = this.player;
    for (const pk of this.pickups.values()) {
      const available = now >= (pk.availableAt || 0);
      if (pk.mesh) {
        pk.mesh.visible = available;
        if (available) {
          pk.mesh.position.y = 1.35 + Math.sin(now * 0.003 + pk.phase) * 0.22;
          if (pk.ring) pk.ring.rotation.z = now * 0.0016 + pk.phase;
          if (pk.core) pk.core.rotation.y = now * 0.0024 + pk.phase;
        }
      }
      if (!available || !canDrive || !this.raceStarted || !p) continue;
      const radius = pk.radius || PICKUP_RADIUS;
      const dx = p.x - pk.x;
      const dz = p.z - pk.z;
      if (dx * dx + dz * dz > radius * radius) continue;
      if (this.mode === 'multiplayer') {
        if (this.network?.isConnected?.()) this._requestPickup(pk, now);
      } else {
        this._collectPickupSolo(pk, now);
      }
    }
  }

  // ----- Remote players (multiplayer) -----
  _remoteAppearance(state) {
    const nested = state && state.appearance && typeof state.appearance === 'object' ? state.appearance : {};
    return normalizeAppearance({
      ...nested,
      color: state.carColor || nested.color,
    }, state.carColor || nested.color || '#2b8cff');
  }

  _createRemoteMesh(state, appearance, upgrades) {
    const mesh = createCarMesh(appearance.color, state.name || 'Racer', {
      vehicleId: state.carId || 'apex',
      ...appearance,
      upgradeLevels: upgrades,
    });
    if (this.scene) this.scene.add(mesh);
    return mesh;
  }

  upsertRemotePlayer(state) {
    if (!state || !state.id) return;
    if (state.id === (this.network?.playerId)) return;
    const appearance = this._remoteAppearance(state);
    const upgrades = normalizeUpgrades(state.upgrades);
    const key = JSON.stringify({ carId: state.carId || 'apex', appearance, upgrades });
    let rp = this.remotePlayers.get(state.id);
    if (!rp) {
      const mesh = this._createRemoteMesh(state, appearance, upgrades);
      rp = {
        id: state.id,
        mesh,
        key,
        target: { x: state.x, z: state.z, heading: state.heading, speed: state.speed || 0 },
        state: { ...state, appearance, upgrades, carColor: appearance.color },
        lastSeen: Date.now(),
      };
      this.remotePlayers.set(state.id, rp);
    } else if (rp.key !== key) {
      disposeCarMesh(rp.mesh);
      rp.mesh = this._createRemoteMesh(state, appearance, upgrades);
      rp.key = key;
      rp.mesh.position.set(rp.state.x || 0, 0, rp.state.z || 0);
    }
    rp.target.x = state.x;
    rp.target.z = state.z;
    rp.target.heading = state.heading;
    rp.target.speed = state.speed || 0;
    rp.target.nitroActive = !!state.nitroActive;
    rp.state = { ...rp.state, ...state, appearance, upgrades, carColor: appearance.color };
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
            if (this.effects) {
              this.effects.emitPickup(this.player.x, 0.5, this.player.z, 0xf2fbff);
              this.effects.emitPickup(this.player.x, 0.5, this.player.z, 0x00e5ff);
            }
          }
        }
        if (me.lap != null) this.player.lap = Math.max(this.player.lap, me.lap);
        this.player.bestLapMs = me.bestLapMs != null ? me.bestLapMs : this.player.bestLapMs;
        if (me.lastLapMs != null) this.player.lastLapMs = me.lastLapMs;
        if (me.lapStartMs != null) this.player.lapStartMs = me.lapStartMs;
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
        sfxVictory();
      } else if (me.finished) {
        sfxFinish();
      }
    }
    if (countStats && !this._raceCounted) {
      localStats.races = (localStats.races || 0) + 1;
      this._raceCounted = true;
    }
    if ((this.peakSpeedKmh || 0) > (localStats.topSpeedKmh || 0)) {
      localStats.topSpeedKmh = this.peakSpeedKmh;
    }
    saveLocalStats();

    this.onRaceFinished && this.onRaceFinished({
      mode: this.mode,
      standings,
      localPlayerId: myId,
      roomCode: payload?.roomCode,
      peakSpeedKmh: this.peakSpeedKmh || 0,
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
      currentLapMs: this.raceStarted ? Math.max(0, Date.now() - (p.lapStartMs || this.raceStartAt || Date.now())) : 0,
      bestLapMs: p.bestLapMs,
      lastLapMs: p.lastLapMs,
      nitro: this.nitro,
      nitroMax: this.nitroMax,
      nitroActive: !!p.nitroActive,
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
      wrongWay: !!this._wrongWay,
      progressPct: TRACK && TRACK.totalLength ? Math.max(0, Math.min(100, Math.round((p.progress / TRACK.totalLength) * 100))) : 0,
      peakSpeedKmh: this.peakSpeedKmh || 0,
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
      _progress: this.player.progress || 0,
    }];
    if (this.mode === 'ai_race') {
      for (const ai of this.aiRacers) {
        list.push({
          id: ai.id, name: ai.name, position: 0, lap: ai.state.lap,
          totalLaps: this.totalLaps, finished: ai.state.finished,
          finishTimeMs: ai.state.finishTimeMs || 0,
          color: ai.state.carColor, isMe: false, _progress: ai.state.progress || 0,
        });
      }
      list.sort((a, b) => {
        if (a.finished && b.finished) return (a.finishTimeMs || 0) - (b.finishTimeMs || 0);
        if (a.finished) return -1;
        if (b.finished) return 1;
        if (b.lap !== a.lap) return b.lap - a.lap;
        return (b._progress || 0) - (a._progress || 0);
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
      mass: this.vehicle?.mass || getVehicle(p.carId)?.mass || 1200,
    });
  }

  // ----- Public helpers -----
  getPlayerState() { return this.player; }

  snapCamera() {
    this.cameraRig?.snap();
  }

  /** Reset player car cleanly onto the nearest track centerline point (solo modes). */
  resetToTrack() {
    if (!this.player || !TRACK || this.mode === 'multiplayer') return false;
    const p = this.player;
    const info = getTrackProgress(p.x, p.z);
    if (info && info.nearestPoint) {
      p.x = info.nearestPoint.x;
      p.z = info.nearestPoint.z;
      p.heading = info.heading;
    }
    p.speed = 0;
    p.latVel = 0;
    p.yawRate = 0;
    p.steerAngle = 0;
    this._wrongWay = false;
    if (this.playerCar) {
      this.playerCar.position.set(p.x, 0, p.z);
      this.playerCar.rotation.y = p.heading;
      this.playerCar.rotation.x = 0;
      this.playerCar.rotation.z = 0;
    }
    this.snapCamera();
    this.onRaceMessage && this.onRaceMessage('CAR RESET TO TRACK', 900);
    return true;
  }

  resetToStart() {
    this.cancelCountdown();
    this.resetRaceCommon();
    this._prevProgress = null;
    this._raceCounted = false;
  }

  dispose() {
    this.stop();
    window.removeEventListener('resize', this._resize);
    window.removeEventListener('orientationchange', this._resize);
    window.removeEventListener('pageshow', this._onPageShow);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    if (this._resizeObserver) { this._resizeObserver.disconnect(); this._resizeObserver = null; }
    if (window.visualViewport && typeof window.visualViewport.removeEventListener === 'function') {
      window.visualViewport.removeEventListener('resize', this._resize);
    }
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange']) {
      document.removeEventListener(ev, this._resize);
    }
    if (this.canvas) this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
    if (this.canvas) this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    this.clearRemotePlayers();
    this.clearAIRacers();
    this.disposePickupVisuals();
    if (this.effects) this.effects.dispose();
    if (this.planarReflector) { this.planarReflector.dispose(); this.planarReflector = null; }
    if (this.volumetricFog) { this.volumetricFog.dispose(); this.volumetricFog = null; }
    if (this.colorGrading) { this.colorGrading.dispose(); this.colorGrading = null; }
    if (this.hdri) { this.hdri.dispose(); this.hdri = null; }
    if (this.playerCar) disposeCarMesh(this.playerCar);
    if (this.trackGroup) { this.scene?.remove(this.trackGroup); disposeWorld(this.trackGroup); }
    if (this.renderer) this.renderer.dispose();
    this.playerCar = null;
    this.trackGroup = null;
    this.camera = null;
    this.scene = null;
    this.renderer = null;
  }
}
