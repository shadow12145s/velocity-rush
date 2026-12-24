/**
 * VELOCITY RUSH 4.0 regression tests:
 *  - 10 vehicles / 6 classes / appearance decals / real upgrades
 *  - responsive dashboard & bottom navigation HTML contract
 *  - standard gamepad input translation
 *  - physics nitro recovery, drift intensity, anti-stuck and mass collisions
 *  - live current-lap timing, authoritative standings & pickup single-collector
 *  - server health/RAM probe and socket resource protection
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { io: Client } = require('socket.io-client');
const CONFIG = require('../shared/config');

const ROOT = path.join(__dirname, '..');
const PORT = 3900 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-v4-test-'));
const CLIENT_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-v4-client-'));
let serverProc = null;
let serverLog = '';
let clientMods = {};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sockets = new Set();

function once(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { socket.off(event, h); reject(new Error(`Timed out waiting for ${event}`)); }, timeoutMs);
    function h(data) { clearTimeout(t); socket.off(event, h); resolve(data); }
    socket.on(event, h);
  });
}

function emit(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out waiting for ack of ${event}`)), timeoutMs);
    socket.emit(event, payload, (res) => { clearTimeout(t); resolve(res); });
  });
}

async function connectClient() {
  const socket = Client(BASE, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 4000 });
  sockets.add(socket);
  await once(socket, 'connect');
  return socket;
}

before(async () => {
  // Mirror the browser ESM loader into Node for pure logic modules.
  globalThis.VR_CONFIG = CONFIG;
  const SRC_JS = path.join(ROOT, 'public', 'js');
  fs.copyFileSync(path.join(ROOT, 'public', 'vendor', 'three.module.js'), path.join(CLIENT_TMP, 'three.module.mjs'));
  for (const file of fs.readdirSync(SRC_JS).filter(f => f.endsWith('.js'))) {
    const name = file.slice(0, -3);
    let src = fs.readFileSync(path.join(SRC_JS, file), 'utf8');
    src = src.replace(/from\s+'\/vendor\/three\.module\.js'/g, "from './three.module.mjs'");
    src = src.replace(/from\s+'\.\/([a-zA-Z0-9_]+)\.js'/g, "from './$1.mjs'");
    fs.writeFileSync(path.join(CLIENT_TMP, `${name}.mjs`), src);
  }
  const load = (name) => import(pathToFileURL(path.join(CLIENT_TMP, `${name}.mjs`)).href);
  clientMods = {
    config: await load('config'),
    physics: await load('physics'),
    gamepad: await load('gamepad'),
    lap: await load('lap'),
    audio: await load('audio'),
    state: await load('state'),
  };
  clientMods.state.settings.sound = false;

  serverProc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), VR_DB_PATH: path.join(DB_DIR, 'test.db'), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', d => { serverLog += d.toString(); });
  serverProc.stderr.on('data', d => { serverLog += d.toString(); });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* starting */ }
    if (Date.now() - start > 8000) throw new Error(`Server did not start:\n${serverLog}`);
    await sleep(60);
  }
});

after(async () => {
  for (const s of sockets) { try { s.disconnect(); } catch { /* ignore */ } }
  sockets.clear();
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
    await sleep(150);
    if (!serverProc.killed) serverProc.kill('SIGKILL');
  }
  for (const dir of [DB_DIR, CLIENT_TMP]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

/* ---------- 1. 4.0 shared configuration & customization ---------- */

test('4.0 config: 10 vehicles in 6 classes, decals, 6 upgrades and audio profiles', () => {
  assert.equal(CONFIG.version, '4.0.0');
  assert.equal(CONFIG.VEHICLE_LIST.length, 10);
  const categories = new Set(CONFIG.VEHICLE_LIST.map(v => v.category));
  assert.deepEqual([...categories].sort(), ['Drift', 'Hypercar', 'Muscle', 'Racing', 'Sports', 'Supercar'].sort());
  assert.deepEqual(CONFIG.VEHICLE_CATEGORIES, ['All', 'Sports', 'Supercar', 'Hypercar', 'Muscle', 'Drift', 'Racing']);
  assert.ok(CONFIG.GARAGE_OPTIONS.decals.some(d => d.id === 'flame'));
  assert.equal(clientMods.config.DEFAULT_APPEARANCE.decal, 'none');

  const appearance = clientMods.config.normalizeAppearance({
    color: '#ff2bd6', finish: 'chrome', stripeStyle: 'center', decal: 'flame',
    wheelStyle: 'turbine', spoilerStyle: 'wing', windowTint: 'limo',
    underglowColor: '#3dff8b', rimColor: '#ffd23b', headlightColor: '#ffffff',
    taillightColor: '#ff7b2e',
  }, '#00e5ff');
  assert.equal(appearance.decal, 'flame');
  assert.equal(appearance.color, '#ff2bd6');
  assert.equal(clientMods.config.normalizeAppearance({ decal: 'invalid' }).decal, 'none');

  const maxUp = Object.fromEntries(CONFIG.UPGRADE_KEYS.map(k => [k, 5]));
  const base = clientMods.config.getUpgradedVehicle('nova', null);
  const tuned = clientMods.config.getUpgradedVehicle('nova', maxUp);
  assert.equal(base.id, 'nova');
  assert.ok(tuned.topSpeed > base.topSpeed && tuned.accel > base.accel && tuned.grip > base.grip);
  assert.ok(tuned.nitroMax > base.nitroMax && tuned.nitroDrain < base.nitroDrain);
  assert.ok(tuned.brakeDecel > base.brakeDecel);
  for (const v of CONFIG.VEHICLE_LIST) {
    assert.ok(clientMods.config.getUpgradedVehicle(v.id, maxUp).topSpeed > v.topSpeed, `${v.id} upgrades`);
  }

  const profiles = clientMods.audio.getEngineProfileIds();
  for (const v of CONFIG.VEHICLE_LIST) {
    assert.ok(profiles.includes(v.id), `audio engine profile for ${v.id}`);
  }
});

/* ---------- 2. UI contract: real dashboard navigation & no dead controls ---------- */

test('4.0 UI: bottom navigation, quick tiles, collection, graphics and decals are wired', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');

  const screenIds = new Set([...html.matchAll(/<section id="(screen-[^"]+)"/g)].map(m => m[1]));
  assert.ok(screenIds.has('screen-collection') && screenIds.has('screen-graphics'));
  assert.ok(screenIds.size >= 10);

  const navTargets = [...html.matchAll(/class="bottom-nav-item[^"]*"[^>]*data-screen="([^"]+)"/g)].map(m => m[1]);
  assert.ok(navTargets.length >= 6, 'bottom navigation has real items');
  assert.ok(navTargets.every(id => screenIds.has(id)), 'every bottom nav item routes to an existing screen');

  const quickTargets = [...html.matchAll(/class="quick-tile"[^>]*data-screen="([^"]+)"/g)].map(m => m[1]);
  assert.ok(quickTargets.length >= 6);
  assert.ok(quickTargets.every(id => screenIds.has(id)), 'every quick tile routes to an existing screen');

  for (const id of ['hud-cur-lap', 'decal-options', 'garage-categories', 'collection-grid', 'collection-categories', 'graphics-presets', 'graphics-envs', 'btn-save-graphics']) {
    assert.ok(html.includes(`id="${id}"`), `missing UI element #${id}`);
  }
  assert.ok(html.includes('VELOCITY RUSH 5.1') && !html.includes('VELOCITY RUSH 3.0'));
  assert.ok(css.includes('.bottom-nav') && css.includes('backdrop-filter'), 'responsive bottom nav + glassmorphism CSS');
  assert.ok(js.includes('bottom-nav-item[data-screen]') && js.includes('setupGamepad'), 'navigation & gamepad wired');
});

/* ---------- 3. Gamepad translation ---------- */

test('4.0 gamepad: standard buttons/axes map to driving inputs and edge actions', () => {
  const { readGamepadInput, gamepadEdgeEvents } = clientMods.gamepad;
  assert.equal(readGamepadInput(null), null);
  const gp = (axes, pressedIdx) => ({
    axes,
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressedIdx.includes(i), value: pressedIdx.includes(i) ? 1 : 0 })),
  });
  const idle = readGamepadInput(gp([0, 0], []));
  assert.deepEqual(idle.inputs, { up: false, down: false, left: false, right: false, brake: false, nitro: false });

  const driving = readGamepadInput(gp([-0.6, 0], [7, 2, 3, 9]));
  assert.equal(driving.inputs.up, true);
  assert.equal(driving.inputs.left, true);
  assert.equal(driving.inputs.nitro, true);
  assert.equal(driving.inputs.brake, true);
  assert.equal(driving.edges.pause, true);
  assert.deepEqual(gamepadEdgeEvents(driving.edges, idle.edges), {
    pause: true, camera: false, zoomIn: false, zoomOut: false,
  });
  assert.deepEqual(gamepadEdgeEvents(driving.edges, driving.edges), {
    pause: false, camera: false, zoomIn: false, zoomOut: false,
  });
});

/* ---------- 4. Physics 4.0 ---------- */

test('4.0 physics: drift intensity, nitro trickle recharge, mass-aware collisions and anti-stuck', () => {
  const { VehiclePhysics } = clientMods.physics;
  const track = {
    roadWidth: 26,
    checkpoints: [],
    totalLength: 10000,
    points: [],
  };
  const trackProgress = (x, z) => ({
    progress: ((Math.atan2(z, x) / (Math.PI * 2)) + 1) % 1 * 10000,
    distanceToCenter: Math.abs(Math.hypot(x, z) - 100),
    nearestPoint: { x: Math.cos(Math.atan2(z, x)) * 100, z: Math.sin(Math.atan2(z, x)) * 100 },
    heading: Math.atan2(z, x) + Math.PI / 2,
  });
  const phys = new VehiclePhysics('driftx');
  const p = {
    x: 100, z: 0, heading: 0, speed: 25, latVel: 0, yawRate: 0,
    steerAngle: 0, weightTransfer: 0, suspensionPitch: 0, bodyRoll: 0,
    driftScore: 0, driftCombo: 1, driftBank: 0, driftAngle: 0,
    ...VehiclePhysics.initialDynamicState(),
  };
  const ctx = { nitro: 100, nitroMax: 100, nitroCooldown: 0, wallHitCooldown: 0, carHitCooldown: 0, track, trackProgress };
  // Handbrake drift produces a screech intensity for audio.
  let ev = phys.update(p, 1 / 60, { up: true, left: true, brake: true }, ctx);
  assert.ok(ev.driftIntensity > 0.2, 'handbrake drift emits screech intensity');

  // Empty the nitro tank, then hold nitro: cooldown blocks boost, then trickle recharge.
  ctx.nitro = 6;
  let emptied = false;
  for (let i = 0; i < 60; i++) {
    phys.update(p, 1 / 60, { up: true, nitro: true }, ctx);
    if (ctx.nitroCooldown > 0) { emptied = true; break; }
  }
  assert.ok(emptied, 'empty tank triggers cooldown');
  let peakNitro = ctx.nitro;
  for (let i = 0; i < 90; i++) {
    phys.update(p, 1 / 60, { up: true, nitro: true }, ctx);
    peakNitro = Math.max(peakNitro, ctx.nitro);
  }
  assert.ok(peakNitro > 2, 'nitro trickle-recharges after cooldown even while held');

  // Heavier own car wins a car-to-car push against a lighter opponent.
  const heavy = new VehiclePhysics('titan');
  const q = { ...p, x: 100, z: 0, heading: 0, speed: 10, latVel: 0 };
  const heavyCtx = { nitro: 100, nitroMax: 100, nitroCooldown: 0, track, trackProgress,
    remoteCars: new Map([['light', { id: 'light', state: { x: 101, z: 0, speed: 10, mass: 1020 } }]]) };
  heavy.update(q, 1 / 60, {}, heavyCtx);
  assert.ok(q.x < 100, 'local car pushed back from opponent');

  // Anti-stuck: a car wedged against a barrier with throttle held for >1.2 s
  // and negligible displacement is nudged back toward the track heading.
  const stuck = {
    ...p, x: 112, z: 0, heading: -1.5, speed: 0.5, latVel: 0,
    _stuckTimer: 1.19, _stuckAnchor: { x: 112, z: 0 },
  };
  ev = phys.update(stuck, 1 / 60, { up: true }, { nitro: 100, nitroMax: 100, nitroCooldown: 0, track, trackProgress });
  assert.equal(ev.recovered, true, 'anti-stuck recovery nudges a pinned car back to the racing line');
  assert.ok(stuck.heading > -1.5, 'heading rotates toward track tangent');
  assert.equal(stuck._stuckTimer, 0);
});

/* ---------- 5. Lap timing ---------- */

test('4.0 lap: forward-only checkpoints and current lap timing metadata', () => {
  const { checkLapCrossing } = clientMods.lap;
  const track = { totalLength: 1000, checkpoints: [{ id: 1, dist: 250 }, { id: 2, dist: 500 }, { id: 3, dist: 750 }] };
  const p = { lap: 0, nextCheckpoint: 1, checkpointsHit: 0, lapStartMs: null, finished: false, bestLapMs: null, lastLapMs: null };
  const raceStartAt = Date.now() - 2000;
  checkLapCrossing(p, 0, track, { prevProgress: 0, totalLaps: 3, raceStartAt });
  let ev = checkLapCrossing(p, 300, track, { prevProgress: 0, totalLaps: 3, raceStartAt });
  assert.equal(ev.checkpoint, true);
  // Reverse crossing must not credit a lap.
  const snap = { ...p };
  ev = checkLapCrossing(p, 990, track, { prevProgress: 100, totalLaps: 3, raceStartAt });
  assert.equal(ev.lap, 0);
  assert.deepEqual({ ...p }, snap);
  // Complete ordered checkpoints and cross finish forward.
  checkLapCrossing(p, 520, track, { prevProgress: 300, totalLaps: 3, raceStartAt });
  checkLapCrossing(p, 770, track, { prevProgress: 520, totalLaps: 3, raceStartAt });
  ev = checkLapCrossing(p, 10, track, { prevProgress: 770, totalLaps: 3, raceStartAt });
  assert.equal(ev.startLap1, true);
  assert.equal(p.lap, 1);
  assert.ok(p.lapStartMs != null && p.lapStartMs >= raceStartAt);
});

/* ---------- 6. Multiplayer 4.0 & server resource safety ---------- */

test('4.0 server: health probe, 10-car appearance sync, authoritative pickups and rate limits', async () => {
  const health = await (await fetch(`${BASE}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, '4.0.0');
  assert.equal(typeof health.rssMB, 'number');
  assert.equal(typeof health.heapUsedMB, 'number');
  assert.ok(health.connectedSockets >= 0);

  const a = await connectClient();
  const b = await connectClient();

  const roomStateA = once(a, 'room:state');
  const created = await emit(a, 'room:create', {
    playerName: 'Nova Driver', playerId: 'v4_nova', carId: 'nova',
    appearance: { color: '#00f5d4', decal: 'flame', finish: 'chrome', windowTint: 'limo' },
    upgrades: { engine: 5, nitro: 4 },
  });
  assert.equal(created.ok, true);
  const state = await roomStateA;
  const me = state.players.find(p => p.id === 'v4_nova');
  assert.equal(me.carId, 'nova');
  assert.equal(me.appearance.decal, 'flame');
  assert.equal(me.appearance.finish, 'chrome');
  assert.equal(me.upgrades.engine, 5);

  const roomStateB = once(b, 'room:state');
  const joined = await emit(b, 'room:join', {
    code: created.room.code, playerName: 'Titan Driver', playerId: 'v4_titan',
    carId: 'nomad', appearance: { color: '#ff7b2e', decal: 'chevron' },
  });
  assert.equal(joined.ok, true);
  const state2 = await roomStateB;
  assert.ok(state2.players.some(p => p.id === 'v4_titan' && p.appearance.decal === 'chevron'));

  const goA = once(a, 'race:go');
  const goB = once(b, 'race:go');
  await emit(a, 'room:start', {});
  const go = await goA;
  await goB;
  assert.ok(go);

  // Both racers drive along the track to the same nitro pad and claim it:
  // exactly one collector wins, thanks to server-authoritative position checks.
  const { TRACK, getPointAtProgress } = require('../server/track');
  const def = CONFIG.PICKUPS[0];
  const claimId = def.id;
  const target = def.fraction * TRACK.totalLength;
  const endPt = getPointAtProgress(target);
  const hx = Math.sin(endPt.heading), hz = Math.cos(endPt.heading);
  const x = endPt.x - hz * (def.side || 0);
  const z = endPt.z + hx * (def.side || 0);
  const steps = Math.ceil(target / 6);

  async function driveToPad(socket, mass) {
    for (let i = 1; i <= steps; i++) {
      const progress = Math.min(target, i * 6);
      const pt = getPointAtProgress(progress);
      const t = progress / target;
      socket.emit('player:update', {
        x: pt.x - hz * (def.side || 0) * t,
        z: pt.z + hx * (def.side || 0) * t,
        heading: pt.heading, speed: 30, nitroActive: false, mass, driftScore: 0,
      });
      await sleep(45);
    }
  }
  await Promise.all([driveToPad(a, 1130), driveToPad(b, 1660)]);

  const collectedA = once(a, 'pickup:collected');
  const [r1, r2] = await Promise.all([
    emit(a, 'pickup:collect', { id: claimId }),
    emit(b, 'pickup:collect', { id: claimId }),
  ]);
  assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1, `single authoritative pickup collector: ${JSON.stringify([r1, r2])}`);
  const collected = await collectedA;
  assert.equal(collected.id, claimId);
  assert.ok(collected.playerId === 'v4_nova' || collected.playerId === 'v4_titan');

  // Movement broadcast carries mass and lapStartMs for 4.0 HUD/collisions.
  const stateEvent = once(a, 'player:state');
  b.emit('player:update', { x, z, heading: 0, speed: 20, nitroActive: false, mass: 1660, driftScore: 0 });
  const relayed = await stateEvent;
  assert.equal(relayed.mass, 1660);
  assert.ok(relayed.lapStartMs !== undefined);

  // Room event rate limiting prevents socket spam from exhausting server memory.
  let limited = false;
  for (let i = 0; i < 36; i++) {
    const res = await emit(b, 'room:ready', { ready: i % 2 === 0 });
    if (!res.ok && /Too many requests/.test(res.error)) { limited = true; break; }
  }
  assert.equal(limited, true, 'room mutation rate limit engages');
});
