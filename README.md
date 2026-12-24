# VELOCITY RUSH 5.1 — Next-Gen Futuristic Racing

A browser-based, dark-futuristic neon arcade racing game built with **Three.js/WebGL**, **Node.js/Express**, **Socket.IO** and **SQLite**. Ten hand-built vehicles across six classes, five living environments, four camera modes (3D chase, FPV cockpit, hood, 2D top-down), full garage customization and performance tuning, drift scoring, AI grids, real 4-player online multiplayer, persistent XP/levels and a global leaderboard.

---


## 5.1 Visual and performance refresh

- Higher-detail High/Ultra world density, particle density and shadow resolution.
- ACES filmic tone mapping for a richer highlight and neon-light response.
- Balanced 1.5x pixel-ratio cap on 4 GB Android devices to preserve clarity without overloading memory.
- WebGL stencil buffer disabled to reduce framebuffer memory use.

## 5.0 UI refresh

- Premium next-gen cyan/electric-blue visual pass across the main menu and navigation.
- New featured-machine showroom card with a CSS-rendered Apex GT silhouette and direct Garage shortcut.
- Refined glass panels, neon focus/hover states, buttons, and mobile sizing.
- Existing race engine, controls, modes, garage systems, multiplayer protocol and saved profile format are preserved.

## 0. VELOCITY RUSH 4.0 Upgrade (current release)

The sections below document the 3.0 foundation that 4.0 extends in place; this section lists what 4.0 adds or changes.

| Area | 4.0 upgrade |
|---|---|
| UI design | Deep-black / dark-graphite / electric-blue / bright-cyan palette with subtle neon gradients, glassmorphism (`backdrop-filter`) panels, neon borders, a fixed **7-item bottom navigation bar**, home quick tiles, and dedicated **Car Collection** and **Graphics / World** dashboards. Responsive for desktop and Android landscape; the existing 3.0 screens, HUD and controls remain. |
| Vehicles | **10 distinct 3D cars** in 6 classes: Sports (`VR-01 APEX`), Supercar (`VR-02 PHANTOM`), Drift (`VR-03 VORTEX`), Muscle (`VR-04 TITAN`), Racing (`VR-05 PULSE`), Hypercar (`VR-06 SPECTRE`), plus `VR-07 NOMAD`, `VR-08 DRIFT-X`, `VR-09 AERO` and `VR-10 NOVA`. Each has its own stats, mass, shape details, silhouette category features and synthesized engine profile. |
| Garage | Category tabs + full customization: 8 paint colours, 4 finishes (gloss/metallic/matte/chrome), 4 stripes, 3 wheel styles, 3 spoilers, 4 racing decals (none / race number / chevron / plasma), 8 underglow colours, 6 rim colours, 5 headlight and 4 taillight colours, 4 window tints. **6 upgrade parts (engine, acceleration, top speed, nitro, handling, braking), levels 0–5**, applied through `getUpgradedVehicle()` so they change real top speed, acceleration, grip, braking and nitro; saved in `vr_profile` and visible to other players. |
| Physics | Nitro depletion lockout + trickle recharge (holding nitro at zero no longer flaps forever), drift-intensity signal for tire screech, mass-aware car-to-car collisions, and anti-stuck recovery when pinned nose-first against a barrier. |
| Sound | 10 per-car `ENGINE_PROFILES`, continuous engine/sub/harmonic voice, road and tire noise, drift screech, nitro exhaust hiss, collision/pickup/gear/countdown/GO/lap/finish/UI SFX and ambient synthwave loop; independent master/SFX/music buses, gesture-gated unlock and source cap. |
| Racing / HUD | Live **CURRENT LAP** timer beside best/last lap, current-lap start timestamp synced in multiplayer standings, checkered start/finish strip framed by neon rails and glowing pillars, finish sparkle bursts + finish sting. |
| Controls | Keyboard, multi-touch Android landscape controls (scroll blocking, pointer cancellation), plus a standard-mapping **gamepad adapter** (`public/js/gamepad.js`: triggers/sticks/D-pad/bumpers/Start/Back) with edge-triggered pause, camera and zoom. |
| Multiplayer | Vehicle, sanitized `appearance` (including decals) and `upgrades` sync on join/lobby/room state; remote car mesh rebuilds when appearance changes; authoritative nitro pickups with a single collector per pad, `pickup:collected` broadcast, and mass/lap timing in player state. |
| Performance / safety | SQLite WAL + `NORMAL` sync + 2 MB cache; `/api/health` RAM/room/socket probe; 8 KB Socket.IO payload cap; 40 updates/s per-client player rate limit; 30 room events/5 s limit; canvas/resource disposal and adaptive graphics/quality presets. |

### 4.0 deployment on Render (single Web Service + persistent disk)

Use the included `render.yaml` (Blueprint) or create a Web Service manually:

1. Runtime: **Node** (`node >= 22.5`, uses native `node:sqlite`), Region: any.
2. Build command: `npm install`
3. Start command: `npm start` (binds `PORT` provided by Render)
4. Health check path: `/api/health` (returns `{ ok: true, version: "4.0.0", rssMB, heapUsedMB, rooms, connectedSockets }`)
5. Add a **Persistent Disk** mounted at `/data` and set `VR_DB_PATH=/data/velocity-rush.db` so SQLite race results and player stats survive deploys/restarts. Without a disk, the DB lives in the ephemeral container filesystem and resets on restart.
6. Socket.IO works over Render's HTTPS/WSS proxy automatically (WebSocket upgrade is supported); keep a single instance — rooms and countdown timers are in process memory, so horizontal scaling would require sticky sessions/shared adapter.
7. Set `npm run dev` only locally; production uses `npm start`. No API keys or external assets are required.

### 4.0 verification performed

- `npm test`: **40/40 passing** (`tests/room.test.js`, `client-logic.test.js`, `integration.test.js`, `v3.test.js`, `v4.test.js`, `fullscreen-viewport.test.js`).
- Syntax checks: `node --check` on all CommonJS server/shared/test files and ESM syntax check on all `public/js/*.js` modules.
- Static UI audit: no duplicate HTML IDs; every element ID referenced in `main.js` exists; every `data-screen` / `data-back` target resolves to an existing screen; every button is wired (two fullscreen buttons via `data-fullscreen-toggle`).
- HTTP smoke against the local server.
- **Not verified in this environment:** real browser/WebGL visuals, GPU frame rates, device RAM, audio output, Android multi-touch and live Fullscreen API behavior, and live Render deployment. These require a real browser/device and Render dashboard access.

---

## 1. What's New in 3.0

| Area | 3.0 upgrade |
|---|---|
| Visual direction | Dark neon blue/cyan theme (`#00e5ff` primary, `#ff2bd6` secondary), animated neon menu backdrop, glowing HUD/speedometer, redesigned panels, buttons, garage and results overlays |
| Environments | 5 selectable worlds — Neon Cyber City, Futuristic Highway, Digital Night Circuit, Mountain Tech Road, Industrial Cyber Track — each with its own scenery generator, sky/fog/light palette, wetness and reflections |
| Weather & time | Auto day/night cycle (~10 min), manual time-of-day lock, auto/clear/rain/storm weather, wet road reflections, rain particle system, fog |
| Garage | 5 vehicles (`apex`, `phantom`, `vortex`, `titan`, `pulse`) with distinct physics, live 3D WebGL showroom preview (drag to rotate), 8 neon paints, 3 wheel styles (spoke/turbine/disc), 3 spoilers (none/lip/wing), live stat bars |
| Physics | Progressive throttle/brake/reverse, speed-sensitive steering, lateral slip model with tire friction, handbrake drift with combo scoring, weight transfer (pitch/roll), suspension, nitro tank + cooldown, barrier reflection, soft world bounds, car-to-car collisions, NaN guards |
| Cameras | 4 camera modes (`3d`, `fpv`, `hood`, `2d`) sharing one simulation; 0.8 s cubic-eased transitions, speed/nitro FOV, controlled shake |
| Modes | Single Player, Online Multiplayer, Private Room, Quick Match, Time Trial, Drift Challenge (90 s), Practice, AI Racing (3 AI drivers) |
| Multiplayer | Server-authoritative rooms of up to **4** racers; public/private rooms; quick match auto-fills open public lobbies then opens a fresh one; room codes; live standings; disconnect/reconnect/takeover; rematch |
| Progression | Persistent `player_stats` (XP, level, races, wins, podiums, best lap/race, drift totals, vehicle, environment), XP rewards by position/mode/drift, `/api/stats`, XP ranking on the leaderboard, results screen reward cards |
| Audio | Master/SFX/music buses with live volume sliders, synthesized engine + sub oscillator, skid/tire noise voice, gear-shift, nitro, collisions, UI, countdown/GO, checkpoint/lap/finish, ambient synthwave music loop (respects browser autoplay rules) |
| Mobile | Landscape layout, on-screen steering/gas/brake/drift/nitro/view/pause, touch-mode compact HUD, adaptive pixel ratio/shadows/particles, lazy garage WebGL context |

---

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | HTML5, CSS3, ES2020+ ES Modules, Three.js r160 (vendored at `public/vendor/three.module.js`), WebGL, WebAudio API, Canvas 2D minimap |
| Backend | Node.js 22.5+ (`node:sqlite`), Express 4, Socket.IO 4 |
| Database | SQLite via `node:sqlite` (`DatabaseSync`) — default `data/velocity-rush.db` |
| Transport | Socket.IO (WebSocket preferred, HTTP long-polling fallback) |
| Assets | Procedural geometry, canvas-generated road texture, synthesized audio — no external downloads required |
| Tests | `node:test` + `socket.io-client` (devDependency) |

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP + Socket.IO listen port (binds all interfaces) |
| `VR_DB_PATH` | `data/velocity-rush.db` (relative to `server/..`) | SQLite file path; `:memory:` uses an in-memory DB. Parent directory is created automatically |

No API keys, CDN accounts or external services are required.

---

## 3. Architecture

```
┌──────────────────────────────── BROWSER ────────────────────────────────┐
│  UI layer (public/js/main.js)                                           │
│   Menus · Multiplayer/Quick Match · Lobby · Garage · Leaderboard ·      │
│   Settings · Profile · HUD · Pause · Results · Touch controls           │
│        │                        │                        │              │
│  ┌─────▼──────────────┐  ┌──────▼─────────┐  ┌───────────▼───────────┐  │
│  │ Game (game.js)     │  │ garage.js      │  │ network.js            │  │
│  │  physics.js        │  │  lazy 3D       │  │  Socket.IO client     │  │
│  │  camera.js         │  │  showroom      │  │  ack timeouts         │  │
│  │  lap.js            │  │  car.js        │  │  auto room:rejoin     │  │
│  │  ai.js             │  └────────────────┘  └───────────┬───────────┘  │
│  │  environments.js   │  audio.js (WebAudio buses/music) │              │
│  │  effects.js        │  state.js (profile/settings)     │              │
│  │  track.js · car.js │  config.js (ESM bridge)          │              │
│  └────────────────────┘                                  │              │
└──────────────────────────────────────────────────────────┼──────────────┘
                                                           │ WebSocket
┌──────────────────────────── NODE.JS SERVER ──────────────▼──────────────┐
│ server/index.js — Express static + REST + Socket.IO, rooms Map,         │
│                   4-player cap, quick match, countdown, 2 Hz standings  │
│   ├── server/room.js  Room state, grid, validation, checkpoints/laps,   │
│   │                   drift rate limit, positions                       │
│   ├── server/track.js Canonical 240-point track (1253.71 m), checkpoints│
│   └── server/db.js    SQLite schema/migration, race_results,            │
│                       player_stats, leaderboard queries                 │
│ shared/config.js — canonical UMD config loaded by server (require)      │
│                    and browser (<script src="/shared/config.js">)       │
└──────────────────────────────────────────────────────────────────────────┘
```

**Authority model**

- Multiplayer: clients simulate their own car and send `player:update` at ~15 Hz (`x, z, heading, speed, nitroActive, driftScore`). The server rejects teleports (`> 100 m/s × dt × 1.2 + 5 m`), off-track positions, out-of-order checkpoint crossings, backward crossings and excessive drift-score growth (`≤ 1400 × dt` per update). Laps, finish order and times are computed from validated forward progress; standings broadcast at 2 Hz; final results are persisted once inside a transaction and broadcast.
- Solo modes: physics/laps run client-side; `POST /api/solo-result` applies plausibility checks (finite time, 1–99 laps, minimum lap time `trackLength / 100 m/s`, best-lap sanity) and sanitises metadata (`carId`, `environment`, `carColor`, `driftScore`, `opponents`, `position`) before persistence.
- Shared config: `shared/config.js` is the single source of truth for vehicles, environments, modes, camera modes, graphics presets and XP/level math. The server loads it with `require('../shared/config')`; the browser loads it as a classic script (`window.VR_CONFIG`) and re-exports it through the ESM bridge `public/js/config.js`.

---

## 4. Folder Structure

```
velocity-rush/
├── package.json                  # v4.0.0, scripts: start / dev / test
├── README.md
├── shared/
│   └── config.js                 # UMD canonical config: VEHICLES, ENVIRONMENTS, MODES, CAMERA_MODES,
│                                 # GRAPHICS_PRESETS, XP/level helpers, MAX_PLAYERS=4, DRIFT_DURATION_MS
├── server/
│   ├── index.js                  # Express + Socket.IO, REST API, quick match, countdown, room lifecycle, persistence
│   ├── room.js                   # Room class (max 4), grid, movement validation, checkpoints/laps/finish, drift cap
│   ├── track.js                  # Canonical track (240 points, length ≈ 1253.71 m, checkpoints at 25/50/75 %)
│   └── db.js                     # SQLite schema + migrations, saveRaceResults, player_stats, leaderboard, getPlayerStats
├── public/
│   ├── index.html                # All screens, HUD, touch controls, results/pause overlays, loaders
│   ├── css/style.css             # Neon blue/cyan theme, responsive + touch-mode layout
│   ├── vendor/three.module.js    # Three.js r160 vendored ES module
│   └── js/
│       ├── main.js               # Boot + UI wiring: navigation, quick match, lobby, garage, settings, HUD, results, pause
│       ├── game.js               # Game loop, renderer, physics integration, AI, cameras, remote cars, minimap, HUD data, solo submit
│       ├── physics.js            # VehiclePhysics: accel/brake/reverse, steering, slip/friction, drift score, suspension, nitro, collisions
│       ├── camera.js             # CameraRig: 3d / fpv / hood / 2d, 0.8 s transitions, shake, CAMERA_LABELS
│       ├── lap.js                # Shared forward-only lap/checkpoint crossing logic
│       ├── ai.js                 # AIRacer + AI_PROFILES (NOVA, FLUX, KILO) using real VehiclePhysics
│       ├── environments.js       # 5 world builders (scenery, sky, road texture, neon borders, wet reflections, time-of-day)
│       ├── effects.js            # EffectsManager: rain, speed streaks, drift sparks, ambient motes, nitro flames; quality scaling
│       ├── track.js              # Track group builder using environments + fallback track; getTrackProgress
│       ├── car.js                # Procedural sports car mesh builder, vehicle shapes, wheel styles, spoilers, wheel animation, dispose
│       ├── garage.js             # GaragePreview WebGL showroom + vehicle selector renderer
│       ├── audio.js              # Audio buses, engine/skid voices, SFX, synthwave music loop, volume application
│       ├── network.js            # Socket.IO wrapper: ack timeouts, stable player id, quickMatch, getStats, auto rejoin
│       ├── config.js             # ESM bridge over globalThis.VR_CONFIG
│       └── state.js              # Profile/settings/local stats defaults + persistence, formatting, device + id helpers
├── tests/
│   ├── room.test.js              # 9 unit tests (grid, checkpoints, laps/finish, anti-cheat, reverse, host transfer, ghost cleanup)
│   ├── client-logic.test.js      # 13 tests (real client modules in Node: render, laps, physics, cameras x4, quality, garage, network client)
│   ├── integration.test.js       # 5 end-to-end server/socket tests (static, lobby, 2P race, reconnect, full 4P race)
│   └── v3.test.js                # 4 tests (config, XP/levels, /api/solo-result + /api/stats persistence, quick match 4-player + drift rate limit)
└── data/
    └── velocity-rush.db          # Created at runtime
```

### Modified / new files relative to the v1 baseline

- **New:** `shared/config.js`, `public/js/config.js`, `public/js/physics.js`, `public/js/camera.js`, `public/js/lap.js`, `public/js/ai.js`, `public/js/environments.js`, `public/js/effects.js`, `public/js/garage.js`, `tests/v3.test.js`.
- **Rewritten/heavily upgraded:** `public/js/game.js`, `public/js/track.js`, `public/js/car.js`, `public/js/audio.js`, `public/js/main.js`, `public/js/state.js`, `public/js/network.js`, `public/index.html`, `public/css/style.css`, `server/index.js`, `server/room.js`, `server/db.js`, `package.json`, `tests/client-logic.test.js`, `README.md`.
- **Unchanged:** `server/track.js`, `public/vendor/three.module.js`.
- The original v1 source was backed up before edits (outside the project tree).

---

## 5. Backend

### REST API

| Method & path | Purpose |
|---|---|
| `GET /` | Static client from `public/` |
| `GET /shared/config.js` | Canonical config (served statically from `/shared`) |
| `GET /api/config` | Canonical config as JSON |
| `GET /api/track` | Track points, total length, checkpoints, road width |
| `GET /api/leaderboard` | `{ top, recent, xpTop }` — top 20 drivers by wins/best time, 20 latest results, top 20 XP |
| `GET /api/stats?playerId=...&name=...` | Persistent `player_stats` row for that driver (or `null`) |
| `POST /api/solo-result` | Body `{ name, playerId, totalTimeMs, bestLapMs, lapsCompleted, mode, carColor, carId, environment, driftScore, position, opponents }`. Sanitises and validates, saves, broadcasts `leaderboard:data`, returns `{ ok, leaderboard, stats }` |

### Socket.IO protocol

**Client → server** (callback-style events are acknowledged; client times out after 6 s):

| Event | Payload | Notes |
|---|---|---|
| `lobby:join` | – | Subscribes to open-room list |
| `leaderboard:get` | – | Requests `leaderboard:data` |
| `stats:get` | `{ playerId, name }` | Ack `{ ok, stats }` |
| `room:quick-match` | `{ playerName, playerId, carColor, carId, totalLaps, maxPlayers }` | Joins first open public lobby with space (max 4), else creates a new public "Quick Match" room. Ack `{ ok, room, playerId, matched }` |
| `room:create` | `{ playerName, playerId, roomName, isPrivate, maxPlayers, totalLaps, environment, carColor, carId }` | `maxPlayers` clamped 2–4, laps clamped 1–10; environment/carId validated |
| `room:join` | `{ code, playerName, playerId, carColor, carId }` | Capacity/duplicate/state checks |
| `room:rejoin` | `{ code, playerId }` | Reconnect path; returns room + replays results for finished rooms |
| `room:leave` | – | Leaves; host migrates; countdown cancels if racing not started |
| `room:ready` | `{ ready }` | Lobby only; auto-countdown when all connected players ready and ≥ 2 players |
| `room:start` | – | Host only, lobby only |
| `room:request-rematch` | – | Host only; finished → lobby |
| `player:update` | `{ x, z, heading, speed, nitroActive, driftScore }` | Racing only; validated and relayed as `player:state` |
| `race:finished-client` | `{ totalTimeMs, bestLapMs, lapsCompleted }` | Hint only; ends race if all connected racers are server-finished |

**Server → client:**

| Event | Payload | When |
|---|---|---|
| `room:list` | Public rooms | Lobby changes / `lobby:join` |
| `room:state` | Room snapshot: code, name, mode, hostId, state, totalLaps, maxPlayers, environment, elapsedMs, players[] (with carId, driftScore, lap, checkpoints, etc.) | Join/leave/ready/countdown/start/finish/rematch |
| `room:rematch` | – | Host reset finished room to lobby |
| `race:countdown` | `{ value }` | 3 → 2 → 1 |
| `race:countdown-cancelled` | – | Player left during countdown |
| `race:go` | `{ startAt, serverNow, totalLaps, track, environment }` | Race start; client derives elapsed from `serverNow - startAt` |
| `player:state` | Validated state of another racer (volatile) | On each accepted update |
| `player:left` | `{ id, name, reason }` | Racer disconnected/left mid-race |
| `race:standings` | `{ standings }` | 2 Hz during racing + finish hints; includes driftScore |
| `race:finished` | `{ standings, roomCode, mode }` | Official end; replayed to rejoin into a finished room |
| `leaderboard:data` | `{ top, recent, xpTop }` | After any saved result / `leaderboard:get` |
| `error:msg` | `{ message }` | Generic server-side notice |

### Database schema (`server/db.js`, SQLite)

```sql
CREATE TABLE IF NOT EXISTS race_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code TEXT NOT NULL,
  mode TEXT NOT NULL,
  player_name TEXT NOT NULL,
  player_id TEXT,
  position INTEGER NOT NULL,
  total_time_ms INTEGER NOT NULL,
  best_lap_ms INTEGER,
  laps_completed INTEGER NOT NULL,
  car_color TEXT,
  finished INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- added by 3.0 migration if missing:
  car_id TEXT,
  environment TEXT,
  drift_score INTEGER NOT NULL DEFAULT 0,
  xp_awarded INTEGER NOT NULL DEFAULT 0
);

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
CREATE INDEX IF NOT EXISTS idx_results_player ON race_results(player_name);
CREATE INDEX IF NOT EXISTS idx_stats_xp ON player_stats(xp DESC);
```

Migration is automatic: `server/db.js` creates tables with `IF NOT EXISTS` and adds missing `race_results` columns (`car_id`, `environment`, `drift_score`, `xp_awarded`) via `PRAGMA table_info` + `ALTER TABLE`, so a v1 database upgrades in place. Each race result increments XP (`XP_BY_POSITION = [0, 250, 160, 100, 60]`, + drift bonus `min(150, round(drift/100))`, + mode bonus Time Trial 40 / AI Race 30; unfinished non-drift runs receive participation XP `20 + min(80, laps × 15)`), upserts `player_stats`, and recalculates `level = floor(sqrt(xp / 120)) + 1`.

`saveRaceResults` runs inside a single transaction; race end is guarded by `room.state === 'finished'` and `handleServerRaceFinished` is idempotent on the client, so duplicate completion is prevented on both sides.

---

## 6. Game Design Details

### Vehicles (Garage)

| Id | Name | Character |
|---|---|---|
| `apex` | VR-01 APEX | Balanced all-rounder |
| `phantom` | VR-02 PHANTOM | High top speed, lower grip |
| `vortex` | VR-03 VORTEX | Sharp handling and drift |
| `titan` | VR-04 TITAN | Heavy, strong acceleration/nitro, slower steering |
| `pulse` | VR-05 PULSE | Lightweight, quick acceleration |

All five share the same physics model but differ in `topSpeed`, `accel`, `brakeDecel`, `grip`, `steerRate`, `driftFactor`, `nitroBoost`, `nitroDrain`, `mass` and stat bars. Customization in Garage: paint (8 swatches), wheels (`spoke`, `turbine`, `disc`), spoiler (`none`, `lip`, `wing`). The selection is persisted in `profile` and applied to the player car, results, leaderboard colour dot and multiplayer room metadata.

### Environments

| Id | Name | Scenery | Default weather |
|---|---|---|---|
| `neon_city` | Neon Cyber City | Megacity towers, billboards, rain-slick road | rain |
| `tech_highway` | Futuristic Highway | Elevated skyway, light arches, distant skyline | clear |
| `digital_circuit` | Digital Night Circuit | Wireframe grid, light gates, data pylons | clear |
| `mountain_tech` | Mountain Tech Road | Ridge silhouettes, pine/turbine forms, star field | clear |
| `industrial_cyber` | Industrial Cyber Track | Containers, cranes, pipes, hazard beacons | storm |

Settings choose the solo environment, weather (`auto`/`clear`/`rain`/`storm`) and optional fixed time-of-day (0 midnight → 0.5 noon → 1 midnight). Multiplayer uses the room's `environment` from `race:go`/`room:state`.

### Modes

| Mode | Laps / Time | Flow |
|---|---|---|
| Single Player | 3 laps | Countdown → race → results; saved via `/api/solo-result` |
| Time Trial | 3 laps | Same, mode bonus XP +40 |
| Drift Challenge | 90 seconds | Handbrake slides build combo (up to x5) and drift score; timer end shows results; mode `drift` |
| Practice | Unlimited (99) | Free lapping; each new best lap saved locally |
| AI Racing | 3 laps | Player + 3 AI drivers (NOVA, FLUX, KILO) with real physics; mode bonus XP +30 |
| Online Multiplayer | Room laps (default 3) | Quick Match / public room / join by code → lobby → ready or host start → 3 s countdown → server-validated race → results → host rematch |
| Private Room | Room laps | Same as Online, hidden from public list, joinable by code |

### Cameras

`C` or the VIEW touch button cycles `3D CHASE → COCKPIT (FPV) → HOOD CAM → 2D TOP-DOWN → 3D CHASE` (`CAMERA_MODES = ['3d','fpv','hood','2d']`). All four read the same simulation state; switching snapshots the current camera and eases position, look-at, up vector and FOV over 0.8 s (cubic in-out). FPV/hood hide the player car mesh to avoid clipping. 2D is top-down north-up at 170 m height with FOV 55. The Settings screen selects the starting camera before a race.

### Physics (`public/js/physics.js`)

- Progressive throttle and speed-sensitive acceleration curve, braking, reverse below standstill, engine drag.
- Bicycle-style steering with speed falloff; lateral slip velocity builds under cornering/handbrake (`driftFactor`) and decays with tire friction; off-road (beyond road edge) adds drag and reduced grip.
- Handbrake (`Space` / DRIFT button) tightens turn-in and builds drift angle; drift score accumulates `speed × (driftAngle + handbrake) × combo`, combo rises up to x5 while sliding and resets after a short clean period.
- Suspension pitch (acceleration squat / brake dive) and body roll feed visual mesh tilt and FPV/hood camera height; car mesh wheel spin and front steer via `updateCarWheels`.
- Nitro requires throttle and speed > threshold; drains tank, boosts top speed/accel, triggers cooldown; tank recharges.
- Track barriers reflect/contain the car; soft world bounds; car-to-car push-out against remote players and AI; NaN guards reset invalid state.

### Audio (`public/js/audio.js`)

Master/SFX/music buses driven by `settings.volume`, `settings.sfxVolume`, `settings.musicVolume`. Context is created/unlocked on first user gesture (respecting autoplay policies). Synthesized engine with oscillator + sub oscillator driven by `updateEngine(speedRatio, throttle, drift, nitro)`, noise-based skid/tire voice, gear-shift blip, nitro ignition/whoosh, collision thump, UI clicks, countdown beeps + GO, checkpoint/lap/finish stingers, and a generated ambient synthwave loop started on the menu and stopped during races.

---

## 7. Installation & Local Run

Requirements: **Node.js 22.5+** (uses `node:sqlite`; developed/tested on Node 26.13.1) and a modern browser with WebGL.

```bash
cd velocity-rush
npm install
npm start
```

Open **http://localhost:3000**.

- `npm run dev` — auto-restart server with `node --watch`.
- `PORT=4000 npm start` — custom port.
- `VR_DB_PATH=/path/to/file.db npm start` — custom database file (`:memory:` for ephemeral).
- The server listens on all interfaces, so phones/other PCs on the LAN can open `http://<host-ip>:3000`.

---

## 8. Testing Multiplayer (up to 4 players)

1. Start the server (`npm start`).
2. Open four browser tabs/windows or devices (each tab gets a distinct player id in `sessionStorage`).
3. **Quick Match:** on separate tabs choose **Multiplayer → ⚔ QUICK MATCH** (or the home screen QUICK MATCH button). The first creates a public "Quick Match" room; the next three are matched into it; a fifth opens a fresh room.
4. **Private/room-code flow:** Tab 1 → Multiplayer → set Driver Name, pick Environment/Laps/Max Players (2–4), optionally tick *Private room* → **CREATE & HOST**. Share the 5-character code. Others → enter code → **JOIN** (or click an open public room in the list).
5. Each driver clicks **READY UP** — when everyone is ready (≥ 2) a 3-2-1 countdown starts automatically; the host can also press **START RACE** early.
6. During the race: live opponent cars animate, standings list updates, lobby room pill shows the code. Crossing the line triggers evidence-based laps/finish on the server. When all connected racers finish (or timeout rules apply) `race:finished` shows official results with XP rewards.
7. Host clicks **REMATCH** on results (or **END RACE & RETURN TO LOBBY** / **RESTART RACE** from pause) to reset the room to the lobby.
8. **Reconnect test:** during a race, refresh a tab (or toggle network off/on). The client reuses its stable `playerId` + stored room code and emits `room:rejoin`; the server restores the last validated position/state and resumes the race clock; opponents see the player reconnect. A stale socket with the same id is superseded. Reloading into a finished room replays the results without double-counting stats.
9. If a driver leaves during countdown the countdown is cancelled and the room returns to lobby. Disconnected racers are shown as offline and their car stops being updated; results are saved when the race ends.

Room/rules notes: max 4 players, laps 1–10 selectable (UI offers 2/3/5, default 3). Empty rooms are cleaned up after 5 minutes; a race is force-ended after 15 minutes, or 2 minutes after the first finisher if others have not finished (non-finishers classified as DNF). While a player is connected but has not updated (background tab), their last trusted position stands.

---

## 9. Controls

| Action | PC | Mobile (landscape) |
|---|---|---|
| Accelerate | `W` / `↑` | GAS |
| Brake / Reverse | `S` / `↓` | BRAKE |
| Steer | `A` `D` / `←` `→` | ◀ ▶ |
| Handbrake / Drift | `Space` (hold while steering) | DRIFT |
| Nitro | `Shift` (hold) | NITRO |
| Cycle camera | `C` | VIEW button |
| Pause / resume | `Esc` | Pause button |
| Restart (solo, while paused) | `R` | Restart in pause overlay |
| Gamepad | RT/A accelerate · LT/B brake · L-stick/D-pad steer · X/RB nitro · Y drift · Start pause · Back camera | same gamepad via Bluetooth/USB |

Pause freezes physics/timer/car in solo modes (race/lap clocks are compensated on resume). In multiplayer the server race keeps running while pause is open; the host can end the race and return everyone to the lobby, other drivers can leave. Touch controls appear automatically on touch devices or when *Show Touch Controls* is enabled in Settings; portrait phones see a rotate-to-landscape prompt.

---

## 10. Settings, Garage & Progression

- **Settings:** graphics quality (Low/Medium/High/Ultra, applied live with track rebuild/disposal), starting camera, environment, weather, time-of-day slider, master/SFX/music volumes (live), touch controls toggle, sound toggle, minimap toggle, screen shake toggle. Saved in `localStorage` (`vr_settings`).
- **Garage:** live 3D preview rendered in its own lazily-created WebGL canvas (drag to rotate), vehicle selector (5), paint colours (8), wheels (3), spoilers (3), four stat bars + numeric top speed/accel/grip/nitro readout. Saved in `vr_profile` (3.0 keys are merged over defaults so existing v1 profiles still load).
- **Profile & Leaderboard:** name edit, XP bar/level (from `/api/stats` when online), races, wins, podiums, drift points, best lap, best race. Leaderboard has Top Drivers, XP Ranking and Recent Races panels; refreshes on screen open, after results and on server broadcasts.
- **Results screen:** victory/position title, podium, full classification table, reward cards (XP earned, level, drift score, race time), rematch/menu actions. XP shown is the predicted reward; the server persists authoritative XP/stats.

---

## 11. Testing

```bash
npm test
```

Runs `node --test tests/*.test.js` — **40 automated tests** (≈ 60–80 s). Integration suites spawn their own server on random ports with temporary DB files under the OS temp directory, so `data/velocity-rush.db` stays clean and no server needs to be running.

| Suite | Tests | Coverage |
|---|---|---|
| `tests/room.test.js` | 9 | Grid placement behind line and inside bounds; no false checkpoint credit; 3-lap finish on 4th crossing; out-of-order checkpoint rejection; teleport/off-track rejection; `setGrid` reseating; reversing never credits; host transfer/readiness; **rematch prunes offline ghosts and host transfer skips offline racers** |
| `tests/client-logic.test.js` | 13 | Real client modules in Node (WebGL/DOM stubs): `render()` path; lap/checkpoint logic incl. reverse/skip; multiplayer post-finish streaming; idempotent standings/finish + local stats; replay without double-count; live quality rebuild/dispose; physics (accel, nitro, steering, handbrake drift, brake→reverse, off-track drag, car push-out, barrier containment); practice best lap; 3D→2D→3D transitions; **4 camera modes (3D/FPV/hood/2D) smooth transitions with shared race state**; **garage: 5 vehicles build valid distinct meshes, paint/wheel/spoiler options, graceful no-WebGL fallback, profile/settings defaults**; **network client offline fail-fast (no buffered requests), offline leave clears room state, ack/timeout handling** |
| `tests/integration.test.js` | 5 | Real server process: static site + multiplayer UI hooks + track + solo validation + leaderboard; lobby errors/capacity/host transfer/auto-countdown/cancel; full 2-player race with cheat rejection, live sync, finish, persistence, rematch; disconnect/rejoin/takeover/finished-room replay; **full 4-player race: join by code, fifth-player rejection, ready/unready toggles, 4-way live state sync, mid-race drop/DNF, leaderboard+stats XP accuracy, host rematch prunes ghost, freed slot rejoin** |
| `tests/v3.test.js` | 4 | Shared config (10 distinct vehicles, 5 environments, 4 cameras, 7 modes, XP/level math); persistent XP/stats/vehicle/environment/drift totals via `/api/solo-result` + `/api/stats` + XP ranking; quick match fills public lobby up to 4 then opens new room; room metadata + `race:go.environment`; server drift-score growth rate limit |
| `tests/v4.test.js` | 6 | 4.0 shared config (10 cars / 6 classes / decals / upgrades / engine profiles), UI/bottom-nav/quick-tile wiring contract, gamepad input translation, physics (drift intensity, nitro lockout/recharge, mass-aware collision, anti-stuck), current-lap timing + forward-only checkpoints, and live server health/appearance sync/single-collector pickups/rate limits |
| `tests/fullscreen-viewport.test.js` | 3 | Pure viewport sizing/resize-guard helpers and real Fullscreen API controller behavior |

Manual smoke checks:

```bash
PORT=3000 npm start
curl -s http://localhost:3000/api/config | head -c 300
curl -s http://localhost:3000/api/track | head -c 200
curl -s http://localhost:3000/api/leaderboard
```

---

## 12. Deployment Notes

- **Local/LAN:** `npm install && npm start`; open port 3000.
- **Render:** see `render.yaml` and §0 for the single-Web-Service + persistent-disk setup (`VR_DB_PATH=/data/velocity-rush.db`, health check `/api/health`).
- **Cloud VPS/container:** `npm install --omit=dev && PORT=8080 npm start` behind Nginx/Caddy with WebSocket upgrade headers (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`), and a persistent volume mounted for the DB directory (`VR_DB_PATH` points inside it).
- **HTTPS:** WebAudio/microphone-like autoplay policies and modern browser features work on `http://localhost`; for LAN/public access prefer HTTPS via reverse proxy (Socket.IO works over `wss://`).
- **Scaling:** rooms and countdown timers live in process memory; run a single Node process (or add sticky sessions + shared room adapter/store before horizontal scaling). SQLite writes are serialized in-process; a single process comfortably handles many concurrent rooms for this game size.
- **PostgreSQL migration path:** the schema is plain SQL; port `server/db.js` prepared statements to `pg` (parameter placeholders `?` → `$n`, `AUTOINCREMENT` → `GENERATED ... IDENTITY`, `ON CONFLICT` upsert already supported in PostgreSQL), keeping the same `saveRaceResults` / `getLeaderboard` / `getPlayerStats` interface.
- **No external credentials/services required.** Three.js is vendored; fonts fall back to system fonts if Google Fonts are unreachable.

---

## 13. Known Limitations

- Visual fidelity, frame rate, WebGL context stability, touch ergonomics and audio playback have not been verified in a real browser/device in this environment (no browser/Playwright/GPU available); automated coverage is Node logic/protocol/static checks only.
- Environments are procedurally generated with Three.js geometry/materials/canvas textures; there are no photorealistic GLTF/texture assets or image-based reflections (wet look uses roughness/metalness and lighting rather than planar reflection probes).
- The garage preview uses its own WebGL context created on first visit to Garage; while disposed via `dispose()` if removed, it stays allocated once opened to keep reopening instant. Very memory-constrained devices may show browser context warnings if many other WebGL pages are open.
- Drift Challenge timeout results are submitted with `finished: false` in the request body; the server's solo endpoint currently persists solo submissions as finished with `lapsCompleted >= 1` required, so a run with zero start-line crossings (never moving) is rejected (not stored).
- AI opponents are client-side physics simulations and do not affect server records; only solo/AI results validated by plausibility checks are saved.
- Server keeps final standings/results for a room until 5 minutes after everyone disconnects; large historical data is not pruned automatically.
- Local stats/profile use `localStorage`; persistent global stats require a valid network connection to the server.

---

## 14. Feature Status: Implemented / Tested / Unverified

### Implemented
- Dark neon blue/cyan UI theme, redesigned menus, HUD, garage, settings, leaderboard, profile, results, pause and touch controls.
- 5 environments with distinct scenery, palettes, weather, day/night lighting, rain/wet reflections, fog and neon barriers.
- 3D procedural sports cars (5 vehicle body styles, paint, wheels, spoilers, underglow, neon sills, animated wheels/steering).
- Physics: progressive accel/brake/reverse, slip/friction drifting, handbrake drift + combo/score, nitro, suspension pitch/roll, barrier/world/car collisions, gear + RPM, NaN guards.
- Cameras: 3D chase, FPV cockpit, hood, 2D top-down, smooth cubic transitions, speed/nitro FOV, optional shake, shared race state.
- Modes: Single Player, Online Multiplayer, Private Room, Quick Match, Time Trial, Drift Challenge, Practice, AI Racing.
- Real Socket.IO multiplayer for up to 4 players: rooms, codes, public/private, quick match matchmaking, ready/host start, countdown/cancel, live positions/standings, server validation + anti-teleport/off-track/checkpoint/lap/finish, drift rate limit, disconnect notify, rejoin with stable id + takeover, finished-room replay, rematch, duplicate-completion guards.
- Persistence: SQLite `race_results` (with migrated columns) + `player_stats`; XP/level rewards; `/api/leaderboard`, `/api/stats`, `/api/solo-result`, Socket.IO `stats:get`/`room:quick-match`.
- Audio: master/SFX/music volume buses, engine/skid/gear/nitro/collision/UI/lap/finish SFX, ambient music, autoplay-safe unlock.
- Settings: quality presets, camera, environment, weather, time-of-day, volumes, touch, sound, minimap, shake.
- Mobile: landscape layout, touch controls incl. drift, compact touch-mode HUD, rotate prompt, adaptive quality.

### Tested (automated, passing in this environment)
- `npm test`: 40/40 passing (suites listed in §11).
- ESM syntax check on every `public/js/*.js` module; CommonJS `node --check` on server/tests files.
- HTML ID audit: every element id referenced by `public/js/main.js` exists in `public/index.html`.
- REST smoke checks (`/`, `/api/config`, `/api/track`, `/api/leaderboard`, `/api/stats`) exercised by tests.

### Unverified (requires real browser/device)
- Actual WebGL rendering output/aesthetics/lighting/shadows/post-look, particle effects, reflections and real frame rates on desktop and Android/iOS GPUs.
- Real-browser garage 3D preview interaction (drag rotation), camera transitions feel, countdown/results overlay visuals, responsive CSS at physical device sizes.
- Touch control ergonomics/latency on real phones; audio output/autoplay behavior and music loop on real browsers.
- Full 4-human-tab manual multiplayer session and mobile + desktop LAN session (server-side protocol is tested with simulated drivers up to 4 players).
- Live deployment behind a real reverse proxy/HTTPS.

Use §8 and §9 to run the manual browser/device verification.

---

## 15. Multiplayer Repair Audit (final pass)

Audit result: the Multiplayer menu, lobby UI, Socket.IO server and 4-player protocol were already present; no missing imports, dependencies or disabled buttons were found. The pass below fixed real edge-case bugs uncovered by protocol testing and added end-to-end coverage for the full 4-player flow.

### Bugs found and fixed

1. **Rematch revived offline racers as ghosts** (`server/room.js`): `resetForRace()` forced `connected = true` on every player, so a driver who dropped mid-race came back as an always-connected ghost that occupied a grid slot and made the server wait forever for a finish. It now removes disconnected racers before resetting the lobby, repairs `hostId` if needed and puts remaining connected drivers back on the grid.
2. **Host could transfer to an offline ghost** (`server/room.js`): `removePlayer()` picked the first Map entry, connected or not (relevant in finished rooms with DNF ghosts). It now prefers a connected racer and falls back to any remaining player only when nobody is connected.
3. **Finished rooms with only offline ghosts were never released** (`server/index.js`): leaving a finished room removed the last connected socket but left ghost entries so `players.size` never reached zero. The room is now scheduled for cleanup after the last connected player leaves (kept briefly so result reconnects still work).
4. **`allReady()` ignored connection state** (`server/room.js`): now requires every player to be both connected and ready before auto-start.
5. **DNF/unfinished race results were not counted as races** (`server/db.js`): the `player_stats` upsert passed `finished ? 1 : 0` into the `races` column, so a mid-race disconnect/DNF recorded `races += 0`. Every saved result now increments `races` by 1 (wins/podiums still require `finished`). XP for DNF/laps remains awarded as before.
6. **Offline Socket.IO requests were buffered** (`public/js/network.js`): emitting `room:create`/`room:join`/`room:leave` while disconnected queued packets that could execute unexpectedly after a reconnect (e.g. a delayed `room:leave` cancelling a fresh rejoin). `_request()` now waits briefly for connection and fails fast with `Not connected.` when offline; `leaveRoom()` while offline clears local room state without emitting; `getLeaderboard()`/`joinLobby()` only emit when connected.
7. **Multiplayer results XP preview ignored drift score** (`public/js/main.js`): server standings carry `driftScore`, but the local reward preview looked only at `payload.driftScore` (solo field). It now falls back to the local player's standings `driftScore`.

### Audited and verified OK (no change needed)

- **Menu/UI:** `screen-multiplayer` and `screen-lobby` exist with Quick Match, Create Room, Join by Code, open-rooms list, max-players/laps/environment/private controls, player cards, room code + copy, Ready/Unready toggle, host-only Start Race, leave button, host/guest notes and connection badge. All IDs referenced by `main.js` exist in `index.html`; buttons are wired in `setupLobbyActions()` / `setupMenuActions()`.
- **Real online play:** Socket.IO WebSocket with polling fallback; distinct per-tab `playerId` (`sessionStorage`); join/create/quick-match by room code; server-authoritative checkpoint/lap/finish validation; live state relay; disconnect/rejoin and stale-socket takeover; finished-room result replay; duplicate `endRace` guard.
- **CORS / URLs:** Socket.IO uses `cors: { origin: '*' }`; REST and static files are same-origin from Express, so no CORS preflight is required. Frontend uses relative `/api/...` and same-origin `io()` — no hardcoded `localhost` URLs in client code. Production deploy is same-origin behind HTTPS/WSS reverse proxy with `PORT`; optional `VR_DB_PATH` selects persistent SQLite storage.
- **Environment variables:** `PORT` (default `3000`) and `VR_DB_PATH` (default `data/velocity-rush.db`, `:memory:` supported) are the only required variables. No external credentials/services.
- **Install/run:** `npm install`, `npm start`; server serves both backend and frontend. No separate frontend build/dev server is required.

### Automated multiplayer test results (31/31 passing)

| Required scenario | Coverage | Result |
|---|---|---|
| Create a room | Integration lobby + 4P test; private/public room creation, metadata, code format | Pass |
| Join using room code | Integration lobby + 4P test (`room:join` by code; unknown/full/duplicate errors) | Pass |
| Connect 4 different players | Integration 4P race test; 4 distinct player IDs join by code and receive 4-way state | Pass |
| Attempt to join with a fifth player | 4P test (`Room is full.`) + v3 quick-match test (fifth gets fresh room) | Pass |
| Ready and unready players | 4P test toggles Ready→Unready for host and guest; no countdown until all ready | Pass |
| Start a race | Auto-countdown on all ready + host `room:start`; countdown 3-2-1 and `race:go` synchronized | Pass |
| Synchronized movement | Each of 4 clients receives live `player:state` from all 3 opponents; server anti-teleport/off-track validation | Pass |
| Disconnect and reconnect | Integration reconnect test: disconnect notify, offline flag, rejoin stable ID, stale-socket takeover, finish | Pass |
| Finish race and leaderboard | 4P test: three finish + one DNF; standings, XP/stats rows, leaderboard top/recent; rematch prunes ghost; freed slot rejoin | Pass |

Manual real-browser/phone verification (4 human tabs on LAN, touch/HUD visuals, audio, WebGL FPS) still requires a browser and is listed as unverified in §14.


## VELOCITY RUSH 6.0 — Horizon Visual Update

- Procedural road surface texture upgraded to 512×512 and denser asphalt grain. Texture is generated in-browser, keeping the download archive compact.
- Wet-road material response has stronger smoothness and metallic response for richer night-racing reflections.
- ACES filmic rendering and adaptive 4 GB Android pixel-ratio limits are retained from 5.1.
- High/Ultra presets use denser scenery and atmospheric particles; Medium remains available for lower-power devices.
- No external high-resolution texture pack is bundled, so the game remains lightweight.
