const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const CONFIG = require('../shared/config');

const defaultDbPath = path.join(__dirname, '..', 'data', 'velocity-rush.db');
const dbPath = process.env.VR_DB_PATH || defaultDbPath;
if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

const db = new DatabaseSync(dbPath);

// Low-memory friendly SQLite settings: WAL keeps writes small and concurrent,
// NORMAL sync avoids an fsync per race result, and a 2 MB page cache caps
// SQLite's resident memory on ~512 MB Render instances.
try {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -2000; PRAGMA temp_store = MEMORY;');
} catch (e) {
  console.warn('[db] PRAGMA tuning skipped:', e.message);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS race_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT,
    mode TEXT,
    player_name TEXT NOT NULL,
    player_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    total_time_ms INTEGER NOT NULL,
    best_lap_ms INTEGER,
    laps_completed INTEGER NOT NULL,
    car_color TEXT,
    finished INTEGER NOT NULL DEFAULT 0,
    car_id TEXT,
    environment TEXT,
    drift_score INTEGER NOT NULL DEFAULT 0,
    xp_awarded INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_results_time ON race_results(total_time_ms);
  CREATE INDEX IF NOT EXISTS idx_results_player ON race_results(player_name);
  CREATE INDEX IF NOT EXISTS idx_results_player_id ON race_results(player_id);

  CREATE TABLE IF NOT EXISTS player_stats (
    player_id TEXT PRIMARY KEY,
    player_name TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    races INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    podiums INTEGER NOT NULL DEFAULT 0,
    best_lap_ms INTEGER,
    best_total_ms INTEGER,
    total_drift_score INTEGER NOT NULL DEFAULT 0,
    car_id TEXT,
    car_color TEXT,
    environment TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_stats_xp ON player_stats(xp DESC);
`);

// Lightweight migrations for databases created by earlier versions.
const resultCols = db.prepare('PRAGMA table_info(race_results)').all();
for (const [col, decl] of [
  ['finished', 'INTEGER NOT NULL DEFAULT 0'],
  ['car_id', 'TEXT'],
  ['environment', 'TEXT'],
  ['drift_score', 'INTEGER NOT NULL DEFAULT 0'],
  ['xp_awarded', 'INTEGER NOT NULL DEFAULT 0'],
]) {
  if (!resultCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE race_results ADD COLUMN ${col} ${decl}`);
  }
}

const insertResult = db.prepare(`
  INSERT INTO race_results
    (room_code, mode, player_name, player_id, position, total_time_ms, best_lap_ms,
     laps_completed, car_color, finished, car_id, environment, drift_score, xp_awarded)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const upsertStats = db.prepare(`
  INSERT INTO player_stats
    (player_id, player_name, xp, level, races, wins, podiums, best_lap_ms, best_total_ms,
     total_drift_score, car_id, car_color, environment, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  ON CONFLICT(player_id) DO UPDATE SET
    player_name = excluded.player_name,
    xp = player_stats.xp + excluded.xp,
    level = excluded.level,
    races = player_stats.races + excluded.races,
    wins = player_stats.wins + excluded.wins,
    podiums = player_stats.podiums + excluded.podiums,
    best_lap_ms = CASE WHEN excluded.best_lap_ms IS NOT NULL AND
      (player_stats.best_lap_ms IS NULL OR excluded.best_lap_ms < player_stats.best_lap_ms)
      THEN excluded.best_lap_ms ELSE player_stats.best_lap_ms END,
    best_total_ms = CASE WHEN excluded.best_total_ms IS NOT NULL AND
      (player_stats.best_total_ms IS NULL OR excluded.best_total_ms < player_stats.best_total_ms)
      THEN excluded.best_total_ms ELSE player_stats.best_total_ms END,
    total_drift_score = player_stats.total_drift_score + excluded.total_drift_score,
    car_id = COALESCE(excluded.car_id, player_stats.car_id),
    car_color = COALESCE(excluded.car_color, player_stats.car_color),
    environment = COALESCE(excluded.environment, player_stats.environment),
    updated_at = datetime('now')
`);

const topLeaderboardStmt = db.prepare(`
  SELECT
    player_id,
    MAX(player_name) as player_name,
    MIN(total_time_ms) as best_total_ms,
    MIN(best_lap_ms) as best_lap_ms,
    COUNT(*) as races,
    SUM(CASE WHEN position = 1 AND finished = 1 THEN 1 ELSE 0 END) as wins,
    (SELECT r2.car_color FROM race_results r2 WHERE r2.player_id = race_results.player_id ORDER BY r2.id DESC LIMIT 1) as car_color
  FROM race_results
  WHERE laps_completed > 0 AND finished = 1
  GROUP BY player_id
  ORDER BY wins DESC, best_total_ms ASC
  LIMIT 20
`);

const recentResultsStmt = db.prepare(`
  SELECT player_name, position, total_time_ms, best_lap_ms, laps_completed, car_color, mode, finished, created_at
  FROM race_results
  ORDER BY id DESC
  LIMIT 20
`);

const xpRankStmt = db.prepare(`
  SELECT player_id, player_name, xp, level, races, wins, podiums, best_lap_ms, car_color, environment
  FROM player_stats
  ORDER BY xp DESC
  LIMIT 20
`);

const playerStatsByIdStmt = db.prepare(`
  SELECT * FROM player_stats WHERE player_id = ? LIMIT 1
`);

const playerStatsByNameStmt = db.prepare(`
  SELECT * FROM player_stats WHERE player_name = ? ORDER BY updated_at DESC LIMIT 1
`);

function saveRaceResults(roomCode, mode, results, meta = {}) {
  db.exec('BEGIN');
  try {
    for (const r of results) {
      const laps = r.lapsCompleted || 0;
      const finished = !!r.finished;
      const xp = CONFIG.xpForResult({
        position: r.position || 4,
        finished,
        lapsCompleted: laps,
        driftScore: r.driftScore || 0,
        mode,
      });
      const totalTimeMs = Math.max(0, Math.round(r.totalTimeMs || 0));
      const bestLapMs = r.bestLapMs != null ? Math.round(r.bestLapMs) : null;
      const carColor = r.carColor || '#00e5ff';
      const carId = r.carId || meta.carId || null;
      const environment = meta.environment || null;

      insertResult.run(
        roomCode,
        mode,
        r.name,
        r.id,
        r.position,
        totalTimeMs,
        bestLapMs,
        laps,
        carColor,
        finished ? 1 : 0,
        carId,
        environment,
        Math.max(0, Math.round(r.driftScore || 0)),
        xp
      );

      // Upsert persistent profile stats once per player per race result.
      // Every saved result counts as a race, including DNF/disconnected racers.
      upsertStats.run(
        r.id,
        r.name,
        xp,
        CONFIG.levelForXp(xp), // recomputed below against accumulated XP
        1,
        finished && r.position === 1 ? 1 : 0,
        finished && r.position <= 3 ? 1 : 0,
        bestLapMs,
        finished ? totalTimeMs : null,
        Math.max(0, Math.round(r.driftScore || 0)),
        carId,
        carColor,
        environment
      );
    }
    // Keep level consistent with accumulated XP across all races.
    const ids = [...new Set(results.map((r) => r.id))];
    const getXp = db.prepare('SELECT xp FROM player_stats WHERE player_id = ?');
    const setLevel = db.prepare('UPDATE player_stats SET level = ? WHERE player_id = ?');
    for (const id of ids) {
      const row = getXp.get(id);
      if (row) setLevel.run(CONFIG.levelForXp(row.xp), id);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function getLeaderboard() {
  return {
    top: topLeaderboardStmt.all(),
    recent: recentResultsStmt.all(),
    xpTop: xpRankStmt.all(),
  };
}

function getPlayerStats(playerId, name) {
  const pid = String(playerId || '').trim();
  let row = pid ? playerStatsByIdStmt.get(pid) : null;
  if (!row && !pid) {
    const clean = String(name || '').trim();
    if (clean) row = playerStatsByNameStmt.get(clean);
  }
  if (!row) return null;
  return { ...row, level: CONFIG.levelForXp(row.xp) };
}

module.exports = { saveRaceResults, getLeaderboard, getPlayerStats, dbPath };
