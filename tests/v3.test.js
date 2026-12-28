/**
 * VELOCITY RUSH 3.0 tests: shared config, quick match, 4-player rooms,
 * vehicle/environment metadata, drift anti-farm rate limit and persistent
 * XP / player stats.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: Client } = require('socket.io-client');
const CONFIG = require('../shared/config');

const PORT = 3800 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-v3-test-'));
let serverProc = null;
let serverLog = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs, label) {
  const start = Date.now();
  for (;;) {
    let ok = false;
    try { ok = !!fn(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(40);
  }
}

function once(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { socket.off(event, h); reject(new Error(`Timed out waiting for event ${event}`)); }, timeoutMs);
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

const sockets = new Set();
const clients = [];

async function connectClient(name = 'client') {
  const socket = Client(BASE, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 4000 });
  const tr = { name, socket, room: null, roomList: [], go: null, standings: null };
  socket.on('room:state', (room) => { tr.room = room; });
  socket.on('room:list', (rooms) => { tr.roomList = rooms; });
  socket.on('race:go', (p) => { tr.go = p; });
  socket.on('race:standings', (p) => { tr.standings = p.standings; });
  sockets.add(socket);
  clients.push(tr);
  await once(socket, 'connect');
  return tr;
}

function disconnectAll() {
  for (const s of sockets) { try { s.disconnect(); } catch { /* ignore */ } }
  sockets.clear();
}

/* ---------- 1. Shared configuration ---------- */

test('config: 10 distinct vehicles, 5 environments, 4 cameras and all game modes', () => {
  const vehicles = Object.values(CONFIG.VEHICLES);
  assert.equal(vehicles.length, 10);
  assert.equal(CONFIG.VEHICLE_LIST.length, 10);
  // Every vehicle exposes a full stat profile and handling signature.
  const signatures = new Set();
  for (const v of vehicles) {
    assert.ok(v.id && v.name && v.subtitle);
    assert.match(v.defaultColor, /^#[0-9a-f]{6}$/i);
    for (const stat of ['speed', 'acceleration', 'handling', 'nitro']) {
      assert.ok(typeof v.stats[stat] === 'number' && v.stats[stat] >= 0 && v.stats[stat] <= 100, `${v.id}.${stat}`);
    }
    for (const key of ['topSpeed', 'accel', 'grip', 'nitroBoost', 'driftFactor']) {
      assert.ok(typeof v[key] === 'number' && v[key] > 0, `${v.id}.${key}`);
    }
    signatures.add(`${v.topSpeed}|${v.accel}|${v.grip}|${v.nitroBoost}|${v.driftFactor}`);
  }
  assert.equal(signatures.size, 10, 'each vehicle must have distinct handling values');

  assert.equal(Object.keys(CONFIG.ENVIRONMENTS).length, 5);
  assert.equal(CONFIG.ENVIRONMENT_LIST.length, 5);
  for (const env of Object.values(CONFIG.ENVIRONMENTS)) {
    assert.ok(env.id && env.name && env.tagline && env.scenery && env.palette);
    assert.ok(typeof env.palette.fog === 'number' && typeof env.palette.road === 'number');
    assert.ok(typeof env.wetness === 'number' && typeof env.fogFarScale === 'number');
    assert.ok(CONFIG.ENVIRONMENTS[env.id] === env);
  }

  assert.deepEqual(CONFIG.CAMERA_MODES, ['3d', 'fpv', 'hood', '2d']);
  for (const m of ['single', 'multiplayer', 'private', 'time_trial', 'drift', 'practice', 'ai_race']) {
    assert.ok(CONFIG.MODES[m], `mode ${m} exists`);
  }
  assert.equal(CONFIG.MODES.practice.laps, 99);
  assert.equal(CONFIG.MODES.drift.laps, 3);
  assert.equal(CONFIG.MAX_PLAYERS, 4);
  assert.equal(CONFIG.DRIFT_DURATION_MS, 90000);
});

test('config: XP and level curve is monotonic and rewards mode/position/drift', () => {
  assert.equal(CONFIG.levelForXp(0), 1);
  assert.equal(CONFIG.levelForXp(119), 1);
  assert.equal(CONFIG.levelForXp(120), 2);
  assert.equal(CONFIG.levelForXp(-5), 1);
  let prev = -1;
  for (let xp = 0; xp <= 20000; xp += 500) {
    const lvl = CONFIG.levelForXp(xp);
    assert.ok(lvl >= prev, 'level never decreases');
    prev = lvl;
  }
  const p1 = CONFIG.xpForResult({ position: 1, finished: true, lapsCompleted: 3, mode: 'single' });
  const p4 = CONFIG.xpForResult({ position: 4, finished: true, lapsCompleted: 3, mode: 'single' });
  assert.ok(p1 > p4, 'winning pays more than last place');
  const tt = CONFIG.xpForResult({ position: 1, finished: true, lapsCompleted: 3, mode: 'time_trial' });
  assert.equal(tt, p1 + 40);
  const ai = CONFIG.xpForResult({ position: 2, finished: true, lapsCompleted: 3, mode: 'ai_race' });
  assert.ok(ai > CONFIG.xpForResult({ position: 2, finished: true, lapsCompleted: 3, mode: 'single' }));
  const driftA = CONFIG.xpForResult({ position: 1, finished: false, lapsCompleted: 0, driftScore: 1000, mode: 'drift' });
  const driftB = CONFIG.xpForResult({ position: 1, finished: false, lapsCompleted: 0, driftScore: 5000, mode: 'drift' });
  assert.ok(driftB > driftA, 'more drift score gives more XP');
  assert.equal(driftB - driftA, 40, 'drift XP scales at 1 XP per 100 drift points');
  const driftCap1 = CONFIG.xpForResult({ position: 1, finished: false, lapsCompleted: 0, driftScore: 20000, mode: 'drift' });
  const driftCap2 = CONFIG.xpForResult({ position: 1, finished: false, lapsCompleted: 0, driftScore: 90000, mode: 'drift' });
  assert.equal(driftCap1, driftCap2, 'drift XP bonus caps');
  assert.equal(driftCap1 - CONFIG.xpForResult({ position: 1, finished: false, lapsCompleted: 0, driftScore: 0, mode: 'drift' }), 150);
  const dnf = CONFIG.xpForResult({ position: 4, finished: false, lapsCompleted: 2, mode: 'single' });
  assert.ok(dnf > 0, 'partial race still grants XP');
});

/* ---------- Server lifecycle ---------- */

before(async () => {
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), VR_DB_PATH: path.join(DB_DIR, 'v3.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { serverLog += d.toString(); });
  serverProc.stderr.on('data', (d) => { serverLog += d.toString(); });
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/leaderboard`);
      if (res.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`Server did not start.\n${serverLog}`);
    await sleep(80);
  }
});

after(async () => {
  disconnectAll();
  if (serverProc) {
    serverProc.kill('SIGTERM');
    await sleep(150);
  }
  try { fs.rmSync(DB_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

/* ---------- 2. Persistent XP / stats / leaderboard ---------- */

test('solo results persist XP, level, drift totals and vehicle/environment metadata', async () => {
  const cfgRes = await fetch(`${BASE}/api/config`);
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.MAX_PLAYERS, 4);
  assert.deepEqual(cfg.CAMERA_MODES, CONFIG.CAMERA_MODES);
  assert.equal(Object.keys(cfg.VEHICLES).length, 10);

  const playerId = 'v3_drift_player';
  const payload = {
    name: 'Drift King', playerId, totalTimeMs: 33000, bestLapMs: 31000, lapsCompleted: 1,
    mode: 'drift', carColor: '#00e5ff', carId: 'vortex', environment: 'digital_circuit', driftScore: 12000,
  };
  const res = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const expectedXp = CONFIG.xpForResult({
    position: 1, finished: true, lapsCompleted: 1, driftScore: 12000, mode: 'drift',
  });
  assert.equal(body.stats.xp, expectedXp);
  assert.equal(body.stats.level, CONFIG.levelForXp(expectedXp));
  assert.equal(body.stats.races, 1);
  assert.equal(body.stats.wins, 1);
  assert.equal(body.stats.podiums, 1);
  assert.equal(body.stats.total_drift_score, 12000);
  assert.equal(body.stats.best_lap_ms, 31000);
  assert.equal(body.stats.car_id, 'vortex');
  assert.equal(body.stats.car_color, '#00e5ff');
  assert.equal(body.stats.environment, 'digital_circuit');

  // Leaderboard XP ranking and recent result include the new metadata.
  assert.equal(body.leaderboard.xpTop[0].player_id, playerId);
  assert.equal(body.leaderboard.xpTop[0].xp, expectedXp);
  assert.equal(body.leaderboard.xpTop[0].level, CONFIG.levelForXp(expectedXp));
  assert.equal(body.leaderboard.recent[0].mode, 'drift');

  // Leaderboard API and stats API agree.
  const statsRes = await fetch(`${BASE}/api/stats?playerId=${playerId}&name=Drift%20King`);
  const statsBody = await statsRes.json();
  assert.equal(statsBody.stats.xp, expectedXp);
  assert.equal(statsBody.stats.car_id, 'vortex');

  // A second, slower race accumulates XP and stats without losing records.
  const second = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Drift King', playerId, totalTimeMs: 60000, bestLapMs: 41000, lapsCompleted: 2,
      mode: 'time_trial', carColor: '#ff2bd6', carId: 'titan', environment: 'mountain_tech', driftScore: 0, position: 1,
    }),
  });
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  const xp2 = CONFIG.xpForResult({ position: 1, finished: true, lapsCompleted: 2, driftScore: 0, mode: 'time_trial' });
  assert.equal(secondBody.stats.xp, expectedXp + xp2);
  assert.equal(secondBody.stats.level, CONFIG.levelForXp(expectedXp + xp2));
  assert.equal(secondBody.stats.races, 2);
  assert.equal(secondBody.stats.wins, 2);
  assert.equal(secondBody.stats.total_drift_score, 12000, 'drift totals sum');
  assert.equal(secondBody.stats.best_lap_ms, 31000, 'best lap keeps the minimum');
  assert.equal(secondBody.stats.best_total_ms, 33000, 'best race keeps the minimum');
  assert.equal(secondBody.stats.car_id, 'titan', 'latest vehicle is recorded');
  assert.equal(secondBody.leaderboard.xpTop[0].xp, expectedXp + xp2);

  // Invalid/unknown metadata is sanitised, never stored raw.
  const odd = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Odd', playerId: 'v3_odd_player', totalTimeMs: 62000, lapsCompleted: 3, mode: 'ai_race',
      opponents: 3, position: 2, carId: '<script>', environment: 'nowhere', carColor: 'red', driftScore: 999999999,
    }),
  });
  assert.equal(odd.status, 200);
  const oddBody = await odd.json();
  assert.equal(oddBody.stats.car_id, 'apex');
  assert.equal(oddBody.stats.car_color, '#00e5ff');
  assert.equal(oddBody.stats.environment, 'neon_city');
  assert.equal(oddBody.stats.total_drift_score, 500000, 'drift score clamped to sane maximum');
  const oddXp = CONFIG.xpForResult({ position: 2, finished: true, lapsCompleted: 3, driftScore: 500000, mode: 'ai_race' });
  assert.equal(oddBody.stats.xp, oddXp);
  // AI race position 2 counts as a podium, not a win.
  assert.equal(oddBody.stats.podiums, 1);
  assert.equal(oddBody.stats.wins, 0);
});

/* ---------- 3. Quick match, 4-player rooms, room metadata, drift anti-farm ---------- */

test('quick match fills public 4-player rooms, then opens a fresh room; rooms carry vehicle/environment metadata', async () => {
  const suffix = Date.now().toString(36);
  const A = await connectClient('A');
  const B = await connectClient('B');
  const C = await connectClient('C');
  const D = await connectClient('D');
  const E = await connectClient('E');
  const id = (k) => `qm_${k}_${suffix}`;

  // A creates a public room with maxPlayers 9 (clamped to 4) and full metadata.
  const created = await emit(A.socket, 'room:create', {
    playerName: 'Quick Host', playerId: id('a'), roomName: 'Quick Public', isPrivate: false,
    mode: 'multiplayer', totalLaps: 1, maxPlayers: 9, environment: 'digital_circuit',
    carColor: '#00e5ff', carId: 'vortex',
  });
  assert.equal(created.ok, true, `create failed: ${created.error}`);
  const code = created.room.code;
  assert.equal(created.room.maxPlayers, 4, 'max players is capped at 4');
  assert.equal(created.room.environment, 'digital_circuit');
  const host = created.room.players.find((p) => p.id === id('a'));
  assert.equal(host.carId, 'vortex');

  // Unknown car ids fall back to apex on join.
  const j1 = await emit(B.socket, 'room:join', {
    code, playerId: id('b'), playerName: 'Quick B', carColor: '#ff2bd6', carId: 'not_a_car',
  });
  assert.equal(j1.ok, true);
  assert.equal(j1.room.players.find((p) => p.id === id('b')).carId, 'apex');

  // B quick-matches: joins the open public room.
  const qC = await emit(C.socket, 'room:quick-match', {
    playerName: 'Quick C', playerId: id('c'), carColor: '#2b8cff', carId: 'phantom', totalLaps: 1, maxPlayers: 4,
  });
  assert.equal(qC.ok, true);
  assert.equal(qC.matched, true, 'quick match should join the existing public lobby');
  assert.equal(qC.room.code, code);
  assert.equal(qC.room.playerCount, 3);
  assert.equal(qC.room.players.find((p) => p.id === id('c')).carId, 'phantom');

  // D fills the 4th slot.
  const qD = await emit(D.socket, 'room:quick-match', {
    playerName: 'Quick D', playerId: id('d'), carColor: '#ffb02e', carId: 'pulse', totalLaps: 1, maxPlayers: 4,
  });
  assert.equal(qD.ok, true);
  assert.equal(qD.matched, true);
  assert.equal(qD.room.code, code);
  assert.equal(qD.room.playerCount, 4);

  // A fifth direct join is rejected (room is full); a fifth quick-match opens a new room.
  const full = await emit(E.socket, 'room:join', { code, playerId: id('e'), playerName: 'Quick E' });
  assert.equal(full.ok, false);
  assert.match(full.error, /full/i);
  const qE = await emit(E.socket, 'room:quick-match', {
    playerName: 'Quick E', playerId: id('e'), carColor: '#a86bff', carId: 'titan', totalLaps: 1, maxPlayers: 4,
  });
  assert.equal(qE.ok, true);
  assert.equal(qE.matched, false, 'full room must not be matched');
  assert.notEqual(qE.room.code, code);
  assert.equal(qE.room.playerCount, 1);
  assert.equal(qE.room.isPrivate, false);
  assert.equal(qE.room.players[0].carId, 'titan');

  // Ready up all four players in the original room and verify race:go metadata.
  const goA = once(A.socket, 'race:go', 8000);
  const goC = once(C.socket, 'race:go', 8000);
  for (const [tr, key] of [[A, 'a'], [B, 'b'], [C, 'c'], [D, 'd']]) {
    const res = await emit(tr.socket, 'room:ready', { ready: true });
    assert.equal(res.ok, true, `ready failed for ${key}: ${res.error}`);
  }
  const [goAPayload, goCPayload] = await Promise.all([goA, goC]);
  assert.equal(goAPayload.totalLaps, 1);
  assert.equal(goAPayload.environment, 'digital_circuit');
  assert.equal(goCPayload.environment, 'digital_circuit');

  // Drift score is growth-rate limited by the server (~1400 pts/sec) and blocked while parked.
  await waitUntil(() => A.room && A.room.state === 'racing' && D.room && D.room.state === 'racing', 3000, 'racing state');
  const gridA = A.room.players.find((p) => p.id === id('a'));
  assert.equal(gridA.carId, 'vortex');
  const hx = Math.sin(gridA.heading);
  const hz = Math.cos(gridA.heading);
  const sentAt1 = Date.now();
  A.socket.emit('player:update', {
    x: gridA.x + hx * 3.0, z: gridA.z + hz * 3.0, heading: gridA.heading, speed: 30, nitroActive: false, driftScore: 100000,
  });
  await waitUntil(() => D.standings && D.standings.find((s) => s.id === id('a') && s.driftScore > 0), 2500, 'standings after update');
  const first = D.standings.find((s) => s.id === id('a')).driftScore;
  assert.ok(first > 0 && first <= 2900, `single update drift gain is rate-limited, got ${first}`);
  await sleep(250);
  const sentAt2 = Date.now();
  A.socket.emit('player:update', {
    x: gridA.x + hx * 8.0, z: gridA.z + hz * 8.0, heading: gridA.heading, speed: 30, nitroActive: false, driftScore: 100000,
  });
  await waitUntil(() => {
    const s = D.standings && D.standings.find((x) => x.id === id('a'));
    return s && s.driftScore > first;
  }, 2500, 'second drift increment');
  const second = D.standings.find((s) => s.id === id('a')).driftScore;
  const allowed = 1400 * ((sentAt2 - sentAt1) / 1000) + 120;
  assert.ok(second - first <= allowed, `drift growth is time-limited (${second - first} <= ${allowed})`);
  assert.ok(second < 5000, 'farmed drift score never reaches the requested value');

  await emit(A.socket, 'room:leave', {}).catch(() => {});
  await emit(E.socket, 'room:leave', {}).catch(() => {});
  disconnectAll();
  clients.length = 0;
  await sleep(150);
});
