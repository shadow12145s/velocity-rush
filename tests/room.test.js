const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Room, TRACK } = require('../server/room');
const { getTrackProgress } = require('../server/track');

function makeRoom(opts = {}) {
  const room = new Room({ code: 'TEST1', name: 'Test', mode: 'multiplayer', isPrivate: true, hostId: null, totalLaps: 3, maxPlayers: 6, ...opts });
  room.addPlayer('p_a', 'Alice', '#ff3b3b', 'sock-a');
  room.addPlayer('p_b', 'Bob', '#3b8bff', 'sock-b');
  return room;
}

test('spawn positions are behind the start line and inside track bounds', () => {
  const room = makeRoom();
  const startProgress = TRACK.totalLength;
  for (const p of room.players.values()) {
    const info = getTrackProgress(p.x, p.z);
    assert.ok(info.progress > TRACK.totalLength * 0.95, `spawn progress ${info.progress} should be near the end of the lap`);
    assert.ok(info.distanceToCenter < TRACK.roadWidth / 2, 'spawn must be on the road');
    assert.ok(info.progress <= startProgress);
  }
});

test('first state update at the grid does not falsely credit checkpoint 1', () => {
  const room = makeRoom();
  room.setGrid();
  room.state = 'racing';
  room.raceStartAt = Date.now();
  const p = room.players.get('p_a');
  p.lapStartMs = room.raceStartAt;
  p.lastUpdate = room.raceStartAt;

  const updated = room.updatePlayerState('p_a', { x: p.x, z: p.z, heading: p.heading, speed: 0 });
  assert.ok(updated, 'stationary grid update should be accepted');
  assert.equal(updated.checkpointsHit, 0);
  assert.equal(updated.nextCheckpoint, 1);
  assert.equal(updated.lap, 0);
  assert.equal(updated.finished, false);
});

test('three-lap race finishes on the fourth line crossing (start + 3 laps) and validates in order', () => {
  const room = makeRoom({ totalLaps: 3 });
  room.setGrid();
  room.state = 'racing';
  room.raceStartAt = Date.now() - 50000;
  const p = room.players.get('p_a');
  p.lastUpdate = Date.now();

  const total = TRACK.totalLength;
  let progress = p.progress;
  let finishCrossings = 0;
  // Crossing 1 (from the grid) starts lap 1. Crossing 2 finishes lap 1,
  // crossing 3 finishes lap 2, crossing 4 finishes lap 3 and ends the race.
  const expectedLapAfterCrossing = { 1: 1, 2: 2, 3: 3 };
  const steps = Math.ceil((total * 5) / 4);
  for (let i = 0; i < steps; i++) {
    const next = (progress + 4) % total;
    const crossedLine = progress > total * 0.8 && next < total * 0.2;
    room.checkCheckpoints(p, progress, next);
    progress = next;
    if (crossedLine) {
      finishCrossings++;
      if (finishCrossings <= 3) {
        assert.equal(p.lap, expectedLapAfterCrossing[finishCrossings]);
        assert.equal(p.finished, false, `must not finish after only ${finishCrossings} line crossings`);
      } else if (finishCrossings === 4) {
        assert.equal(p.finished, true, 'must finish on the fourth crossing (start + 3 full laps)');
        assert.equal(p.lap, 3);
        assert.ok(p.finishTimeMs > 0);
        break;
      }
    }
  }
  assert.equal(finishCrossings, 4);
  assert.equal(p.finished, true);
  assert.equal(p.lap, 3);
  assert.equal(p.checkpointsHit, 0);
  assert.equal(p.nextCheckpoint, 1);
  assert.notEqual(p.bestLapMs, null);
  assert.notEqual(p.lastLapMs, null);

  // Finished players are locked out of further updates.
  assert.equal(room.updatePlayerState('p_a', { x: p.x, z: p.z, speed: 10 }), null);
});

test('out-of-order checkpoints do not count', () => {
  const room = makeRoom();
  room.setGrid();
  const p = room.players.get('p_a');
  const total = TRACK.totalLength;
  // Legitimate start-line crossing from the grid: starts lap 1.
  room.checkCheckpoints(p, p.progress, total * 0.05);
  assert.equal(p.lap, 1);
  assert.equal(p.checkpointsHit, 0);
  // Now skip all checkpoints and jump straight to the finish line.
  room.checkCheckpoints(p, total * 0.9, total * 0.05);
  assert.equal(p.checkpointsHit, 0);
  assert.equal(p.lap, 1, 'crossing the finish without checkpoints must not count a lap');
  assert.equal(p.finished, false);
  // Crossing checkpoints out of order (already past cp1) also does nothing.
  room.checkCheckpoints(p, total * 0.28, total * 0.30); // cp2 skipped cp1
  assert.equal(p.checkpointsHit, 0);
  assert.equal(p.nextCheckpoint, 1);
  // In-order checkpoint 1 is credited.
  room.checkCheckpoints(p, total * 0.24, total * 0.26);
  assert.equal(p.checkpointsHit, 1);
  assert.equal(p.nextCheckpoint, 2);
});

test('teleports and off-track positions are rejected without moving the trusted state', () => {
  const room = makeRoom();
  room.setGrid();
  room.state = 'racing';
  room.raceStartAt = Date.now();
  const p = room.players.get('p_a');
  const original = { x: p.x, z: p.z };
  p.lastUpdate = Date.now();

  const ahead = TRACK.points[80]; // ~400 m ahead of the grid
  assert.equal(room.updatePlayerState('p_a', { x: ahead.x, z: ahead.z, heading: 0, speed: 100 }), null);
  assert.equal(p.x, original.x);
  assert.equal(p.z, original.z);

  // Inside the speed window but far outside the barriers.
  const offTrack = room.updatePlayerState('p_a', { x: p.x + 60, z: p.z + 60, heading: 0, speed: 100 });
  assert.equal(offTrack, null);
  assert.equal(p.x, original.x);
  assert.equal(p.z, original.z);

  assert.equal(room.updatePlayerState('p_a', { x: NaN, z: 0, speed: 0 }), null);
  assert.equal(room.updatePlayerState('p_a', { x: Infinity, z: 0, speed: 0 }), null);

  // A small legitimate move is still accepted.
  const ok = room.updatePlayerState('p_a', { x: p.x + 0.5, z: p.z, heading: p.heading, speed: 5 });
  assert.ok(ok);
  assert.equal(ok.x, original.x + 0.5);
});

test('setGrid reseats players by lobby order even after someone left', () => {
  const room = makeRoom();
  room.addPlayer('p_c', 'Cara', '#3dff8b', 'sock-c');
  room.removePlayer('p_b');
  room.addPlayer('p_d', 'Dan', '#ffd23b', 'sock-d');
  // p_d may have landed on the same spawn index p_c occupies; setGrid fixes it.
  room.setGrid();
  const a = room.players.get('p_a');
  const c = room.players.get('p_c');
  const d = room.players.get('p_d');
  const dist = (u, v) => Math.hypot(u.x - v.x, u.z - v.z);
  assert.ok(dist(a, c) > 3 && dist(a, d) > 3 && dist(c, d) > 3);
  for (const p of [a, c, d]) {
    assert.ok(getTrackProgress(p.x, p.z).distanceToCenter < TRACK.roadWidth / 2);
    assert.ok(p.progress > TRACK.totalLength * 0.9);
  }
});

test('reversing at the grid or across checkpoints never credits progress or laps', () => {
  const room = makeRoom({ totalLaps: 3 });
  room.setGrid();
  room.state = 'racing';
  room.raceStartAt = Date.now() - 10000;
  const p = room.players.get('p_a');
  const total = TRACK.totalLength;
  p.lastUpdate = Date.now();

  // Simulate the real exploit: wiggle backward a few metres after the start.
  // Previously the wrap-around branch credited every checkpoint <= newProgress.

  let prog = p.progress;
  const back = (delta) => {
    const next = (prog - delta + total) % total;
    room.checkCheckpoints(p, prog, next);
    prog = next;
  };
  for (let i = 0; i < 20; i++) back(3);
  assert.equal(p.checkpointsHit, 0, 'reversing must not credit checkpoints');
  assert.equal(p.nextCheckpoint, 1);
  assert.equal(p.lap, 0);

  // Driving forward over the start line now only starts lap 1 — no false lap.
  room.checkCheckpoints(p, prog, (p.progress + 40) % total);
  assert.equal(p.lap, 1);
  assert.equal(p.checkpointsHit, 0, 'no checkpoint was crossed forward yet');
  assert.equal(p.finished, false);

  // Reversing over checkpoint 1 (320m -> 300m) must not credit it either.
  const cp1 = TRACK.checkpoints[0].dist;
  room.checkCheckpoints(p, cp1 + 8, cp1 - 8);
  assert.equal(p.checkpointsHit, 0);
  assert.equal(p.nextCheckpoint, 1);

  // Forward crossing credits it exactly once; staying beyond it or wiggling
  // back and forth over it again does not double-credit.
  room.checkCheckpoints(p, cp1 - 8, cp1 + 8);
  assert.equal(p.checkpointsHit, 1);
  assert.equal(p.nextCheckpoint, 2);
  room.checkCheckpoints(p, cp1 + 8, cp1 - 8);
  room.checkCheckpoints(p, cp1 - 8, cp1 + 8);
  assert.equal(p.checkpointsHit, 1, 'only the expected next checkpoint can be credited');
  assert.equal(p.nextCheckpoint, 2);

  // Backward wrap across the start line heading the wrong way does nothing.
  room.checkCheckpoints(p, 100, total - 100);
  assert.equal(p.checkpointsHit, 1);
  assert.equal(p.lap, 1);

  // Forward wrap across the finish line without checkpoints 2 and 3 does nothing.
  room.checkCheckpoints(p, total - 30, 30);
  assert.equal(p.lap, 1);
  assert.equal(p.finished, false);

  // A single implausible forward jump (more than half the track) is not a crossing.
  room.checkCheckpoints(p, 0, total * 0.6);
  assert.equal(p.checkpointsHit, 1, 'jumps beyond half the lap cannot credit checkpoints');
  assert.equal(p.lap, 1);
});

test('host transfer and readiness', () => {
  const room = makeRoom();
  assert.equal(room.hostId, 'p_a');
  assert.equal(room.allReady(), false);
  room.setReady('p_a', true);
  room.setReady('p_b', true);
  assert.equal(room.allReady(), true);
  room.removePlayer('p_a');
  assert.equal(room.hostId, 'p_b');
  // resetForRace clears readiness and race state
  room.resetForRace();
  assert.equal(room.state, 'lobby');
  assert.equal(room.raceStartAt, null);
  assert.equal(Array.from(room.players.values()).every((p) => p.ready === false), true);
});

test('rematch drops disconnected ghosts and host falls back to a connected driver', () => {
  const room = makeRoom();
  room.addPlayer('p_c', 'Cara', '#3dff8b', 'sock-c');
  room.setGrid();
  room.state = 'racing';
  room.raceStartAt = Date.now() - 5000;
  room.players.get('p_b').connected = false; // dropped mid-race
  room.players.get('p_a').ready = true;
  room.players.get('p_c').ready = true;
  assert.equal(room.allReady(), false, 'offline racers must block all-ready');

  // p_b was inserted before p_c; host transfer must skip the offline p_b.
  room.removePlayer('p_a');
  assert.equal(room.hostId, 'p_c');

  room.resetForRace();
  assert.deepEqual(Array.from(room.players.keys()), ['p_c'], 'offline ghost is pruned on rematch');
  assert.equal(room.state, 'lobby');
  assert.equal(room.hostId, 'p_c');
  assert.equal(room.raceStartAt, null);
  assert.equal(room.players.get('p_c').ready, false);
  assert.ok(getTrackProgress(room.players.get('p_c').x, room.players.get('p_c').z).progress > TRACK.totalLength * 0.95);
});
