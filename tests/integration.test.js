/**
 * End-to-end protocol tests against a real server process.
 * Run with: npm test        (or: node --test tests/)
 *
 * Uses socket.io-client and real Socket.IO events. Drivers are simulated by
 * feeding centerline positions at a plausible speed; all checkpoint, lap and
 * finish validation is performed by the server.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: Client } = require('socket.io-client');
const { TRACK } = require('../server/track');
const CONFIG = require('../shared/config');

const PORT = 3400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-test-'));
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

async function connectClient() {
  const socket = Client(BASE, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 4000 });
  const tr = {
    socket, standings: null, states: new Map(), stateCount: 0, room: null, roomList: [],
    countdowns: [], go: null, finished: null, cancelled: 0, leftCount: 0, lastLeft: null, rematchCount: 0,
  };
  socket.on('room:list', (rooms) => { tr.roomList = rooms; });
  socket.on('room:state', (room) => { tr.room = room; });
  socket.on('race:countdown', (p) => { tr.countdowns.push(p); });
  socket.on('race:go', (p) => { tr.go = p; });
  socket.on('race:standings', (p) => { tr.standings = p.standings; });
  socket.on('player:state', (s) => { tr.states.set(s.id, s); tr.stateCount++; });
  socket.on('player:left', (p) => { tr.leftCount++; tr.lastLeft = p; });
  socket.on('race:finished', (p) => { tr.finished = p; });
  socket.on('race:countdown-cancelled', () => { tr.cancelled++; });
  socket.on('room:rematch', () => { tr.rematchCount++; });
  sockets.add(socket);
  await once(socket, 'connect');
  return tr;
}

function disconnectClient(tr) {
  try { tr.socket.disconnect(); } catch { /* already closed */ }
  sockets.delete(tr.socket);
}

/* ---------- Track driving helpers ---------- */

function pointAt(progress) {
  const total = TRACK.totalLength;
  const d = ((progress % total) + total) % total;
  const pts = TRACK.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (d <= a.dist + a.segLen + 1e-9 || i === pts.length - 1) {
      const b = pts[(i + 1) % pts.length];
      const t = Math.max(0, Math.min(1, (d - a.dist) / (a.segLen || 1)));
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, heading: a.heading };
    }
  }
  return { x: pts[0].x, z: pts[0].z, heading: pts[0].heading };
}

function getTrackProgressTest(x, z) {
  // Local nearest-point projection (same algorithm as server/track.js).
  const pts = TRACK.points;
  let best = Infinity, bestProgress = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const vx = b.x - a.x, vz = b.z - a.z;
    const lenSq = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / lenSq));
    const px = a.x + vx * t, pz = a.z + vz * t;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < best) { best = d2; bestProgress = (a.dist + t * a.segLen) % TRACK.totalLength; }
  }
  return bestProgress;
}

/**
 * Simulated racer: streams centerline positions at ~98 m/s (under the server's
 * 100 m/s plausibility limit). The step is derived from real elapsed time so
 * timer jitter never exceeds the server's anti-teleport allowance.
 */
function makeDriver(socket, state, speed = 98) {
  let progress = getTrackProgressTest(state.x, state.z);
  let last = performance.now();
  let timer = null;
  return {
    start() {
      if (timer) return;
      last = performance.now();
      timer = setInterval(() => {
        const now = performance.now();
        const dt = Math.min(0.25, (now - last) / 1000);
        last = now;
        progress += speed * dt;
        const pt = pointAt(progress);
        if (socket.connected) {
          socket.emit('player:update', { x: pt.x, z: pt.z, heading: pt.heading, speed, nitroActive: false });
        }
      }, 40);
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    get progress() { return progress; },
  };
}

async function createRoom(tr, payload) {
  const res = await emit(tr.socket, 'room:create', payload);
  assert.equal(res.ok, true, `room:create failed: ${res && res.error}`);
  return res;
}

async function joinRoom(tr, code, playerId, playerName, carColor = '#3b8bff') {
  const res = await emit(tr.socket, 'room:join', { code, playerId, playerName, carColor });
  assert.equal(res.ok, true, `room:join failed: ${res && res.error}`);
  return res;
}

/* ---------- Server lifecycle ---------- */

before(async () => {
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), VR_DB_PATH: path.join(DB_DIR, 'test.db') },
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
  for (const s of sockets) { try { s.disconnect(); } catch { /* ignore */ } }
  if (serverProc) {
    serverProc.kill('SIGTERM');
    await sleep(150);
  }
  try { fs.rmSync(DB_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

/* ---------- 1. HTTP / REST ---------- */

test('static site, canonical track and solo result validation', async () => {
  const home = await fetch(`${BASE}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /id="game-canvas"/);
  assert.match(html, /id="touch-controls"/);
  // Multiplayer menu + lobby controls required for a complete online flow.
  for (const id of [
    'screen-multiplayer', 'btn-quick-match', 'btn-create-room', 'btn-join-code', 'mp-code',
    'mp-max', 'mp-private', 'room-list', 'screen-lobby', 'lobby-player-list',
    'btn-ready', 'btn-start-race', 'btn-leave-room',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `missing multiplayer UI element #${id}`);
  }

  const trackRes = await fetch(`${BASE}/api/track`);
  assert.equal(trackRes.status, 200);
  const track = await trackRes.json();
  assert.equal(track.points.length, 240);
  assert.ok(Math.abs(track.totalLength - TRACK.totalLength) < 1e-6);
  assert.equal(track.checkpoints.length, 3);
  assert.equal(track.roadWidth, TRACK.roadWidth);

  // Implausibly fast lap must be rejected and NOT stored.
  const bad = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cheater', playerId: 'cheat_1', totalTimeMs: 500, lapsCompleted: 3, bestLapMs: 100, mode: 'single' }),
  });
  assert.equal(bad.status, 400);

  // Invalid lap count rejected.
  const badLaps = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cheater', playerId: 'cheat_1', totalTimeMs: 90000, lapsCompleted: 0, mode: 'single' }),
  });
  assert.equal(badLaps.status, 400);

  let lb = await (await fetch(`${BASE}/api/leaderboard`)).json();
  assert.equal(lb.top.length, 0, 'rejected results must not be stored');

  // Plausible solo result is stored and appears on the leaderboard.
  const totalTimeMs = 60000;
  const good = await fetch(`${BASE}/api/solo-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Solo Ace', playerId: 'solo_ace1', totalTimeMs, bestLapMs: 19000, lapsCompleted: 3, mode: 'time_trial', carColor: '#3dff8b' }),
  });
  assert.equal(good.status, 200);
  const goodBody = await good.json();
  assert.equal(goodBody.ok, true);
  lb = goodBody.leaderboard;
  assert.equal(lb.top.length, 1);
  assert.equal(lb.top[0].player_name, 'Solo Ace');
  assert.equal(lb.top[0].wins, 1);
  assert.equal(lb.top[0].races, 1);
  assert.equal(lb.top[0].best_total_ms, totalTimeMs);
  assert.equal(lb.top[0].best_lap_ms, 19000);
  assert.equal(lb.top[0].car_color, '#3dff8b');
  assert.equal(lb.recent[0].mode, 'time_trial');
  assert.equal(lb.recent[0].finished, 1);
});

/* ---------- 2. Lobby rules, host transfer, countdown cancel ---------- */

test('lobby: join errors, capacity, host transfer, auto-countdown and countdown cancellation', async () => {
  const A = await connectClient();
  const B = await connectClient();
  const C = await connectClient();
  const suffix = Date.now().toString(36);

  const created = await createRoom(A, {
    playerName: 'Host', playerId: `host_${suffix}`, roomName: 'Lobby Rules', totalLaps: 1, maxPlayers: 2, isPrivate: false, carColor: '#ff3b3b',
  });
  const code = created.room.code;
  assert.match(code, /^[A-Z0-9]{5}$/);
  assert.equal(created.room.playerCount, 1);
  assert.equal(created.room.hostId, `host_${suffix}`);

  // Public room list shows the room.
  A.socket.emit('lobby:join');
  await waitUntil(() => A.roomList.some((r) => r.code === code), 2000, 'public room list');
  assert.equal(A.roomList.find((r) => r.code === code).isPrivate, false);

  // Unknown code
  let r = await emit(B.socket, 'room:join', { code: 'NOPE9', playerId: `b_${suffix}`, playerName: 'B' });
  assert.equal(r.ok, false);
  assert.match(r.error, /not found/i);

  // Not in a room
  r = await emit(B.socket, 'room:start', {});
  assert.equal(r.ok, false);
  r = await emit(B.socket, 'room:ready', { ready: true });
  assert.equal(r.ok, false);

  // Successful join
  r = await joinRoom(B, code, `b_${suffix}`, 'Guest');
  assert.equal(r.room.playerCount, 2);
  assert.equal(r.room.players.find((p) => p.id === `b_${suffix}`).isHost, false);
  await waitUntil(() => A.room && A.room.playerCount === 2, 1500, 'join broadcast');

  // Same player id can't join twice
  r = await emit(C.socket, 'room:join', { code, playerId: `b_${suffix}`, playerName: 'Clone' });
  assert.equal(r.ok, false);
  assert.match(r.error, /already/i);

  // Room full
  r = await emit(C.socket, 'room:join', { code, playerId: `c_${suffix}`, playerName: 'Third' });
  assert.equal(r.ok, false);
  assert.match(r.error, /full/i);

  // Only host can start
  r = await emit(B.socket, 'room:start', {});
  assert.equal(r.ok, false);
  assert.match(r.error, /host/i);

  // Host leaves -> B becomes host
  r = await emit(A.socket, 'room:leave', {});
  assert.equal(r.ok, true);
  await waitUntil(() => B.room && B.room.hostId === `b_${suffix}` && B.room.playerCount === 1, 2000, 'host transfer');
  assert.equal(B.lastLeft.id, `host_${suffix}`);

  // Now C can join
  r = await joinRoom(C, code, `c_${suffix}`, 'Third', '#3dff8b');
  assert.equal(r.room.playerCount, 2);

  // Both ready -> auto countdown
  const beforeA = B.countdowns.length;
  await emit(B.socket, 'room:ready', { ready: true });
  assert.equal(B.countdowns.length, beforeA, 'must not auto-start with an unready player');
  await emit(C.socket, 'room:ready', { ready: true });
  await waitUntil(() => B.countdowns.length > beforeA && C.countdowns.length > 0, 2000, 'countdown start');
  assert.equal(B.countdowns[B.countdowns.length - 1].value, 3);
  assert.equal(B.room.state, 'countdown');

  // Non-host cannot start or rematch while countdown is running.
  r = await emit(C.socket, 'room:start', {});
  assert.equal(r.ok, false);

  // A player leaving during countdown cancels it and returns the room to the lobby.
  const rematchesBefore = B.rematchCount;
  await emit(C.socket, 'room:leave', {});
  await waitUntil(() => B.cancelled >= 1 && B.room && B.room.state === 'lobby', 2500, 'countdown cancelled');
  assert.equal(B.room.playerCount, 1);
  assert.equal(B.room.players.every((p) => !p.ready), true);
  assert.equal(B.rematchCount, rematchesBefore);

  // Ensure no race:go ever fires after cancellation.
  await sleep(1100);
  assert.equal(B.go, null);

  // Last player leaves -> room is deleted
  await emit(B.socket, 'room:leave', {});
  await sleep(100);
  r = await emit(C.socket, 'room:join', { code, playerId: `c_${suffix}`, playerName: 'Third' });
  assert.equal(r.ok, false);
  assert.match(r.error, /not found/i);

  disconnectClient(A); disconnectClient(B); disconnectClient(C);
});

/* ---------- 3. Full race: validation, sync, finish, persistence, rematch ---------- */

test('race: server-validated movement, live sync, finish, results persistence, rematch', async () => {
  const A = await connectClient();
  const B = await connectClient();
  const suffix = Date.now().toString(36);
  const idA = `alice_${suffix}`;
  const idB = `bob_${suffix}`;

  const created = await createRoom(A, {
    playerName: 'Alice IT', playerId: idA, roomName: 'Race Test', totalLaps: 1, maxPlayers: 2, isPrivate: true, carColor: '#ff3b3b',
  });
  const code = created.room.code;
  assert.equal(created.room.isPrivate, true);
  // Private rooms are not listed publicly.
  A.socket.emit('lobby:join');
  await waitUntil(() => Array.isArray(A.roomList), 1000, 'lobby list');
  assert.equal(A.roomList.some((room) => room.code === code), false);

  await joinRoom(B, code, idB, 'Bob IT', '#3b8bff');

  // Register event waiters before readying up.
  const goA = once(A.socket, 'race:go', 7000);
  const goB = once(B.socket, 'race:go', 7000);
  await emit(A.socket, 'room:ready', { ready: true });
  await emit(B.socket, 'room:ready', { ready: true });
  const [goAPayload, goBPayload] = await Promise.all([goA, goB]);
  assert.equal(goAPayload.totalLaps, 1);
  assert.equal(goAPayload.track.totalLength, TRACK.totalLength);
  assert.ok(goAPayload.serverNow >= goAPayload.startAt);
  assert.equal(goBPayload.totalLaps, 1);

  // Grid states from the latest room broadcast.
  await waitUntil(() => A.room && A.room.state === 'racing' && B.room && B.room.state === 'racing', 2000, 'racing room state');
  const gridA = A.room.players.find((p) => p.id === idA);
  const gridB = A.room.players.find((p) => p.id === idB);
  assert.ok(gridA && gridB);
  assert.ok(gridB.progress > TRACK.totalLength * 0.95, 'grid must be behind the start line');

  // Wait for a standings broadcast, then try to cheat with a teleport.
  await waitUntil(() => B.standings, 2500, 'first standings');
  const ahead = pointAt(gridA.progress + 320);
  A.socket.emit('player:update', { x: ahead.x, z: ahead.z, heading: ahead.heading, speed: 100, nitroActive: false });
  await sleep(700);
  let aStand = B.standings.find((s) => s.id === idA);
  assert.ok(aStand && aStand.lap === 0 && aStand.finished === false, 'teleport must not advance lap');
  assert.ok(Math.hypot(aStand.x - gridA.x, aStand.z - gridA.z) < 0.01, 'teleport must not move trusted position');

  // Off-track update must also be ignored.
  A.socket.emit('player:update', { x: gridA.x + 80, z: gridA.z + 80, heading: gridA.heading, speed: 100, nitroActive: false });
  await sleep(650);
  aStand = B.standings.find((s) => s.id === idA);
  assert.ok(Math.hypot(aStand.x - gridA.x, aStand.z - gridA.z) < 0.01, 'off-track position must not be accepted');

  // Now drive both cars legitimately.
  const driverA = makeDriver(A.socket, gridA);
  const driverB = makeDriver(B.socket, gridB);
  const midRaceSeen = { aLapOne: false, bLapOne: false };
  const midPoll = setInterval(() => {
    if (!A.standings) return;
    const sa = A.standings.find((s) => s.id === idA);
    const sb = A.standings.find((s) => s.id === idB);
    if (sa && sa.lap === 1 && !sa.finished) midRaceSeen.aLapOne = true;
    if (sb && sb.lap === 1 && !sb.finished) midRaceSeen.bLapOne = true;
  }, 120);
  driverA.start();
  await sleep(60);
  driverB.start();

  try {
    await waitUntil(() => A.finished && B.finished, 35000, 'race finish');
  } finally {
    clearInterval(midPoll);
    driverA.stop();
    driverB.stop();
  }

  assert.ok(midRaceSeen.aLapOne && midRaceSeen.bLapOne, 'server should report lap 1 before finish');

  // Live sync: each client received many opponent state updates.
  assert.ok(B.stateCount > 40, `expected live opponent updates, got ${B.stateCount}`);
  assert.ok(B.states.has(idA) || A.stateCount > 0);

  // Server-authoritative results on both clients.
  const finA = A.finished;
  const finB = B.finished;
  assert.equal(finA.roomCode, code);
  assert.equal(finA.mode, 'multiplayer');
  assert.equal(finA.standings.length, 2);
  assert.deepEqual(finA.standings, finB.standings);
  const sorted = [...finA.standings].sort((a, b) => a.position - b.position);
  assert.deepEqual(sorted.map((s) => s.position), [1, 2]);
  for (const s of sorted) {
    assert.equal(s.finished, true);
    assert.equal(s.lap, 1);
    assert.ok(s.finishTimeMs > 12000, `finish time ${s.finishTimeMs} should reflect a full lap`);
    assert.ok(s.bestLapMs > 12000, `best lap ${s.bestLapMs} should reflect a full lap`);
    assert.ok(s.totalTimeMs > 12000);
  }
  assert.ok(sorted[0].finishTimeMs <= sorted[1].finishTimeMs, 'P1 must not be slower than P2');
  assert.ok(finA.standings.find((s) => s.id === idA && s.x != null), 'standings should include positions');

  await waitUntil(() => A.room && A.room.state === 'finished' && B.room && B.room.state === 'finished', 2000, 'finished room state');

  // ---------- Leaderboard persistence ----------
  const lb = await (await fetch(`${BASE}/api/leaderboard`)).json();
  const winner = sorted[0];
  const loser = sorted[1];
  const topWinner = lb.top.find((r) => r.player_name === winner.name);
  assert.ok(topWinner, 'winner should be on the leaderboard');
  assert.equal(topWinner.wins, 1);
  assert.equal(topWinner.races, 1);
  assert.equal(topWinner.best_total_ms, Math.round(winner.totalTimeMs));
  assert.equal(topWinner.best_lap_ms, Math.round(winner.bestLapMs));
  assert.equal(topWinner.car_color, winner.carColor);
  // Solo Ace from test 1 still present with its own stats.
  const solo = lb.top.find((r) => r.player_name === 'Solo Ace');
  assert.ok(solo && solo.wins === 1 && solo.races === 1);
  const recentNames = lb.recent.slice(0, 2).map((r) => r.player_name).sort();
  assert.deepEqual(recentNames, ['Alice IT', 'Bob IT']);
  for (const r of lb.recent.slice(0, 2)) {
    assert.equal(r.mode, 'multiplayer');
    assert.equal(r.finished, 1);
    assert.ok(r.total_time_ms > 12000);
    const expected = r.player_name === winner.name ? 1 : 2;
    assert.equal(r.position, expected);
  }
  // Loser has 0 wins if present in the top list.
  const topLoser = lb.top.find((r) => r.player_name === loser.name);
  if (topLoser) assert.equal(topLoser.wins, 0);

  // ---------- Rematch ----------
  const rematchA = A.rematchCount;
  const rematchB = B.rematchCount;
  const stateBefore = JSON.stringify(A.room.players.map((p) => [p.lap, p.ready, p.finished]));
  B.socket.emit('room:request-rematch'); // non-host: must be ignored
  await sleep(300);
  assert.equal(B.rematchCount, rematchB);
  assert.equal(A.room.state, 'finished');

  A.socket.emit('room:request-rematch');
  await waitUntil(() => A.rematchCount > rematchA && B.rematchCount > rematchB, 2000, 'rematch event');
  await waitUntil(() => A.room && A.room.state === 'lobby' && B.room && B.room.state === 'lobby', 2000, 'lobby after rematch');
  assert.equal(A.room.players.length, 2);
  assert.equal(A.room.players.every((p) => p.ready === false && p.lap === 0 && p.finished === false), true);
  assert.equal(A.room.players.find((p) => p.id === idA).isHost, true);
  assert.notEqual(JSON.stringify(A.room.players.map((p) => [p.lap, p.ready, p.finished])), stateBefore);
  assert.ok(A.room.players.every((p) => p.progress > TRACK.totalLength * 0.95), 'rematch returns cars to the grid');

  // Host can start a new countdown from the rematch lobby; cancelling works (B leaves).
  const cdA = A.countdowns.length;
  const r = await emit(A.socket, 'room:start', {});
  assert.equal(r.ok, true);
  await waitUntil(() => A.countdowns.length > cdA && B.countdowns.length > 0, 2000, 'second countdown');
  assert.equal((await emit(B.socket, 'room:start', {})).ok, false);
  const cancelBefore = A.cancelled;
  const joined = await emit(B.socket, 'room:leave', {});
  assert.equal(joined.ok, true);
  await waitUntil(() => A.cancelled > cancelBefore && A.room.state === 'lobby', 2500, 'cancel second countdown');
  assert.equal(A.room.state, 'lobby');
  assert.equal(A.room.playerCount, 1, 'cancel is not a rematch; leaver is gone');

  // B can rejoin the lobby room after cancelling (state is lobby again).
  const rejoined = await emit(B.socket, 'room:join', { code, playerId: idB, playerName: 'Bob IT' });
  assert.equal(rejoined.ok, true);
  assert.equal(rejoined.room.playerCount, 2);

  await emit(A.socket, 'room:leave', {});
  await emit(B.socket, 'room:leave', {});
  disconnectClient(A); disconnectClient(B);
});

/* ---------- 4. Disconnect / reconnect / socket takeover during a race ---------- */

test('race: disconnect notification, rejoin with stable id, and stale-socket takeover', async () => {
  const A = await connectClient();
  const B1 = await connectClient();
  const suffix = Date.now().toString(36);
  const idA = `alice_rc_${suffix}`;
  const idB = `bob_rc_${suffix}`;

  const created = await createRoom(A, {
    playerName: 'Alice RC', playerId: idA, roomName: 'Reconnect Test', totalLaps: 1, maxPlayers: 2, isPrivate: true, carColor: '#ff3b3b',
  });
  const code = created.room.code;
  await joinRoom(B1, code, idB, 'Bob RC', '#ffe23b');

  const goA = once(A.socket, 'race:go', 7000);
  const goB1 = once(B1.socket, 'race:go', 7000);
  await emit(A.socket, 'room:ready', { ready: true });
  await emit(B1.socket, 'room:ready', { ready: true });
  await Promise.all([goA, goB1]);

  await waitUntil(() => A.room && A.room.state === 'racing' && B1.room && B1.room.state === 'racing', 2000, 'racing state');
  const gridA = A.room.players.find((p) => p.id === idA);
  const gridB = A.room.players.find((p) => p.id === idB);

  const driverA = makeDriver(A.socket, gridA);
  const driverB1 = makeDriver(B1.socket, gridB);
  driverA.start();
  driverB1.start();

  let driverB2 = null;
  let driverB3 = null;
  let B2 = null;
  let B3 = null;
  let B4 = null;
  try {
    // Both cars are moving and syncing.
    await waitUntil(() => A.stateCount > 15 && A.standings && A.standings.some((s) => s.id === idB && s.finished === false), 5000, 'initial sync');

    // --- Real disconnect ---
    driverB1.stop();
    const leftBefore = A.leftCount;
    disconnectClient(B1);
    await waitUntil(() => A.leftCount > leftBefore && A.lastLeft && A.lastLeft.id === idB, 3000, 'player:left broadcast');
    assert.equal(A.lastLeft.name, 'Bob RC');
    await waitUntil(() => A.room && A.room.players.find((p) => p.id === idB).connected === false, 2500, 'disconnected flag in room state');

    // --- Rejoin with the same stable player id ---
    B2 = await connectClient();
    // The server announces the reconnecting racer to the rest of the room.
    const announceP = once(A.socket, 'player:state', 2500);
    const rejoin2 = await emit(B2.socket, 'room:rejoin', { code, playerId: idB });
    assert.equal(rejoin2.ok, true, `rejoin failed: ${rejoin2 && rejoin2.error}`);
    assert.equal(rejoin2.room.state, 'racing');
    const b2State = rejoin2.room.players.find((p) => p.id === idB);
    assert.equal(b2State.connected, true);
    assert.ok(b2State.finished === false);

    // The room is notified and the rejoining player is announced to others.
    const announced = await announceP;
    assert.equal(announced.id, idB);
    assert.equal(announced.connected, true);
    await waitUntil(() => A.room && A.room.players.find((p) => p.id === idB).connected === true, 2000, 'reconnected room state');

    driverB2 = makeDriver(B2.socket, b2State);
    driverB2.start();
    await sleep(450);

    // --- Takeover: a new socket rejoins while B2 is still connected ---
    B3 = await connectClient();
    const rejoin3 = await emit(B3.socket, 'room:rejoin', { code, playerId: idB });
    assert.equal(rejoin3.ok, true);
    assert.equal(rejoin3.room.state, 'racing');
    const b3State = rejoin3.room.players.find((p) => p.id === idB);
    assert.ok(b3State.x != null && b3State.progress > 0, 'rejoin snapshot carries the last trusted position');
    driverB2.stop();
    const leftBeforeStale = A.leftCount;
    disconnectClient(B2); // stale socket disconnects after B3 took over
    await sleep(700);
    assert.equal(A.leftCount, leftBeforeStale, 'stale socket disconnect must not be announced');
    assert.equal(A.room.players.find((p) => p.id === idB).connected, true, 'player must stay connected after stale socket closes');

    driverB3 = makeDriver(B3.socket, b3State);
    driverB3.start();

    // --- Both finish; results come from the server ---
    await waitUntil(() => A.finished && B3.finished, 35000, 'race finish after reconnects');
    const fin = B3.finished;
    assert.equal(fin.standings.length, 2);
    const sb = fin.standings.find((s) => s.id === idB);
    const sa = fin.standings.find((s) => s.id === idA);
    assert.ok(sa && sb);
    assert.equal(sa.finished, true);
    assert.equal(sb.finished, true);
    assert.equal(sb.lap, 1);
    assert.ok(sb.finishTimeMs > 12000, `reconnected racer finish time ${sb.finishTimeMs}`);
    assert.ok(sb.bestLapMs > 12000);
    assert.deepEqual(fin.standings, A.finished.standings);

    // Results persisted with the reconnect participant.
    const lb = await (await fetch(`${BASE}/api/leaderboard`)).json();
    const names = lb.recent.slice(0, 2).map((r) => r.player_name).sort();
    assert.deepEqual(names, ['Alice RC', 'Bob RC']);
    assert.equal(lb.recent.slice(0, 2).every((r) => r.finished === 1 && r.mode === 'multiplayer'), true);

    // Rejoining a finished room replays the final standings to the caller. The
    // rejoin socket takes over player id idB (which supersedes B3's socket).
    B4 = await connectClient();
    const replayP = once(B4.socket, 'race:finished', 2500);
    const rejoin4 = await emit(B4.socket, 'room:rejoin', { code, playerId: idB });
    assert.equal(rejoin4.ok, true);
    assert.equal(rejoin4.room.state, 'finished');
    const replay = await replayP;
    assert.equal(replay.standings.length, 2);
    assert.deepEqual(replay.standings, fin.standings);
    disconnectClient(B3); // stale now that B4 owns the player id

    // Host can reset a finished room and everyone returns to the lobby.
    A.socket.emit('room:request-rematch');
    await waitUntil(() => A.rematchCount > 0 && B4.rematchCount > 0, 2000, 'rematch after reconnect race');
    assert.equal(A.room.state, 'lobby');
    assert.equal(B4.room.state, 'lobby');
    assert.equal(B4.room.players.length, 2);
  } finally {
    driverA.stop();
    driverB1.stop();
    if (driverB2) driverB2.stop();
    if (driverB3) driverB3.stop();
    try { await emit(A.socket, 'room:leave', {}); } catch { /* ignore */ }
    try { await emit((B4 || B3).socket, 'room:leave', {}); } catch { /* ignore */ }
    disconnectClient(A);
    if (B2) disconnectClient(B2);
    if (B3) disconnectClient(B3);
    if (B4) disconnectClient(B4);
  }
});

/* ---------- 5. Full 4-player race, fifth-player rejection, ready toggles, ghost cleanup ---------- */

test('race: four real players, ready/unready, fifth-player rejection, live sync, mid-race drop, results and rematch', async () => {
  const A = await connectClient();
  const B = await connectClient();
  const C = await connectClient();
  const D = await connectClient();
  const E = await connectClient();
  const suffix = Date.now().toString(36);
  const id = (k) => `quad_${k}_${suffix}`;
  const idA = id('a'), idB = id('b'), idC = id('c'), idD = id('d'), idE = id('e');
  const names = { [idA]: 'Quad Alice', [idB]: 'Quad Bob', [idC]: 'Quad Cara', [idD]: 'Quad Dan' };

  const created = await createRoom(A, {
    playerName: names[idA], playerId: idA, roomName: 'Four Player Grid', totalLaps: 1, maxPlayers: 4,
    isPrivate: true, environment: 'digital_circuit', carColor: '#00e5ff', carId: 'apex',
  });
  const code = created.room.code;
  assert.equal(created.room.environment, 'digital_circuit');
  await joinRoom(B, code, idB, names[idB], '#ff2bd6');
  await joinRoom(C, code, idC, names[idC], '#2b8cff');
  const fourth = await joinRoom(D, code, idD, names[idD], '#ffb02e');
  assert.equal(fourth.room.playerCount, 4);

  // Fifth driver is rejected at the 4-player cap.
  let r = await emit(E.socket, 'room:join', { code, playerId: idE, playerName: 'Quad Eve' });
  assert.equal(r.ok, false);
  assert.match(r.error, /full/i);

  // Ready / unready toggles work and unready drivers do not start the race.
  r = await emit(A.socket, 'room:ready', { ready: true });
  assert.equal(r.ok, true);
  assert.equal(r.room.players.find((p) => p.id === idA).ready, true);
  r = await emit(A.socket, 'room:ready', { ready: false });
  assert.equal(r.ok, true);
  assert.equal(r.room.players.find((p) => p.id === idA).ready, false);
  r = await emit(B.socket, 'room:ready', { ready: true });
  assert.equal(r.room.players.find((p) => p.id === idB).ready, true);
  r = await emit(B.socket, 'room:ready', { ready: false });
  assert.equal(r.room.players.find((p) => p.id === idB).ready, false);

  await emit(A.socket, 'room:ready', { ready: true });
  await emit(B.socket, 'room:ready', { ready: true });
  await emit(C.socket, 'room:ready', { ready: true });
  await sleep(350);
  assert.equal(A.countdowns.length, 0, 'countdown must wait for the last driver');
  assert.equal(A.room.state, 'lobby');

  // Last driver readies -> automatic synchronized countdown for all four.
  const goWaiters = [A, B, C, D].map((tr) => once(tr.socket, 'race:go', 8000));
  r = await emit(D.socket, 'room:ready', { ready: true });
  assert.equal(r.ok, true);
  const goPayloads = await Promise.all(goWaiters);
  for (const payload of goPayloads) {
    assert.equal(payload.totalLaps, 1);
    assert.equal(payload.environment, 'digital_circuit');
    assert.equal(payload.track.totalLength, TRACK.totalLength);
    assert.equal(typeof payload.serverNow, 'number');
  }
  await waitUntil(
    () => A.room && B.room && C.room && D.room
      && [A, B, C, D].every((tr) => tr.room.state === 'racing'),
    2500, 'all four clients racing',
  );
  for (const tr of [A, B, C, D]) assert.ok(tr.countdowns.length >= 3, 'each client saw 3-2-1');

  const grid = {};
  for (const pid of [idA, idB, idC, idD]) grid[pid] = A.room.players.find((p) => p.id === pid);
  const drivers = [A, B, C, D].map((tr, i) => makeDriver(tr.socket, grid[[idA, idB, idC, idD][i]]));
  try {
    for (const driver of drivers) { driver.start(); await sleep(25); }

    // Every client sees live state from all three opponents.
    await waitUntil(() => [A, B, C, D].every((tr) => tr.states.size >= 3), 5000, 'four-way live state sync');
    const seenD = A.states.get(idD);
    assert.ok(seenD && Number.isFinite(seenD.x) && Number.isFinite(seenD.z));
    assert.ok(seenD.speed > 50, `expected live speed update, got ${seenD.speed}`);
    for (const tr of [A, B, C, D]) {
      for (const other of [idA, idB, idC, idD]) {
        if (other !== [idA, idB, idC, idD][[A, B, C, D].indexOf(tr)]) {
          assert.ok(tr.states.has(other), 'each racer receives every opponent transform');
        }
      }
    }

    // Driver D drops mid-race and never reconnects. The remaining three finish;
    // D is classified as DNF and retained in the room as an offline ghost.
    drivers[3].stop();
    const leftBefore = A.leftCount;
    disconnectClient(D);
    await waitUntil(() => A.leftCount > leftBefore && A.lastLeft && A.lastLeft.id === idD, 3000, 'D disconnect broadcast');
    await waitUntil(() => A.room.players.find((p) => p.id === idD)?.connected === false, 2500, 'D marked offline');

    await waitUntil(() => A.finished && B.finished && C.finished, 35000, 'three finishers complete the race');
  } finally {
    for (const driver of drivers) driver.stop();
  }

  await waitUntil(() => A.room.state === 'finished' && C.room.state === 'finished', 2000, 'finished room state');
  const finA = A.finished;
  const finC = C.finished;
  assert.equal(finA.roomCode, code);
  assert.equal(finA.standings.length, 4);
  assert.deepEqual(finA.standings, finC.standings);
  const byId = Object.fromEntries(finA.standings.map((s) => [s.id, s]));
  for (const pid of [idA, idB, idC]) {
    assert.equal(byId[pid].finished, true);
    assert.equal(byId[pid].lap, 1);
    assert.ok(byId[pid].finishTimeMs > 12000);
    assert.ok(byId[pid].bestLapMs > 12000);
  }
  assert.equal(byId[idD].finished, false, 'disconnected driver is DNF');
  assert.deepEqual(finA.standings.map((s) => s.position).sort(), [1, 2, 3, 4]);
  assert.equal(byId[idD].position, 4);

  // Persistent leaderboard / stats reflect the server-authoritative result.
  const lb = await (await fetch(`${BASE}/api/leaderboard`)).json();
  const recent4 = lb.recent.slice(0, 4).map((x) => x.player_name).sort();
  assert.deepEqual(recent4, ['Quad Alice', 'Quad Bob', 'Quad Cara', 'Quad Dan']);
  assert.equal(lb.recent.slice(0, 4).every((x) => x.mode === 'multiplayer'), true);
  for (const pid of [idA, idB, idC]) {
    const row = lb.top.find((x) => x.player_name === names[pid]);
    assert.ok(row, `${names[pid]} should be on the global leaderboard`);
    assert.equal(row.wins, byId[pid].position === 1 ? 1 : 0);
    assert.equal(row.races, 1);
    const stats = (await (await fetch(`${BASE}/api/stats?playerId=${encodeURIComponent(pid)}&name=${encodeURIComponent(names[pid])}`)).json()).stats;
    assert.ok(stats);
    assert.equal(stats.races, 1);
    assert.equal(stats.wins, byId[pid].position === 1 ? 1 : 0);
    assert.equal(stats.xp, CONFIG.xpForResult({
      position: byId[pid].position, finished: true, lapsCompleted: 1, mode: 'multiplayer',
    }));
  }
  assert.equal(lb.top.some((x) => x.player_name === names[idD]), false, 'DNF driver must not get leaderboard wins');
  const dStats = (await (await fetch(`${BASE}/api/stats?playerId=${encodeURIComponent(idD)}&name=${encodeURIComponent(names[idD])}`)).json()).stats;
  assert.ok(dStats);
  assert.equal(dStats.races, 1);
  assert.equal(dStats.wins, 0);
  assert.equal(dStats.xp, CONFIG.xpForResult({
    position: 4, finished: false, lapsCompleted: byId[idD].lap, mode: 'multiplayer',
  }));

  // Host rematch: offline D must be pruned, not revived as a ghost racer.
  const rematchBefore = { A: A.rematchCount, B: B.rematchCount, C: C.rematchCount };
  A.socket.emit('room:request-rematch');
  await waitUntil(
    () => A.rematchCount > rematchBefore.A && B.rematchCount > rematchBefore.B && C.rematchCount > rematchBefore.C,
    2500, 'rematch broadcast to connected racers',
  );
  await waitUntil(
    () => A.room.state === 'lobby' && A.room.playerCount === 3 && B.room.playerCount === 3,
    2500, 'lobby after rematch',
  );
  assert.deepEqual(A.room.players.map((p) => p.id).sort(), [idA, idB, idC].sort());
  assert.equal(A.room.players.some((p) => p.id === idD), false, 'ghost removed on rematch');
  assert.equal(A.room.players.every((p) => p.ready === false && p.connected === true), true);
  assert.equal(A.room.hostId, idA);

  // The freed slot can now be filled by a real fifth driver, and D's old id
  // can no longer rejoin/impersonate a racer in this room.
  const evesJoin = await joinRoom(E, code, idE, 'Quad Eve', '#7dffb0');
  assert.equal(evesJoin.room.playerCount, 4);
  assert.equal(evesJoin.room.players.some((p) => p.id === idE), true);
  assert.equal(await emit(E.socket, 'room:rejoin', { code, playerId: idD }).then((x) => x.ok), false);
  const countdownsBefore = A.countdowns.length;
  r = await emit(B.socket, 'room:ready', { ready: true });
  assert.equal(r.ok, true);
  await sleep(300);
  assert.equal(A.countdowns.length, countdownsBefore, 'one ready driver in the new lobby must not auto-start');

  for (const tr of [A, B, C, E]) {
    try { await emit(tr.socket, 'room:leave', {}); } catch { /* ignore */ }
  }
  for (const tr of [A, B, C, D, E]) disconnectClient(tr);
});
