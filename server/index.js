const path = require('node:path');
const express = require('express');
const http = require('node:http');
const { Server } = require('socket.io');
const { Room, makeCode, TRACK } = require('./room');
const { saveRaceResults, getLeaderboard, getPlayerStats } = require('./db');
const CONFIG = require('../shared/config');

const PORT = process.env.PORT || 3000;
const MAX_RACE_MS = 15 * 60 * 1000;       // hard safety cap for an abandoned race
const FINISH_GRACE_MS = 2 * 60 * 1000;    // time slow players get after the winner finishes
const FINISHED_ROOM_CLEANUP_MS = 5 * 60 * 1000;
const MAX_PLAUSIBLE_SPEED = 100;          // m/s, used for solo sanity checks
const MAX_UPDATES_PER_SEC = 40;           // rate limit for high-frequency player:update
const MAX_ROOM_EVENTS_PER_5S = 30;        // rate limit for room/lobby mutation events

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 20000,
});

app.use(express.json());
app.use('/shared', express.static(path.join(__dirname, '..', 'shared'), { maxAge: '1h' }));
app.use('/audio', express.static(path.join(__dirname, '..', 'public', 'audio'), { maxAge: '7d' }));
app.use('/vendor', express.static(path.join(__dirname, '..', 'public', 'vendor'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

/* ---------------- REST API ---------------- */

app.get('/api/leaderboard', (req, res) => {
  try {
    res.json(getLeaderboard());
  } catch (e) {
    console.error('leaderboard error', e);
    res.status(500).json({ error: 'failed_to_load_leaderboard' });
  }
});

// Canonical 4.0 configuration shared by browser and server.
app.get('/api/config', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(CONFIG);
});

// Lightweight health/memory probe for Render and RAM profiling.
app.get('/api/health', (_req, res) => {
  const m = process.memoryUsage();
  res.json({
    ok: true,
    version: CONFIG.version,
    uptimeSec: Math.round(process.uptime()),
    rooms: rooms.size,
    connectedSockets: io.engine.clientsCount,
    rssMB: +(m.rss / 1048576).toFixed(1),
    heapUsedMB: +(m.heapUsed / 1048576).toFixed(1),
    heapTotalMB: +(m.heapTotal / 1048576).toFixed(1),
  });
});

// Persistent player profile stats (XP, level, wins, podiums, best laps).
app.get('/api/stats', (req, res) => {
  try {
    const stats = getPlayerStats(req.query.playerId, req.query.name);
    res.json({ stats: stats || null });
  } catch (e) {
    console.error('stats error', e);
    res.status(500).json({ error: 'failed_to_load_stats' });
  }
});

// Solo / practice / time-trial / drift / AI results are computed in the browser,
// so the server performs basic plausibility checks before persisting them.
app.post('/api/solo-result', (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || 'Racer').slice(0, 16).trim() || 'Racer';
    const playerId = /^[A-Za-z0-9_-]{3,64}$/.test(String(b.playerId || '')) ? String(b.playerId) : 'solo';
    const totalTimeMs = Number(b.totalTimeMs);
    const lapsCompleted = Number(b.lapsCompleted);
    const mode = ['single', 'practice', 'time_trial', 'drift', 'ai_race'].includes(b.mode) ? b.mode : 'single';
    const carColor = /^#[0-9a-fA-F]{6}$/.test(String(b.carColor || '')) ? String(b.carColor) : '#00e5ff';
    const carId = CONFIG.VEHICLES[b.carId] ? b.carId : 'apex';
    const environment = CONFIG.ENVIRONMENTS[b.environment] ? b.environment : 'neon_city';
    const driftScore = Math.max(0, Math.min(500000, Math.round(Number(b.driftScore) || 0)));

    if (!Number.isFinite(totalTimeMs) || totalTimeMs <= 0) {
      return res.status(400).json({ error: 'invalid_time' });
    }
    if (!Number.isInteger(lapsCompleted) || lapsCompleted < 1 || lapsCompleted > 99) {
      return res.status(400).json({ error: 'invalid_laps' });
    }
    // A lap needs the full track length; nobody can average more than ~100 m/s.
    const minLapMs = (TRACK.totalLength / MAX_PLAUSIBLE_SPEED) * 1000;
    if (totalTimeMs < minLapMs * lapsCompleted) {
      return res.status(400).json({ error: 'time_implausible' });
    }
    let bestLapMs = null;
    if (b.bestLapMs != null) {
      const n = Number(b.bestLapMs);
      if (!Number.isFinite(n) || n < minLapMs || n > totalTimeMs + 1000) {
        return res.status(400).json({ error: 'invalid_best_lap' });
      }
      bestLapMs = n;
    }

    const opponents = mode === 'ai_race' ? Math.max(0, Math.min(3, Math.round(Number(b.opponents) || 0))) : 0;
    const position = opponents > 0
      ? Math.max(1, Math.min(opponents + 1, Math.round(Number(b.position) || 1)))
      : 1;

    saveRaceResults('SOLO', mode, [{
      name,
      id: playerId,
      position,
      totalTimeMs,
      bestLapMs,
      lapsCompleted,
      carColor,
      carId,
      driftScore,
      finished: true,
    }], { carId, environment });
    const leaderboard = getLeaderboard();
    io.to('lobby').emit('leaderboard:data', leaderboard);
    res.json({ ok: true, leaderboard, stats: getPlayerStats(playerId, name) });
  } catch (e) {
    console.error('solo result error', e);
    res.status(500).json({ error: 'failed_to_save' });
  }
});

// Expose the canonical track for client sync (so client/server use the same geometry)
app.get('/api/track', (req, res) => {
  res.json({
    points: TRACK.points.map((p) => ({ x: p.x, z: p.z, heading: p.heading, dist: p.dist })),
    totalLength: TRACK.totalLength,
    checkpoints: TRACK.checkpoints,
    roadWidth: TRACK.roadWidth,
  });
});

/* ---------------- Rooms ---------------- */

const rooms = new Map(); // code -> Room

function cleanName(raw, fallback = 'Racer') {
  return String(raw ?? '').slice(0, 16).trim() || fallback;
}

function cleanPlayerId(raw, fallback) {
  const id = String(raw ?? '');
  if (/^[A-Za-z0-9_-]{3,64}$/.test(id)) return id;
  return fallback;
}

function ack(cb, payload) {
  if (typeof cb === 'function') cb(payload);
}

function connectedPlayers(room) {
  return Array.from(room.players.values()).filter((p) => p.connected);
}

function getPublicRooms() {
  const list = [];
  for (const room of rooms.values()) {
    if (room.isPrivate) continue;
    if (room.state === 'finished') continue;
    list.push(room.toLobbyInfo());
  }
  list.sort((a, b) => b.playerCount - a.playerCount);
  return list.slice(0, 30);
}

function broadcastRoomList() {
  io.to('lobby').emit('room:list', getPublicRooms());
}

function appearanceFromPayload(p) {
  if (p && p.appearance && typeof p.appearance === 'object') return p.appearance;
  return p || {};
}

function emitRoomState(room) {
  io.to(room.code).emit('room:state', room.toLobbyInfo());
}

function scheduleRoomCleanup(code, delay) {
  const timer = setTimeout(() => {
    const room = rooms.get(code);
    if (!room) return;
    const connected = connectedPlayers(room);
    if (connected.length > 0) return;

    if (room.state === 'lobby' || room.players.size === 0) {
      if (room.countdownTimer) { clearInterval(room.countdownTimer); room.countdownTimer = null; }
      rooms.delete(code);
      broadcastRoomList();
      console.log(`[room] cleaned up empty room ${code}`);
    } else if (room.state === 'racing') {
      endRace(room);
      scheduleRoomCleanup(code, FINISHED_ROOM_CLEANUP_MS);
    } else if (room.state === 'finished') {
      rooms.delete(code);
      broadcastRoomList();
      console.log(`[room] cleaned up finished room ${code}`);
    }
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
}

function standingsPayload(room) {
  const elapsed = Math.max(0, Date.now() - (room.raceStartAt || Date.now()));
  return room.computePositions().map((p) => {
    const pub = room.publicPlayer(p);
    if (pub.finished) {
      pub.totalTimeMs = pub.finishTimeMs;
    } else if (room.state === 'finished') {
      pub.totalTimeMs = elapsed;
    }
    return pub;
  });
}

function emitStandings(room) {
  io.to(room.code).emit('race:standings', { standings: standingsPayload(room) });
}

function startCountdown(room) {
  if (room.state !== 'lobby') return;
  room.state = 'countdown';
  room.countdownValue = 3;
  // Re-seat everyone on the grid by current lobby order so server and clients
  // agree on spawn positions even if players joined/left the lobby earlier.
  room.setGrid();
  emitRoomState(room);
  io.to(room.code).emit('race:countdown', { value: room.countdownValue });

  clearInterval(room.countdownTimer);
  room.countdownTimer = setInterval(() => {
    if (room.state !== 'countdown') {
      clearInterval(room.countdownTimer);
      room.countdownTimer = null;
      return;
    }
    room.countdownValue -= 1;
    if (room.countdownValue > 0) {
      io.to(room.code).emit('race:countdown', { value: room.countdownValue });
      emitRoomState(room);
    } else {
      clearInterval(room.countdownTimer);
      room.countdownTimer = null;
      room.state = 'racing';
      const now = Date.now();
      room.raceStartAt = now;
      room.setGrid();
      for (const p of room.players.values()) {
        p.lapStartMs = now;
        p.lastUpdate = now;
      }
      io.to(room.code).emit('race:go', {
        startAt: now,
        serverNow: now,
        totalLaps: room.totalLaps,
        environment: room.environment,
        pickups: room.pickupSnapshot(now),
        track: {
          totalLength: TRACK.totalLength,
          checkpoints: TRACK.checkpoints,
        },
      });
      emitRoomState(room);
      broadcastRoomList();
    }
  }, 1000);
}

function endRace(room) {
  if (room.state === 'finished') return;
  room.state = 'finished';
  if (room.countdownTimer) {
    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
  }

  const standings = standingsPayload(room);

  // Persist first, then notify clients so their leaderboard refresh sees these rows.
  try {
    const results = Array.from(room.players.values()).map((p) => ({
      name: p.name,
      id: p.id,
      position: p.position,
      totalTimeMs: p.finished ? p.finishTimeMs : (standings.find((s) => s.id === p.id)?.totalTimeMs || 0),
      bestLapMs: p.bestLapMs,
      lapsCompleted: p.lap,
      carColor: p.carColor,
      carId: p.carId,
      driftScore: p.driftScore || 0,
      finished: p.finished,
    }));
    saveRaceResults(room.code, room.mode, results, { environment: room.environment });
  } catch (e) {
    console.error('Failed to save race results', e);
  }

  io.to(room.code).emit('race:finished', {
    standings,
    roomCode: room.code,
    mode: room.mode,
  });
  emitRoomState(room);
  broadcastRoomList();
  try {
    const lb = getLeaderboard();
    io.to(room.code).emit('leaderboard:data', lb);
    io.to('lobby').emit('leaderboard:data', lb);
  } catch (e) {
    console.error('Failed to broadcast leaderboard', e);
  }
  console.log(`[room] finished ${room.code} (${standings.length} players)`);
}

/* ---------------- Socket.IO ---------------- */

function leaveCurrentRoom(sock, reason) {
  const code = sock.data.roomCode;
  if (!code) return;
  const playerId = sock.data.playerId;
  const room = rooms.get(code);
  sock.leave(code);
  sock.data.roomCode = null;
  if (!room) return;
  const player = room.players.get(playerId);
  if (!player) return;
  if (player.socketId && player.socketId !== sock.id) {
    // This socket has been superseded by a newer connection for the same player.
    return;
  }
  player.socketId = null;

  if (room.state === 'racing') {
    // Keep the racer's record so the race can finish and results stay accurate.
    player.connected = false;
    sock.to(code).emit('player:left', { id: playerId, name: player.name, reason });
    if (room.hostId === playerId) {
      const next = connectedPlayers(room)[0];
      room.hostId = next ? next.id : null;
    }
    const connected = connectedPlayers(room);
    if (connected.length === 0) {
      endRace(room);
      scheduleRoomCleanup(code, FINISHED_ROOM_CLEANUP_MS);
    } else if (connected.every((p) => p.finished)) {
      endRace(room);
    } else {
      emitRoomState(room);
    }
    broadcastRoomList();
    return;
  }

  // Lobby, countdown or finished: remove the player completely.
  room.removePlayer(playerId);
  sock.to(code).emit('player:left', { id: playerId, name: player.name, reason });

  if (room.players.size === 0) {
    if (room.countdownTimer) clearInterval(room.countdownTimer);
    room.countdownTimer = null;
    rooms.delete(code);
    broadcastRoomList();
    return;
  }

  if (room.state === 'countdown') {
    if (room.countdownTimer) clearInterval(room.countdownTimer);
    room.countdownTimer = null;
    room.state = 'lobby';
    room.countdownValue = 0;
    for (const p of room.players.values()) p.ready = false;
    io.to(code).emit('race:countdown-cancelled');
  }
  if (room.state === 'finished' && connectedPlayers(room).length === 0) {
    // Only offline racers remain; keep the room briefly for result reconnects,
    // then release it instead of leaking it forever.
    scheduleRoomCleanup(code, FINISHED_ROOM_CLEANUP_MS);
  }
  emitRoomState(room);
  broadcastRoomList();
}

function createRoomForSocket(socket, p = {}) {
  const name = cleanName(p.playerName);
  const roomName = String(p.roomName || 'Race Room').slice(0, 24).trim() || 'Race Room';
  const isPrivate = !!p.isPrivate;
  const totalLaps = Math.max(1, Math.min(10, parseInt(p.totalLaps, 10) || CONFIG.TOTAL_LAPS));
  const maxPlayers = Math.max(2, Math.min(CONFIG.MAX_PLAYERS, parseInt(p.maxPlayers, 10) || CONFIG.MAX_PLAYERS));
  const playerId = cleanPlayerId(p.playerId, socket.id);
  const carId = CONFIG.VEHICLES[p.carId] ? p.carId : 'apex';
  const environment = CONFIG.ENVIRONMENTS[p.environment] ? p.environment : 'neon_city';

  leaveCurrentRoom(socket, 'left');

  let code = makeCode();
  while (rooms.has(code)) code = makeCode();
  const room = new Room({
    code,
    name: roomName,
    mode: 'multiplayer',
    isPrivate,
    hostId: playerId,
    maxPlayers,
    totalLaps,
    environment,
  });
  room.addPlayer(playerId, name, p.carColor, socket.id, carId, appearanceFromPayload(p), p.upgrades);
  rooms.set(code, room);

  socket.join(code);
  socket.data.roomCode = code;
  socket.data.playerId = playerId;
  socket.data.name = name;

  emitRoomState(room);
  broadcastRoomList();
  return { ok: true, room: room.toLobbyInfo(), playerId };
}

io.on('connection', (socket) => {
  console.log('[io] connected', socket.id);
  socket.data.roomCode = null;
  socket.data.playerId = null;
  socket.data.name = 'Racer';
  socket.data._rate = { updateWindow: 0, updateCount: 0, roomWindow: 0, roomCount: 0 };
  // Cap incoming socket payload size (strings AND JSON objects/arrays) to protect low-RAM instances.
  socket.use((packet, next) => {
    const payload = packet[1];
    if (payload != null) {
      let size = 0;
      if (typeof payload === 'string') size = payload.length;
      else if (Buffer.isBuffer(payload)) size = payload.length;
      else {
        try { size = JSON.stringify(payload).length; } catch { return; }
      }
      if (size > 8192) return;
    }
    next();
  });
  const allowRoomEvent = () => {
    const r = socket.data._rate;
    const now = Date.now();
    if (now - r.roomWindow > 5000) { r.roomWindow = now; r.roomCount = 0; }
    r.roomCount += 1;
    return r.roomCount <= MAX_ROOM_EVENTS_PER_5S;
  };

  socket.on('lobby:join', () => {
    socket.join('lobby');
    socket.emit('room:list', getPublicRooms());
    try {
      socket.emit('leaderboard:data', getLeaderboard());
    } catch (e) {
      socket.emit('error:msg', { message: 'Could not load leaderboard.' });
    }
  });

  socket.on('leaderboard:get', () => {
    try {
      socket.emit('leaderboard:data', getLeaderboard());
    } catch (e) {
      socket.emit('error:msg', { message: 'Could not load leaderboard.' });
    }
  });

  socket.on('stats:get', (payload, cb) => {
    try {
      const p = payload || {};
      const playerId = cleanPlayerId(p.playerId, socket.data.playerId || socket.id);
      const name = cleanName(p.name, socket.data.name);
      ack(cb, { ok: true, stats: getPlayerStats(playerId, name) });
    } catch (e) {
      ack(cb, { ok: false, error: 'Could not load player stats.' });
    }
  });

  socket.on('room:create', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    try {
      ack(cb, createRoomForSocket(socket, payload || {}));
    } catch (e) {
      console.error('room:create error', e);
      ack(cb, { ok: false, error: 'Could not create room.' });
    }
  });

  // Public matchmaking: first fill an open public lobby (up to 4 players),
  // otherwise create a new public Quick Match room.
  socket.on('room:quick-match', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    try {
      const p = payload || {};
      const name = cleanName(p.playerName);
      const playerId = cleanPlayerId(p.playerId, socket.id);
      const carId = CONFIG.VEHICLES[p.carId] ? p.carId : 'apex';
      const target = Array.from(rooms.values()).find((r) =>
        !r.isPrivate && r.state === 'lobby' && !r.players.has(playerId) && r.players.size < r.maxPlayers
      );

      if (target) {
        leaveCurrentRoom(socket, 'left');
        const added = target.addPlayer(playerId, name, p.carColor, socket.id, carId, appearanceFromPayload(p), p.upgrades);
        if (added) {
          socket.join(target.code);
          socket.data.roomCode = target.code;
          socket.data.playerId = playerId;
          socket.data.name = name;
          emitRoomState(target);
          broadcastRoomList();
          return ack(cb, { ok: true, room: target.toLobbyInfo(), playerId, matched: true });
        }
      }
      const res = createRoomForSocket(socket, { ...p, isPrivate: false, roomName: 'Quick Match' });
      ack(cb, { ...res, matched: false });
    } catch (e) {
      console.error('room:quick-match error', e);
      ack(cb, { ok: false, error: 'Could not find a match.' });
    }
  });

  socket.on('room:join', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    try {
      const p = payload || {};
      const code = String(p.code || '').toUpperCase().trim();
      const name = cleanName(p.playerName);
      const playerId = cleanPlayerId(p.playerId, socket.id);
      const room = rooms.get(code);

      if (!room) return ack(cb, { ok: false, error: 'Room not found.' });
      if (room.state !== 'lobby') return ack(cb, { ok: false, error: 'Race already started.' });
      if (room.players.has(playerId)) return ack(cb, { ok: false, error: 'You are already in this room.' });
      if (room.players.size >= room.maxPlayers) return ack(cb, { ok: false, error: 'Room is full.' });

      leaveCurrentRoom(socket, 'left');

      const carId = CONFIG.VEHICLES[p.carId] ? p.carId : 'apex';
      const added = room.addPlayer(playerId, name, p.carColor, socket.id, carId, appearanceFromPayload(p), p.upgrades);
      if (!added) return ack(cb, { ok: false, error: 'Room is full.' });

      socket.join(code);
      socket.data.roomCode = code;
      socket.data.playerId = playerId;
      socket.data.name = name;

      emitRoomState(room);
      broadcastRoomList();
      ack(cb, { ok: true, room: room.toLobbyInfo(), playerId });
    } catch (e) {
      console.error('room:join error', e);
      ack(cb, { ok: false, error: 'Could not join room.' });
    }
  });

  // Reconnect into an in-progress or finished race with the stable player id.
  socket.on('room:rejoin', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    try {
      const p = payload || {};
      const code = String(p.code || '').toUpperCase().trim();
      const playerId = cleanPlayerId(p.playerId, socket.data.playerId || socket.id);
      const room = rooms.get(code);

      if (!room) return ack(cb, { ok: false, error: 'Room no longer exists.' });
      const player = room.players.get(playerId);
      if (!player) return ack(cb, { ok: false, error: 'You are no longer in this room.' });

      if (socket.data.roomCode && socket.data.roomCode !== code) {
        leaveCurrentRoom(socket, 'left');
      }

      // If this player id is still attached to an older socket (fast reconnect
      // or page reload), detach that socket so its late "disconnect" can't mark
      // the freshly rejoined player as offline.
      if (player.socketId && player.socketId !== socket.id) {
        const oldSock = io.sockets.sockets.get(player.socketId);
        if (oldSock) {
          oldSock.leave(code);
          oldSock.data.roomCode = null;
          oldSock.data.playerId = null;
        }
      }
      player.socketId = socket.id;

      socket.join(code);
      socket.data.roomCode = code;
      socket.data.playerId = playerId;
      socket.data.name = player.name;

      const wasDisconnected = !player.connected;
      player.connected = true;
      if (room.state === 'racing') {
        // The rejoining client snaps back to our last trusted position, so movement
        // after this timestamp is small and passes anti-teleport validation.
        player.lastUpdate = Date.now();
      }
      if (!room.hostId || !room.players.has(room.hostId)) {
        room.hostId = playerId;
      }

      emitRoomState(room);
      if (room.state === 'racing' && wasDisconnected) {
        // Reliable (not volatile) so opponents are guaranteed to learn that the
        // racer is back and can un-freeze the car; only sent once per rejoin.
        socket.to(code).emit('player:state', room.publicPlayer(player));
      }

      ack(cb, { ok: true, room: room.toLobbyInfo(), playerId });
      if (room.state === 'countdown' && room.countdownValue > 0) {
        socket.emit('race:countdown', { value: room.countdownValue });
      } else if (room.state === 'finished') {
        socket.emit('race:finished', {
          standings: standingsPayload(room),
          roomCode: room.code,
          mode: room.mode,
        });
      }
      console.log(`[room] ${player.name} rejoined ${code}`);
    } catch (e) {
      console.error('room:rejoin error', e);
      ack(cb, { ok: false, error: 'Could not rejoin room.' });
    }
  });

  socket.on('room:leave', (_payload, cb) => {
    leaveCurrentRoom(socket, 'left');
    ack(cb, { ok: true });
  });

  socket.on('room:ready', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    const room = rooms.get(socket.data.roomCode);
    if (!room) return ack(cb, { ok: false, error: 'Not in a room.' });
    if (room.state !== 'lobby') return ack(cb, { ok: false, error: 'Race is already starting.' });
    const playerId = socket.data.playerId;
    room.setReady(playerId, !!(payload && payload.ready));
    emitRoomState(room);
    ack(cb, { ok: true, room: room.toLobbyInfo() });

    // Auto-start when everyone is ready (at least 2 players for multiplayer rooms).
    if (room.allReady() && room.players.size >= 2 && room.state === 'lobby') {
      startCountdown(room);
    }
  });

  socket.on('room:start', (_payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    const room = rooms.get(socket.data.roomCode);
    if (!room) return ack(cb, { ok: false, error: 'Not in a room.' });
    if (room.hostId !== socket.data.playerId) return ack(cb, { ok: false, error: 'Only host can start.' });
    if (room.state !== 'lobby') return ack(cb, { ok: false, error: 'Race is already starting.' });
    if (room.players.size < 1) return ack(cb, { ok: false, error: 'Not enough players.' });
    startCountdown(room);
    ack(cb, { ok: true });
  });

  // High-frequency player state update during a race
  socket.on('player:update', (data) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'racing') return;
    const r = socket.data._rate;
    const now = Date.now();
    if (now - r.updateWindow > 1000) { r.updateWindow = now; r.updateCount = 0; }
    r.updateCount += 1;
    if (r.updateCount > MAX_UPDATES_PER_SEC) return;
    const updated = room.updatePlayerState(socket.data.playerId, data || {});
    if (!updated) return;
    socket.to(room.code).volatile.emit('player:state', updated);
  });

  // Authoritative nitro pickup claim: exactly one collector per pad until respawn.
  socket.on('pickup:collect', (payload, cb) => {
    if (!allowRoomEvent()) return ack(cb, { ok: false, error: 'Too many requests.' });
    try {
      const room = rooms.get(socket.data.roomCode);
      if (!room) return ack(cb, { ok: false, error: 'Not in a room.' });
      const result = room.collectPickup(socket.data.playerId, payload && payload.id);
      if (result.ok) {
        io.to(room.code).emit('pickup:collected', {
          id: result.id,
          playerId: result.playerId,
          x: result.x,
          z: result.z,
          until: result.until,
          respawnInMs: result.respawnInMs,
          nitroGain: result.nitroGain,
        });
      }
      ack(cb, result);
    } catch (e) {
      console.error('pickup:collect error', e);
      ack(cb, { ok: false, error: 'Could not collect pickup.' });
    }
  });

  // Hint that the local car crossed the line. The server still decides whether
  // the lap/finish counts, based on its own checkpoint validation above.
  socket.on('race:finished-client', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'racing') return;
    emitStandings(room);
    const connected = connectedPlayers(room);
    if (connected.length > 0 && connected.every((p) => p.finished)) {
      endRace(room);
    }
  });

  socket.on('room:request-rematch', () => {
    if (!allowRoomEvent()) return;
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.hostId !== socket.data.playerId) return;
    if (room.state === 'countdown') return;
    room.resetForRace();
    emitRoomState(room);
    io.to(room.code).emit('room:rematch');
    broadcastRoomList();
  });

  socket.on('disconnect', (reason) => {
    console.log('[io] disconnected', socket.id, reason);
    leaveCurrentRoom(socket, 'disconnect');
  });
});

// Server-authoritative race tick: broadcast standings (2 Hz) and close timed-out races.
setInterval(() => {
  const now = Date.now();
  for (const room of Array.from(rooms.values())) {
    if (room.state !== 'racing') continue;
    emitStandings(room);

    const connected = connectedPlayers(room);
    if (connected.length === 0) continue;

    const elapsed = now - (room.raceStartAt || now);
    const finished = Array.from(room.players.values()).filter((p) => p.finished && p.finishTimeMs != null);
    const firstFinishAt = finished.length
      ? Math.min(...finished.map((p) => room.raceStartAt + p.finishTimeMs))
      : null;

    const allConnectedFinished = connected.every((p) => p.finished);
    const timedOut = elapsed > MAX_RACE_MS || (firstFinishAt != null && now - firstFinishAt > FINISH_GRACE_MS);
    if (allConnectedFinished || timedOut) {
      endRace(room);
    }
  }
}, 500);

const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => {
  console.log(`Velocity Rush server running on http://${HOST}:${PORT}`);
});
