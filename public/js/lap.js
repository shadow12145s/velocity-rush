/**
 * Shared forward-only checkpoint / lap / finish detection.
 * Used by both the local player (Game) and AI racers so they follow the exact
 * same rule as server/room.js: grid behind line -> start crossing -> ordered
 * checkpoints 1..3 -> finish crossing, never crediting reverse movement.
 */
export function checkLapCrossing(p, newProgress, track, opts = {}) {
  const prev = opts.prevProgress != null ? opts.prevProgress : newProgress;
  const total = track.totalLength;
  const forwardDelta = (((newProgress - prev) % total) + total) % total;
  const crossedForward = (target) => {
    if (forwardDelta <= 0 || forwardDelta >= total / 2) return false;
    const toTarget = (((target - prev) % total) + total) % total;
    return toTarget > 0 && toTarget <= forwardDelta;
  };

  const events = { checkpoint: false, lap: 0, lapTimeMs: null, newBest: false, finished: false, startLap1: false };

  const cp = (track.checkpoints || []).find((c) => c.id === p.nextCheckpoint);
  if (cp && crossedForward(cp.dist)) {
    p.nextCheckpoint += 1;
    p.checkpointsHit += 1;
    events.checkpoint = true;
    if (p.nextCheckpoint > track.checkpoints.length) p.nextCheckpoint = 0;
  }

  const crossedFinish = crossedForward(0);
  if (crossedFinish && p.nextCheckpoint === 0 && p.checkpointsHit >= track.checkpoints.length) {
    const now = Date.now();
    if (p.lap === 0) {
      p.lap = 1;
      p.lapStartMs = opts.raceStartAt || now;
      events.startLap1 = true;
    } else {
      const lapTime = now - (p.lapStartMs || opts.raceStartAt || now);
      p.lastLapMs = lapTime;
      if (p.bestLapMs == null || lapTime < p.bestLapMs) {
        p.bestLapMs = lapTime;
        events.newBest = true;
      }
      p.lap += 1;
      p.lapStartMs = now;
      events.lap = p.lap;
      events.lapTimeMs = lapTime;
    }
    p.checkpointsHit = 0;
    p.nextCheckpoint = 1;

    const totalLaps = opts.totalLaps != null ? opts.totalLaps : 99;
    if (p.lap > totalLaps) {
      p.finished = true;
      p.finishTimeMs = now - (opts.raceStartAt || now);
      p.lap = totalLaps;
      events.finished = true;
    }
  } else if (crossedFinish && p.lap === 0 && p.nextCheckpoint === 1 && p.checkpointsHit === 0) {
    p.lap = 1;
    p.lapStartMs = opts.raceStartAt || Date.now();
    events.startLap1 = true;
  }
  return events;
}
