import { loadTrack } from './track.js';
import { Game, CAMERA_LABELS } from './game.js';
import { net } from './network.js';
import {
  profile, settings, localStats, DEFAULT_SETTINGS,
  saveProfile, saveSettings, saveLocalStats,
  formatTime, formatTimeShort, isTouchDevice, getPlayerId
} from './state.js';
import {
  unlockAudio, startEngine, sfxUi, sfxCountdown, sfxGo, sfxLobbyJoin,
  applyVolumes, startMusic, stopMusic, shutdownAudio,
} from './audio.js';
import {
  VEHICLES, VEHICLE_LIST, VEHICLE_CATEGORIES, ENVIRONMENTS, ENVIRONMENT_LIST, MODES, CAMERA_MODES,
  getVehicle, xpForResult, levelForXp, getUpgradedVehicle,
  getProfileAppearance, getProfileUpgrades, normalizeAppearance, normalizeUpgrades,
  MAX_UPGRADE_LEVEL, UPGRADE_KEYS,
} from './config.js';
import { GaragePreview, renderVehicleList, renderCategoryTabs } from './garage.js';
import { createFullscreenController } from './fullscreen.js';
import { readGamepadInput, gamepadEdgeEvents } from './gamepad.js';

/**
 * VELOCITY RUSH 4.0 app entry: UI wiring, menu navigation, 4-player lobby and
 * matchmaking, garage preview/customization, settings/audio, HUD, pause and
 * results handling.
 */

const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const ui = {
  loading: $('loading-screen'),
  loadingBar: $('loading-bar'),
  loadingStatus: $('loading-status'),
  menuLayer: $('menu-layer'),
  screens: $$('.screen'),
  hud: $('hud'),
  touchControls: $('touch-controls'),
  minimap: $('minimap'),
  canvas: $('game-canvas'),
  connectionBadge: $('connection-badge'),
  playerChipName: $('player-chip-name'),
  countdownOverlay: $('countdown-overlay'),
  countdownValue: $('countdown-value'),
  raceMessage: $('race-message'),
  resultsOverlay: $('results-overlay'),
  pauseOverlay: $('pause-overlay'),
  speedFx: $('speed-fx'),
  fsToast: $('fs-toast'),
  startupError: $('startup-error'),
  startupErrorMessage: $('startup-error-message'),
  btnStartupRetry: $('btn-startup-retry'),
  btnStartupDismiss: $('btn-startup-dismiss'),
  canvasError: $('canvas-error'),
  canvasErrorMessage: $('canvas-error-message'),
  btnCanvasErrorRetry: $('canvas-error-retry'),
};

const state = {
  game: null,
  inGame: false,
  paused: false,
  currentRoom: null,
  pendingMode: 'single',
  leaderboard: { top: [], recent: [], xpTop: [] },
  globalStats: null,
  garage: null,
  garageVehicleId: profile.vehicleId || 'apex',
  fullscreen: null,
  startupError: null,
  canvasError: null,
  _firstFrameRendered: false,
};

const MODE_LABELS = {
  single: 'SINGLE PLAYER',
  multiplayer: 'MULTIPLAYER',
  private: 'PRIVATE ROOM',
  practice: 'PRACTICE',
  time_trial: 'TIME TRIAL',
  drift: 'DRIFT CHALLENGE',
  ai_race: 'AI RACING',
};

async function boot() {
  state._firstFrameRendered = false;
  if (state.game) {
    try { state.game.dispose(); } catch { /* ignore */ }
    state.game = null;
  }
  if (!VEHICLES[profile.vehicleId]) profile.vehicleId = 'apex';
  if (!profile._lastVehicleId) profile._lastVehicleId = profile.vehicleId;
  state.garageVehicleId = profile.vehicleId;
  syncProfileUI();
  syncSettingsUI();
  syncHomeCommandDeck();
  if (!state._listenersBound) {
    state._listenersBound = true;
    setupNavigation();
    setupMenuActions();
    setupLobbyActions();
    setupSettingsActions();
    setupGarage();
    setupCollection();
    setupGraphics();
    setupProfileActions();
    setupResultsActions();
    setupPauseActions();
    setupTouchControls();
    setupKeyboard();
    setupGamepad();
    setupFullscreen();
    setupNetworkHandlers();
    setupStartupErrorHandlers();
    setupCanvasErrorHandlers();
    setupGlobalErrorHandlers();
  }

  setLoading(10, 'Loading track geometry...');
  await loadTrack();

  setLoading(35, 'Initializing neon rendering engine...');
  state.game = new Game({
    canvas: ui.canvas,
    minimap: ui.minimap,
    network: net,
    onHudUpdate: updateHud,
    onCountdown: handleCountdown,
    onRaceMessage: showRaceMessage,
    onRaceFinished: handleRaceFinished,
    onSoloSubmitted: () => { fetchLeaderboard().catch(() => {}); loadGlobalStats().catch(() => {}); },
    onQualityChange: handleAdaptiveQuality,
  });
  state.game.environmentId = settings.environment || 'neon_city';
  state.game.weather = settings.weather || 'auto';
  state.game.timeOfDay = settings.timeOfDay != null ? settings.timeOfDay : null;
  await state.game.init();

  // Surface WebGL / init errors as a visible error panel with Retry, not a black screen.
  if (state.game._initError) {
    showStartupError(state.game._initError);
    ui.loading.classList.add('fade-out');
    return;
  }

  state.game.applyQuality(settings.quality);
  state.game.setCameraZoom(settings.cameraZoom);
  state.game.setCameraRotate2d(!!settings.cameraRotate2d);

  setLoading(70, 'Connecting multiplayer services...');
  net.connect();
  fetchLeaderboard().catch(() => {});
  loadGlobalStats().catch(() => {});

  setLoading(100, 'Ready');

  // Render first frame before hiding loading screen so the canvas is never blank.
  state.game.resize(true);
  state.game.snapCamera();
  state.game.forceRender();

  // Start the animation loop (guaranteed single loop via _running guard),
  // suspended while the opaque menu covers the canvas to save GPU/battery.
  state.game.setMenuSuspended(true);
  state.game.run();
  ui.hud.classList.add('hidden');

  // Hide loading screen only after first frame has rendered.
  await new Promise((r) => setTimeout(r, 300));
  ui.loading.classList.add('fade-out');

  syncAudioButtons();
  mountShowroom('screen-home');

  // Audio requires a user gesture to start. Unlock SFX + ambient music once.
  let audioUnlocked = false;
  const unlock = () => {
    if (audioUnlocked) return;
    audioUnlocked = true;
    unlockAudio();
    applyVolumes();
    if (settings.musicEnabled !== false) startMusic();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('touchstart', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  window.addEventListener('touchstart', unlock);
}

const LOADING_TIPS = [
  'TIP: Hold NITRO (SHIFT) on straights and grab glowing cyan pickups to refill it.',
  'TIP: Tap SPACE while turning to kick out the rear and build massive drift combos.',
  'TIP: Press C anytime during a race to switch between Chase, Cockpit, Hood and 2D Cam.',
  'TIP: Press R during a solo race if you ever spin out to snap cleanly back onto the track.',
  'TIP: Upgrade Engine, Acceleration, Handling and Nitro in the Garage for faster lap times.',
];

function setLoading(pct, text) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (ui.loadingBar) ui.loadingBar.style.width = clamped + '%';
  if (ui.loadingStatus) ui.loadingStatus.textContent = text;
  const pctEl = $('loading-pct');
  if (pctEl) pctEl.textContent = clamped + '%';
  const tipEl = $('loading-tip');
  if (tipEl && clamped < 40) {
    tipEl.textContent = LOADING_TIPS[Math.floor(Math.random() * LOADING_TIPS.length)];
  }
}

/* ---------- Navigation ---------- */
function mountShowroom(target) {
  if (state.inGame) {
    state.garage?.stop();
    return;
  }
  ensureGaragePreview();
  const canvas = $('garage-canvas');
  const stage = $('showroom-stage');
  const garageWrap = $('garage-3d-wrap');
  if (canvas && stage && garageWrap) {
    if (target === 'screen-garage') {
      if (canvas.parentElement !== garageWrap) garageWrap.prepend(canvas);
      state.garage?.setViewMode('garage');
    } else {
      if (canvas.parentElement !== stage) stage.appendChild(canvas);
      state.garage?.setViewMode('hero');
    }
  }
  if (state.garage) {
    const appearance = getProfileAppearance(profile);
    const upgrades = getProfileUpgrades(profile);
    state.garage.setVehicle(profile.vehicleId || 'apex', { ...appearance, upgradeLevels: upgrades });
    state.garage.resize();
    state.garage.start();
  }
}

function showScreen(id) {
  const exists = ui.screens.some(s => s.id === id);
  const target = exists ? id : 'screen-home';
  ui.screens.forEach(s => s.classList.toggle('active', s.id === target));
  $$('.bottom-nav-item[data-screen]').forEach(btn => btn.classList.toggle('active', btn.dataset.screen === target));
  ui.menuLayer.classList.toggle('mode-home', target === 'screen-home');
  ui.menuLayer.classList.toggle('mode-garage', target === 'screen-garage');
  ui.menuLayer.classList.toggle('mode-sub', target !== 'screen-home' && target !== 'screen-garage');
  ui.menuLayer.scrollTop = 0;
  if (target === 'screen-home') syncHomeCommandDeck();
  if (target === 'screen-leaderboard') fetchLeaderboard();
  if (target === 'screen-multiplayer') { net.refreshRooms(); syncMultiplayerName(); }
  if (target === 'screen-profile') { syncProfileUI(); loadGlobalStats().catch(() => {}); }
  if (target === 'screen-settings') syncSettingsUI();
  if (target === 'screen-collection') renderCollection();
  if (target === 'screen-graphics') syncGraphicsUI();
  if (target === 'screen-garage') syncGarageUI();
  mountShowroom(target);
}

function syncAudioButtons() {
  const sfxBtn = $('btn-home-sfx');
  if (sfxBtn) {
    sfxBtn.classList.toggle('is-off', !settings.sound);
    sfxBtn.setAttribute('aria-pressed', settings.sound ? 'true' : 'false');
  }
  const musBtn = $('btn-home-music');
  const musicOn = settings.musicEnabled !== false;
  if (musBtn) {
    musBtn.classList.toggle('is-off', !musicOn);
    musBtn.setAttribute('aria-pressed', musicOn ? 'true' : 'false');
  }
}

function setupNavigation() {
  $$('[data-screen]').forEach(btn => {
    btn.addEventListener('click', () => { sfxUi(); showScreen(btn.dataset.screen); });
  });
  $$('.btn-back[data-back]').forEach(btn => {
    btn.addEventListener('click', () => { sfxUi(); showScreen(btn.dataset.back); });
  });
  document.querySelector('.brand').addEventListener('click', () => showScreen('screen-home'));
}

function setupMenuActions() {
  $('btn-play-solo').addEventListener('click', () => {
    sfxUi();
    if (!state.game) {
      showStartupError('Game engine failed to initialize. WebGL may not be supported on this device.');
      return;
    }
    startSolo('single').catch((err) => {
      console.error('startSolo failed:', err);
      showStartupError(err && err.message ? err.message : 'Failed to start the race.');
    });
  });
  $('btn-play-multiplayer').addEventListener('click', () => { sfxUi(); showScreen('screen-multiplayer'); });
  $('btn-free-drive')?.addEventListener('click', () => { sfxUi(); startSolo('practice'); });

  $('btn-home-sfx')?.addEventListener('click', () => {
    settings.sound = !settings.sound;
    saveSettings();
    syncSettingsUI();
    syncAudioButtons();
    unlockAudio();
    applyVolumes();
    if (settings.sound) sfxUi('toggle');
  });
  $('btn-home-music')?.addEventListener('click', () => {
    settings.musicEnabled = settings.musicEnabled === false;
    saveSettings();
    syncSettingsUI();
    syncAudioButtons();
    unlockAudio();
    applyVolumes();
    if (settings.musicEnabled === false) stopMusic();
    else if (!state.inGame) startMusic();
    sfxUi('toggle');
  });

  const lapsSel = $('mode-laps-select');
  if (lapsSel) {
    lapsSel.value = String(settings.soloLaps || 3);
    lapsSel.addEventListener('change', () => {
      settings.soloLaps = parseInt(lapsSel.value, 10) || 3;
      saveSettings();
      sfxUi('toggle');
    });
  }
  const diffSel = $('mode-ai-diff');
  if (diffSel) {
    diffSel.value = settings.aiDifficulty || 'pro';
    diffSel.addEventListener('change', () => {
      settings.aiDifficulty = diffSel.value || 'pro';
      saveSettings();
      sfxUi('toggle');
    });
  }

  $('mode-single').addEventListener('click', () => { sfxUi(); startSolo('single'); });
  $('mode-multiplayer').addEventListener('click', () => { sfxUi(); showScreen('screen-multiplayer'); });
  $('mode-quickmatch').addEventListener('click', () => { sfxUi(); quickMatch(); });
  $('mode-practice').addEventListener('click', () => { sfxUi(); startSolo('practice'); });
  $('mode-timetrial').addEventListener('click', () => { sfxUi(); startSolo('time_trial'); });
  $('mode-drift').addEventListener('click', () => { sfxUi(); startSolo('drift'); });
  $('mode-airace').addEventListener('click', () => { sfxUi(); startSolo('ai_race'); });
  $('mode-private').addEventListener('click', () => {
    sfxUi();
    showScreen('screen-multiplayer');
    $('mp-private').checked = true;
    $('mp-room-name').focus();
  });
}

/* ---------- Home Live Command Deck ---------- */
function syncHomeCommandDeck() {
  const baseVeh = getVehicle(profile.vehicleId || 'apex');
  const veh = getUpgradedVehicle(baseVeh.id, profile.upgrades);
  const appearance = getProfileAppearance(profile);
  const totalLv = UPGRADE_KEYS.reduce((s, k) => s + ((veh.upgradeLevels && veh.upgradeLevels[k]) || 0), 0);
  const carNameEl = $('home-car-name');
  if (carNameEl) carNameEl.textContent = baseVeh.name + (totalLv > 0 ? ` · LV ${totalLv}` : '');
  const dot = $('home-car-color-dot');
  if (dot) dot.style.background = appearance.color;
  if ($('home-car-speed')) $('home-car-speed').textContent = String(Math.round(veh.topSpeed * 3.6));

  const env = ENVIRONMENTS[settings.environment] || ENVIRONMENTS.neon_city;
  if ($('home-world-name')) $('home-world-name').textContent = env.name;

  const g = state.globalStats;
  const xp = g ? (g.xp || 0) : 0;
  const lv = g ? levelForXp(xp) : 1;
  if ($('home-driver-lv')) $('home-driver-lv').textContent = `LV ${lv}`;

  if (state.garage && !state.inGame) {
    state.garage.setVehicle(baseVeh.id, { ...appearance, upgradeLevels: veh.upgradeLevels || {} });
  }
}

/* ---------- Car Collection ---------- */
function setupCollection() {
  const garageBtn = $('btn-collection-garage');
  if (garageBtn) garageBtn.addEventListener('click', () => { sfxUi(); showScreen('screen-garage'); });
  if (!state.collectionCategory) state.collectionCategory = 'All';
}

function selectCollectionVehicle(id, startImmediately = false) {
  const v = getVehicle(id);
  if (!v) return;
  const previous = getVehicle(profile.vehicleId);
  if (!profile.carColor || profile.carColor === previous?.defaultColor) profile.carColor = v.defaultColor;
  profile.vehicleId = v.id;
  profile._lastVehicleId = v.id;
  state.garageVehicleId = v.id;
  saveProfile();
  syncGarageUI();
  refreshPlayerCarIfIdle();
  syncProfileUI();
  syncHomeCommandDeck();
  sfxUi();
  if (startImmediately) startSolo('single');
  else showScreen('screen-garage');
}

function renderCollection() {
  const category = state.collectionCategory || 'All';
  renderCategoryTabs($('collection-categories'), VEHICLE_CATEGORIES, category, (c) => {
    state.collectionCategory = c;
    renderCollection();
    sfxUi();
  });
  const grid = $('collection-grid');
  if (!grid) return;
  const equipped = getVehicle(profile.vehicleId || 'apex');
  const equippedKmh = Math.round(equipped.topSpeed * 3.6);
  const list = category === 'All' ? VEHICLE_LIST : VEHICLE_LIST.filter(v => v.category === category);
  grid.innerHTML = list.map((v) => {
    const topKmh = Math.round(v.topSpeed * 3.6);
    const deltaKmh = topKmh - equippedKmh;
    const isEquipped = v.id === profile.vehicleId;
    const deltaHtml = isEquipped
      ? '<span class="col-delta eq">EQUIPPED</span>'
      : `<span class="col-delta ${deltaKmh >= 0 ? 'pos' : 'neg'}">${deltaKmh >= 0 ? '+' : ''}${deltaKmh} km/h vs current</span>`;
    const stat = (label, val) => `
      <div class="collection-stat"><span>${label}</span><div class="collection-stat-bar"><i style="width:${Math.max(0, Math.min(100, val))}%"></i></div><span class="collection-stat-val">${Math.round(val)}</span></div>`;
    return `
      <div class="collection-card ${isEquipped ? 'selected' : ''}" data-collection-car="${v.id}" style="--card-accent:${v.defaultColor}">
        <div class="collection-card-head">
          <span class="collection-card-name">${escapeHtml(v.name)}</span>
          <span class="collection-card-badge">${escapeHtml(v.badge || v.category || '')}</span>
        </div>
        <div class="collection-card-sub">${escapeHtml(v.subtitle)}</div>
        <div class="collection-card-meta">${topKmh} KM/H · ${v.mass} KG · ${deltaHtml}</div>
        <div class="collection-card-stats">
          ${stat('SPEED', v.stats.speed)}
          ${stat('ACCEL', v.stats.acceleration)}
          ${stat('HANDLE', v.stats.handling)}
          ${stat('NITRO', v.stats.nitro)}
        </div>
        <div class="collection-card-actions">
          <button class="btn-secondary btn-small" data-col-tune="${v.id}">CUSTOMIZE</button>
          <button class="btn-primary btn-small" data-col-race="${v.id}">${isEquipped ? 'RACE NOW' : 'EQUIP & RACE'}</button>
        </div>
      </div>`;
  }).join('');
  grid.querySelectorAll('[data-col-tune]').forEach(btn => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); selectCollectionVehicle(btn.dataset.colTune, false); });
  });
  grid.querySelectorAll('[data-col-race]').forEach(btn => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); selectCollectionVehicle(btn.dataset.colRace, true); });
  });
}

/* ---------- Graphics / World Dashboard ---------- */
function setupGraphics() {
  const envs = $('graphics-envs');
  if (envs) {
    envs.innerHTML = ENVIRONMENT_LIST.map(env => `
      <button class="env-btn" data-gfx-env="${env.id}">
        <strong>${escapeHtml(env.name)}</strong>
        <span>${escapeHtml(env.tagline || '')}</span>
      </button>`).join('');
    envs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gfx-env]');
      if (!btn) return;
      settings.environment = btn.dataset.gfxEnv;
      saveSettings();
      applySettingsToGame();
      syncGraphicsUI();
      syncSettingsUI();
      syncHomeCommandDeck();
      sfxUi();
    });
  }
  const presets = $('graphics-presets');
  if (presets) {
    presets.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-preset]');
      if (!btn) return;
      settings.quality = btn.dataset.preset;
      // Lock the user's explicit preset so adaptive downgrade won't override it.
      settings.adaptiveQuality = false;
      saveSettings();
      applySettingsToGame();
      syncGraphicsUI();
      syncSettingsUI();
      syncHomeCommandDeck();
      sfxUi();
    });
  }
  const tod = $('gfx-tod');
  if (tod) {
    tod.addEventListener('input', () => {
      $('gfx-tod-value').textContent = Number(tod.value).toFixed(2);
      settings.timeOfDay = parseFloat(tod.value);
      if (state.game) state.game.setTimeOfDay(settings.timeOfDay);
    });
    tod.addEventListener('change', () => { saveSettings(); sfxUi(); });
  }
  const weather = $('gfx-weather');
  if (weather) weather.addEventListener('change', () => {
    settings.weather = weather.value;
    saveSettings();
    applySettingsToGame();
  });
  const adaptive = $('gfx-adaptive');
  if (adaptive) adaptive.addEventListener('change', () => {
    settings.adaptiveQuality = adaptive.checked;
    saveSettings();
  });
  const applyBtn = $('btn-save-graphics');
  if (applyBtn) applyBtn.addEventListener('click', () => {
    settings.weather = $('gfx-weather').value;
    settings.adaptiveQuality = $('gfx-adaptive').checked;
    settings.timeOfDay = parseFloat($('gfx-tod').value);
    saveSettings();
    applySettingsToGame();
    syncGraphicsUI();
    syncSettingsUI();
    syncHomeCommandDeck();
    const note = $('graphics-saved');
    if (note) { note.textContent = 'Applied.'; setTimeout(() => { note.textContent = ''; }, 1800); }
    sfxUi();
  });
}

function syncGraphicsUI() {
  $$('#graphics-presets [data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === settings.quality));
  $$('#graphics-envs [data-gfx-env]').forEach(b => b.classList.toggle('active', b.dataset.gfxEnv === settings.environment));
  const tod = $('gfx-tod');
  if (tod) {
    tod.value = settings.timeOfDay != null ? String(settings.timeOfDay) : '0.04';
    $('gfx-tod-value').textContent = Number(tod.value).toFixed(2);
  }
  if ($('gfx-weather')) $('gfx-weather').value = settings.weather || 'auto';
  if ($('gfx-adaptive')) $('gfx-adaptive').checked = !!settings.adaptiveQuality;
}

/* ---------- Profile / Settings ---------- */
function syncProfileUI() {
  $('player-chip-name').textContent = profile.name || 'Racer';
  $('profile-name').value = profile.name || 'Racer';
  $('profile-avatar').textContent = (profile.name || 'Racer').trim().charAt(0).toUpperCase() || 'R';
  const g = state.globalStats;
  const races = g ? (g.races || 0) : (localStats.races || 0);
  const wins = g ? (g.wins || 0) : (localStats.wins || 0);
  const best = g && g.best_lap_ms != null ? g.best_lap_ms : localStats.bestLapMs;
  $('profile-races').textContent = String(races);
  $('profile-wins').textContent = String(wins);
  $('profile-podiums').textContent = String(g ? (g.podiums || 0) : 0);
  $('profile-drift').textContent = String(g ? (g.total_drift_score || 0) : (localStats.totalDriftScore || 0));
  $('profile-best').textContent = best ? formatTime(best) : '--:--.---';
  $('profile-best-total').textContent = g && g.best_total_ms != null ? formatTime(g.best_total_ms) : '--:--.---';

  const xp = g ? (g.xp || 0) : 0;
  const level = g ? levelForXp(xp) : 1;
  $('profile-level').textContent = 'LV ' + level;
  $('profile-xp').textContent = xp + ' XP';
  const nextXp = Math.pow(level, 2) * 120;
  const prevXp = Math.pow(level - 1, 2) * 120;
  const pct = nextXp > prevXp ? Math.max(0, Math.min(100, ((xp - prevXp) / (nextXp - prevXp)) * 100)) : 0;
  $('profile-xp-fill').style.width = pct + '%';
  $('profile-xp-note').textContent = g
    ? `Persistent driver profile — ${g.races || 0} races recorded on the server.`
    : 'Play a race to record persistent XP and stats on the server.';

  const mpName = $('mp-player-name');
  if (mpName && !mpName.value) mpName.value = profile.name || 'Racer';
}

function syncMultiplayerName() {
  const mpName = $('mp-player-name');
  if (mpName && !mpName.value.trim()) mpName.value = profile.name || 'Racer';
}

async function loadGlobalStats() {
  try {
    const res = await fetch(`/api/stats?playerId=${encodeURIComponent(getPlayerId())}&name=${encodeURIComponent(profile.name || 'Racer')}`);
    if (!res.ok) throw new Error('stats unavailable');
    const data = await res.json();
    state.globalStats = data.stats || null;
    syncProfileUI();
    syncHomeCommandDeck();
  } catch { /* offline or no stats yet */ }
}

function setupProfileActions() {
  $('btn-save-profile').addEventListener('click', () => {
    const name = $('profile-name').value.trim().slice(0, 16) || 'Racer';
    profile.name = name;
    saveProfile();
    syncProfileUI();
    loadGlobalStats().catch(() => {});
    $('profile-saved').textContent = 'Saved.';
    setTimeout(() => $('profile-saved').textContent = '', 2000);
    sfxUi();
  });
}

function syncSettingsUI() {
  if ($('set-camera')) $('set-camera').value = CAMERA_MODES.includes(settings.camera) ? settings.camera : '3d';
  const zoom = Math.max(0.72, Math.min(1.6, Number.isFinite(Number(settings.cameraZoom)) ? Number(settings.cameraZoom) : 1));
  if ($('set-zoom')) {
    $('set-zoom').value = String(zoom);
    if ($('set-zoom-value')) $('set-zoom-value').textContent = zoom.toFixed(2) + 'x';
  }
  if ($('set-rotate2d')) $('set-rotate2d').checked = !!settings.cameraRotate2d;
  if ($('set-volume')) $('set-volume').value = settings.volume != null ? settings.volume : 0.6;
  if ($('set-sfx')) $('set-sfx').value = settings.sfxVolume != null ? settings.sfxVolume : 0.85;
  if ($('set-music')) $('set-music').value = settings.musicVolume != null ? settings.musicVolume : 0.35;
  if ($('set-touch')) $('set-touch').checked = !!settings.touch;
  if ($('set-sound')) $('set-sound').checked = !!settings.sound;
  if ($('set-music-enabled')) $('set-music-enabled').checked = settings.musicEnabled !== false;
  if ($('set-minimap')) $('set-minimap').checked = !!settings.minimap;
  if ($('set-shake')) $('set-shake').checked = !!settings.shake;
  syncAudioButtons();
}

function setupSettingsActions() {
  $('btn-save-settings').addEventListener('click', () => {
    if ($('set-camera')) settings.camera = $('set-camera').value;
    if ($('set-zoom')) settings.cameraZoom = Math.max(0.72, Math.min(1.6, parseFloat($('set-zoom').value) || 1));
    if ($('set-rotate2d')) settings.cameraRotate2d = $('set-rotate2d').checked;
    if ($('set-volume')) settings.volume = parseFloat($('set-volume').value);
    if ($('set-sfx')) settings.sfxVolume = parseFloat($('set-sfx').value);
    if ($('set-music')) settings.musicVolume = parseFloat($('set-music').value);
    if ($('set-touch')) settings.touch = $('set-touch').checked;
    if ($('set-sound')) settings.sound = $('set-sound').checked;
    if ($('set-music-enabled')) settings.musicEnabled = $('set-music-enabled').checked;
    if ($('set-minimap')) settings.minimap = $('set-minimap').checked;
    if ($('set-shake')) settings.shake = $('set-shake').checked;
    saveSettings();
    applySettingsToGame();
    syncHomeCommandDeck();
    if (settings.musicEnabled === false) stopMusic();
    else if (!state.inGame) startMusic();
    $('settings-saved').textContent = 'Settings saved.';
    setTimeout(() => $('settings-saved').textContent = '', 2000);
    sfxUi();
  });

  const resetBtn = $('btn-reset-settings');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
      saveSettings();
      syncSettingsUI();
      syncGraphicsUI();
      applySettingsToGame();
      syncHomeCommandDeck();
      if (settings.musicEnabled !== false && !state.inGame) startMusic();
      $('settings-saved').textContent = 'Defaults restored.';
      setTimeout(() => $('settings-saved').textContent = '', 2000);
      sfxUi('toggle');
    });
  }

  // Live volume feedback while dragging sliders.
  const liveVolume = () => {
    settings.volume = parseFloat($('set-volume').value);
    settings.sfxVolume = parseFloat($('set-sfx').value);
    settings.musicVolume = parseFloat($('set-music').value);
    applyVolumes();
  };
  ['set-volume', 'set-sfx', 'set-music'].forEach(id => $(id)?.addEventListener('input', liveVolume));
  $('set-zoom')?.addEventListener('input', () => {
    const zoom = Math.max(0.72, Math.min(1.6, parseFloat($('set-zoom').value) || 1));
    $('set-zoom-value').textContent = zoom.toFixed(2) + 'x';
    settings.cameraZoom = zoom;
    if (state.game) state.game.setCameraZoom(zoom);
  });
  $('set-rotate2d')?.addEventListener('change', () => {
    settings.cameraRotate2d = $('set-rotate2d').checked;
    if (state.game) state.game.setCameraRotate2d(settings.cameraRotate2d);
  });
}

function applySettingsToGame() {
  applyVolumes();
  if (state.game) {
    state.game.applyQuality(settings.quality);
    if (state.game.environmentId !== settings.environment) state.game.setEnvironment(settings.environment);
    state.game.setWeather(settings.weather);
    if (settings.timeOfDay != null) state.game.setTimeOfDay(settings.timeOfDay);
    else state.game.setTimeOfDay(null);
    state.game.setCameraZoom(settings.cameraZoom);
    state.game.setCameraRotate2d(!!settings.cameraRotate2d);
    if (!state.inGame) state.game.cameraMode = CAMERA_MODES.includes(settings.camera) ? settings.camera : '3d';
  }
  updateTouchControlsVisibility();
  const mm = document.querySelector('.mini-map-wrap');
  if (mm) mm.style.display = settings.minimap ? '' : 'none';
}

/* ---------- Fullscreen (real Fullscreen API) ---------- */
let _fsToastTimer = null;
function showFsToast(message) {
  const el = ui.fsToast;
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(_fsToastTimer);
  _fsToastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

/* ---------- Startup error UI (WebGL / engine init failures) ---------- */
function showStartupError(message) {
  state.startupError = message;
  if (ui.startupErrorMessage) ui.startupErrorMessage.textContent = message;
  if (ui.startupError) ui.startupError.classList.remove('hidden');
  // Keep the canvas visible but darkened; the error panel is on top.
  if (ui.canvas) ui.canvas.style.opacity = '0.25';
}

function hideStartupError() {
  state.startupError = null;
  if (ui.startupError) ui.startupError.classList.add('hidden');
  if (ui.canvas) ui.canvas.style.opacity = '';
}

function setupStartupErrorHandlers() {
  if (ui.btnStartupRetry) {
    ui.btnStartupRetry.addEventListener('click', () => {
      hideStartupError();
      boot().catch((err) => {
        console.error('Boot retry failed:', err);
        showStartupError(err && err.message ? err.message : 'Retry failed. Refresh the page.');
      });
    });
  }
  if (ui.btnStartupDismiss) {
    ui.btnStartupDismiss.addEventListener('click', () => {
      hideStartupError();
    });
  }
}

/* ---------- Canvas error UI (shown when rendering fails) ---------- */
function showCanvasError(message) {
  state.canvasError = message;
  if (ui.canvasErrorMessage) ui.canvasErrorMessage.textContent = message;
  if (ui.canvasError) ui.canvasError.classList.add('visible');
  if (ui.canvas) ui.canvas.style.opacity = '0.3';
}

function hideCanvasError() {
  state.canvasError = null;
  if (ui.canvasError) ui.canvasError.classList.remove('visible');
  if (ui.canvas) ui.canvas.style.opacity = '';
}

function setupCanvasErrorHandlers() {
  if (ui.btnCanvasErrorRetry) {
    ui.btnCanvasErrorRetry.addEventListener('click', () => {
      hideCanvasError();
      // Retry: re-run boot() to re-initialize the game engine.
      boot().catch((err) => {
        console.error('Canvas error retry failed:', err);
        showCanvasError(err && err.message ? err.message : 'Retry failed. Refresh the page.');
      });
    });
  }
}

/* ---------- Global error safety net ---------- */
function setupGlobalErrorHandlers() {
  window.addEventListener('unhandledrejection', (ev) => {
    console.warn('Unhandled promise rejection:', ev.reason);
  });
  window.addEventListener('error', (ev) => {
    const msg = String(ev.message || '');
    // Ignore benign browser ResizeObserver / external script notifications so
    // they never cover the game canvas with a black error screen.
    if (!msg || msg.includes('ResizeObserver')) return;
    console.error('Uncaught error:', msg, ev.filename, ev.lineno);
  });
}

function updateFullscreenUi(isFs) {
  // Toggle the class first so CSS (.is-fullscreen #game-canvas) applies
  // before we measure canvas dimensions.
  document.body.classList.toggle('is-fullscreen', !!isFs);
  $$('[data-fullscreen-toggle]').forEach((btn) => {
    btn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
    btn.classList.toggle('is-active', !!isFs);
    const label = btn.querySelector('.fs-btn-label');
    if (label) label.textContent = isFs ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
    if (btn.id === 'btn-fullscreen-settings') btn.textContent = isFs ? 'EXIT FULLSCREEN' : 'ENTER FULLSCREEN';
    if (btn.id === 'btn-fullscreen-pause') btn.textContent = isFs ? 'EXIT FULLSCREEN' : 'TOGGLE FULLSCREEN';
  });

  // Resize chain: immediate RAF + multiple setTimeout fallbacks. Fullscreen
  // transitions complete asynchronously on some browsers (especially mobile
  // Android Chrome), so a single RAF may measure stale dimensions. Each stage
  // re-measures the canvas and re-renders; the final stages force a resize
  // to recover from a cached stale size.
  function doResize(force = false) {
    state.game?.resize?.(force);
    state.game?.render?.();
    try { state.garage?.resize?.(); } catch { /* garage not created yet */ }
  }
  requestAnimationFrame(() => doResize(false));
  setTimeout(() => doResize(false), 100);
  setTimeout(() => doResize(false), 400);
  setTimeout(() => doResize(true), 800);
  setTimeout(() => doResize(true), 1600);
}

function setupFullscreen() {
  state.fullscreen = createFullscreenController({
    doc: document,
    win: window,
    // Fullscreen document.body so #game-root, #menu-layer (Home/Lobby showroom,
    // pause, settings, results, exit buttons) and touch controls all share the
    // same fullscreen top layer.
    root: document.body,
    onChange: updateFullscreenUi,
    onError: (message) => showFsToast(message),
  });
  state.fullscreen.attach();
  updateFullscreenUi(state.fullscreen.isFullscreen());
  $$('[data-fullscreen-toggle]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sfxUi();
      if (!state.fullscreen.isSupported()) {
        showFsToast('Fullscreen is not supported by this browser.');
        return;
      }
      state.fullscreen.toggle();
    });
  });
}

function handleAdaptiveQuality(quality) {
  if (!quality) return;
  // Never overwrite the user's saved quality preset; adjust only for this session.
  showRaceMessage(`AUTO QUALITY (TEMP): ${String(quality).toUpperCase()}`, 1800);
}

/* ---------- Garage ---------- */
function ensureGaragePreview() {
  // Created lazily so the menu does not hold a second WebGL context on low-memory devices.
  if (state.garage) return;
  try {
    state.garage = new GaragePreview($('garage-canvas'));
  } catch (e) {
    console.warn('Garage preview unavailable', e);
    state.garage = null;
  }
}

function setupGarage() {
  const grid = $('color-grid');
  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('.color-swatch');
    if (!btn) return;
    profile.carColor = btn.dataset.color;
    saveProfile();
    syncGarageUI();
    refreshPlayerCarIfIdle();
    sfxUi();
  });

  const bindOption = (containerId, selector, datasetKey, profileKey) => {
    const box = $(containerId);
    if (!box) return;
    box.addEventListener('click', (e) => {
      const btn = e.target.closest(selector);
      if (!btn) return;
      profile[profileKey] = btn.dataset[datasetKey];
      saveProfile();
      syncGarageUI();
      refreshPlayerCarIfIdle();
      sfxUi();
    });
  };
  bindOption('finish-options', '[data-finish]', 'finish', 'finish');
  bindOption('stripe-options', '[data-stripe]', 'stripe', 'stripeStyle');
  bindOption('wheel-options', '[data-wheel]', 'wheel', 'wheelStyle');
  bindOption('spoiler-options', '[data-spoiler]', 'spoiler', 'spoilerStyle');
  bindOption('decal-options', '[data-decal]', 'decal', 'decal');
  bindOption('tint-options', '[data-tint]', 'tint', 'windowTint');
  bindOption('underglow-options', '[data-underglow]', 'underglow', 'underglowColor');
  bindOption('rim-options', '[data-rim]', 'rim', 'rimColor');
  bindOption('headlight-options', '[data-headlight]', 'headlight', 'headlightColor');
  bindOption('taillight-options', '[data-taillight]', 'taillight', 'taillightColor');

  const upgradesEl = $('upgrade-list');
  if (upgradesEl) {
    const applyUpgradeInput = (e) => {
      const el = e.target.closest('[data-upgrade]');
      if (!el) return;
      const key = el.dataset.upgrade;
      if (!UPGRADE_KEYS.includes(key)) return;
      profile.upgrades = normalizeUpgrades({ ...(profile.upgrades || {}), [key]: Number(el.value) });
      saveProfile();
      syncGarageUI();
      refreshPlayerCarIfIdle();
    };
    upgradesEl.addEventListener('input', applyUpgradeInput);
    upgradesEl.addEventListener('change', () => sfxUi());
  }

  const STYLE_PRESETS = {
    cyber:   { carColor: '#00e5ff', finish: 'gloss',    stripeStyle: 'dual',   decal: 'chevron', wheelStyle: 'spoke',   spoilerStyle: 'wing', windowTint: 'dark',   underglowColor: '#00e5ff', rimColor: '#00e5ff', headlightColor: '#00e5ff', taillightColor: '#ff2bd6' },
    stealth: { carColor: '#2b8cff', finish: 'matte',    stripeStyle: 'none',   decal: 'none',    wheelStyle: 'disc',    spoilerStyle: 'lip',  windowTint: 'limo',   underglowColor: '#2b8cff', rimColor: '#20242e', headlightColor: '#dafaff', taillightColor: '#ff2a5c' },
    solar:   { carColor: '#ffb02e', finish: 'metallic', stripeStyle: 'center', decal: 'number',  wheelStyle: 'turbine', spoilerStyle: 'wing', windowTint: 'medium', underglowColor: '#ffd23b', rimColor: '#ffd23b', headlightColor: '#ffd23b', taillightColor: '#ff7b2e' },
    plasma:  { carColor: '#ff2bd6', finish: 'chrome',   stripeStyle: 'side',   decal: 'flame',   wheelStyle: 'turbine', spoilerStyle: 'wing', windowTint: 'dark',   underglowColor: '#a86bff', rimColor: '#ff2bd6', headlightColor: '#a86bff', taillightColor: '#00e5ff' },
  };
  const presetsBox = $('garage-presets');
  if (presetsBox) {
    presetsBox.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-style-preset]');
      if (!btn) return;
      const spec = STYLE_PRESETS[btn.dataset.stylePreset];
      if (!spec) return;
      Object.assign(profile, spec);
      saveProfile();
      syncGarageUI();
      refreshPlayerCarIfIdle();
      syncHomeCommandDeck();
      sfxUi('toggle');
    });
  }
  const maxTuneBtn = $('btn-garage-max-tune');
  if (maxTuneBtn) {
    maxTuneBtn.addEventListener('click', () => {
      profile.upgrades = normalizeUpgrades(Object.fromEntries(UPGRADE_KEYS.map(k => [k, MAX_UPGRADE_LEVEL])));
      saveProfile();
      syncGarageUI();
      refreshPlayerCarIfIdle();
      syncHomeCommandDeck();
      sfxUi('toggle');
    });
  }
  const resetTuneBtn = $('btn-garage-reset-tune');
  if (resetTuneBtn) {
    resetTuneBtn.addEventListener('click', () => {
      profile.upgrades = normalizeUpgrades({});
      saveProfile();
      syncGarageUI();
      refreshPlayerCarIfIdle();
      syncHomeCommandDeck();
      sfxUi('back');
    });
  }
}

function refreshPlayerCarIfIdle() {
  if (state.game && !state.inGame) state.game.createPlayerCar();
}

function syncGarageUI() {
  const baseVeh = getVehicle(state.garageVehicleId || profile.vehicleId);
  const veh = getUpgradedVehicle(baseVeh.id, profile.upgrades);
  state.garageVehicleId = baseVeh.id;
  const appearance = getProfileAppearance(profile);
  const upgrades = getProfileUpgrades(profile);

  $$('.color-swatch[data-color]').forEach(sw => sw.classList.toggle('selected', sw.dataset.color.toLowerCase() === appearance.color));
  $$('#finish-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.finish === appearance.finish));
  $$('#stripe-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.stripe === appearance.stripeStyle));
  $$('#wheel-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.wheel === appearance.wheelStyle));
  $$('#spoiler-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.spoiler === appearance.spoilerStyle));
  $$('#decal-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.decal === appearance.decal));
  $$('#tint-options .opt-btn').forEach(b => b.classList.toggle('selected', b.dataset.tint === appearance.windowTint));
  $$('#underglow-options .color-swatch').forEach(sw => sw.classList.toggle('selected', sw.dataset.underglow.toLowerCase() === appearance.underglowColor));
  $$('#rim-options .color-swatch').forEach(sw => sw.classList.toggle('selected', sw.dataset.rim.toLowerCase() === appearance.rimColor));
  $$('#headlight-options .color-swatch').forEach(sw => sw.classList.toggle('selected', sw.dataset.headlight.toLowerCase() === appearance.headlightColor));
  $$('#taillight-options .color-swatch').forEach(sw => sw.classList.toggle('selected', sw.dataset.taillight.toLowerCase() === appearance.taillightColor));

  $$('#upgrade-list [data-upgrade]').forEach(el => {
    const key = el.dataset.upgrade;
    const lvl = upgrades[key] || 0;
    el.max = String(MAX_UPGRADE_LEVEL);
    el.value = String(lvl);
    const val = document.querySelector(`[data-upgrade-val="${key}"]`);
    if (val) val.textContent = 'LV ' + lvl;
  });

  const category = state.garageCategory || 'All';
  renderCategoryTabs($('garage-categories'), VEHICLE_CATEGORIES, category, (c) => {
    state.garageCategory = c;
    syncGarageUI();
    sfxUi();
  });
  renderVehicleList($('vehicle-list'), baseVeh.id, (id) => {
    state.garageVehicleId = id;
    profile.vehicleId = id;
    const v = getVehicle(id);
    if (!profile.carColor || profile.carColor === getVehicle(profile._lastVehicleId)?.defaultColor) {
      profile.carColor = v.defaultColor;
    }
    profile._lastVehicleId = id;
    saveProfile();
    syncGarageUI();
    refreshPlayerCarIfIdle();
    sfxUi();
  }, category);

  const [code, ...rest] = baseVeh.name.split(' ');
  $('garage-car-name').innerHTML = `${escapeHtml(code)} <span class="accent">${escapeHtml(rest.join(' '))}</span>`;
  $('garage-car-desc').textContent = baseVeh.subtitle;

  const pct = (v, max) => Math.max(0, Math.min(100, Math.round((v / max) * 100)));
  $('stat-speed').style.width = pct(veh.topSpeed, 85) + '%';
  $('stat-accel').style.width = pct(veh.accel, 40) + '%';
  $('stat-handling').style.width = pct(veh.grip, 1.5) + '%';
  $('stat-nitro').style.width = pct(veh.nitroMax, 180) + '%';
  const totalLv = UPGRADE_KEYS.reduce((sum, k) => sum + (upgrades[k] || 0), 0);
  $('garage-stats-text').innerHTML =
    `<span>TOP ${Math.round(veh.topSpeed * 3.6)} km/h</span>` +
    `<span>ACCEL ${veh.accel.toFixed(1)} m/s²</span>` +
    `<span>GRIP ${Math.round(veh.grip * 100)}%</span>` +
    `<span>NITRO ×${veh.nitroBoost.toFixed(2)}</span>` +
    `<span>TANK ${veh.nitroMax}</span>` +
    `<span>UPGRADES ${totalLv}/${MAX_UPGRADE_LEVEL * UPGRADE_KEYS.length}</span>`;

  if (state.garage) {
    state.garage.setVehicle(baseVeh.id, {
      ...appearance,
      upgradeLevels: veh.upgradeLevels || upgrades,
    });
  }
  syncHomeCommandDeck();
}

/* ---------- Leaderboard ---------- */
async function fetchLeaderboard() {
  try {
    const res = await fetch('/api/leaderboard');
    if (!res.ok) throw new Error('bad response');
    const data = await res.json();
    state.leaderboard = data;
    renderLeaderboard(data);
  } catch {
    renderLeaderboard(state.leaderboard);
  }
}

function renderLeaderboard(data) {
  const top = (data && data.top) ? data.top : [];
  const recent = (data && data.recent) ? data.recent : [];
  const xpTop = (data && data.xpTop) ? data.xpTop : [];

  const topBody = $('lb-top-body');
  topBody.innerHTML = top.length === 0
    ? '<tr><td colspan="6" class="empty-cell">No race records yet. Be the first to race!</td></tr>'
    : top.map((r, i) => `
      <tr>
        <td class="lb-rank ${i < 3 ? 'top' : ''}">${i + 1}</td>
        <td><div class="lb-driver"><span class="lb-dot" style="background:${escapeHtml(r.car_color || '#00e5ff')}"></span><span>${escapeHtml(r.player_name)}</span></div></td>
        <td>${r.wins || 0}</td>
        <td>${r.races || 0}</td>
        <td>${formatTime(r.best_total_ms)}</td>
        <td>${formatTime(r.best_lap_ms)}</td>
      </tr>
    `).join('');

  const xpBody = $('lb-xp-body');
  if (xpBody) {
    xpBody.innerHTML = xpTop.length === 0
      ? '<tr><td colspan="5" class="empty-cell">No XP ranking yet. Finish a race to appear here.</td></tr>'
      : xpTop.map((r, i) => `
        <tr>
          <td class="lb-rank ${i < 3 ? 'top' : ''}">${i + 1}</td>
          <td><div class="lb-driver"><span class="lb-dot" style="background:${escapeHtml(r.car_color || '#00e5ff')}"></span><span>${escapeHtml(r.player_name)}</span></div></td>
          <td>LV ${levelForXp(r.xp || 0)}</td>
          <td>${r.xp || 0}</td>
          <td>${r.wins || 0}</td>
        </tr>
      `).join('');
  }

  const recentBody = $('lb-recent-body');
  recentBody.innerHTML = recent.length === 0
    ? '<tr><td colspan="5" class="empty-cell">No recent races yet.</td></tr>'
    : recent.map((r) => `
      <tr>
        <td><div class="lb-driver"><span class="lb-dot" style="background:${escapeHtml(r.car_color || '#00e5ff')}"></span><span>${escapeHtml(r.player_name)}</span></div></td>
        <td>${r.finished ? (r.position || '-') : 'DNF'}</td>
        <td>${formatTime(r.total_time_ms)}</td>
        <td>${formatTime(r.best_lap_ms)}</td>
        <td>${escapeHtml((r.mode || '').replace('_', ' '))}</td>
      </tr>
    `).join('');
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- Multiplayer / Lobby ---------- */
function setupLobbyActions() {
  $('btn-quick-match').addEventListener('click', () => { sfxUi(); quickMatch(); });
  $('btn-create-room').addEventListener('click', onCreateRoom);
  $('btn-join-code').addEventListener('click', onJoinCode);
  $('btn-refresh-rooms').addEventListener('click', () => { net.refreshRooms(); sfxUi(); });
  $('btn-refresh-leaderboard').addEventListener('click', () => { fetchLeaderboard(); loadGlobalStats().catch(() => {}); sfxUi(); });
  $('btn-leave-room').addEventListener('click', onLeaveRoom);
  $('btn-ready').addEventListener('click', onToggleReady);
  $('btn-start-race').addEventListener('click', onHostStartRace);
  $('btn-copy-code').addEventListener('click', copyRoomCode);
  $('mp-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') onJoinCode(); });
}

function mpNameValue() {
  return ($('mp-player-name').value.trim() || profile.name || 'Racer').slice(0, 16);
}

// Sanitized appearance + upgrades sent with every room request so opponents see
// the same paint, body kit, lights and performance parts the driver uses.
function profileNetPayload() {
  return {
    appearance: getProfileAppearance(profile),
    upgrades: getProfileUpgrades(profile),
  };
}

async function quickMatch() {
  clearMpError();
  const playerName = mpNameValue();
  profile.name = playerName; saveProfile(); syncProfileUI();
  const btn = $('btn-quick-match');
  const oldLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'SEARCHING…';
  const res = await net.quickMatch({
    playerName,
    carColor: profile.carColor,
    carId: profile.vehicleId || 'apex',
    totalLaps: 3,
    maxPlayers: 4,
    ...profileNetPayload(),
  });
  btn.disabled = false;
  btn.textContent = oldLabel;
  if (!res.ok) {
    showScreen('screen-multiplayer');
    showMpError(res.error || 'Could not find a match.');
    return;
  }
  state.currentRoom = res.room;
  sfxLobbyJoin();
  showScreen('screen-lobby');
  renderLobby(res.room);
  if (res.matched) showRaceMessage('MATCH FOUND — ROOM ' + res.room.code, 1800);
}

async function onCreateRoom() {
  clearMpError();
  const playerName = mpNameValue();
  profile.name = playerName; saveProfile(); syncProfileUI();
  const payload = {
    playerName,
    roomName: $('mp-room-name').value.trim() || `${playerName}'s Room`,
    carColor: profile.carColor,
    carId: profile.vehicleId || 'apex',
    isPrivate: $('mp-private').checked,
    mode: 'multiplayer',
    totalLaps: parseInt($('mp-laps').value, 10) || 3,
    maxPlayers: parseInt($('mp-max').value, 10) || 4,
    environment: $('mp-environment').value || 'neon_city',
    ...profileNetPayload(),
  };
  $('btn-create-room').disabled = true;
  const res = await net.createRoom(payload);
  $('btn-create-room').disabled = false;
  if (!res.ok) { sfxUi('error'); return showMpError(res.error || 'Could not create room.'); }
  state.currentRoom = res.room;
  sfxLobbyJoin();
  showScreen('screen-lobby');
  renderLobby(res.room);
}

async function onJoinCode() {
  clearMpError();
  const code = $('mp-code').value.trim().toUpperCase();
  if (!code) return showMpError('Enter a room code.');
  const playerName = mpNameValue();
  profile.name = playerName; saveProfile(); syncProfileUI();
  const res = await net.joinRoom({ code, playerName, carColor: profile.carColor, carId: profile.vehicleId || 'apex', ...profileNetPayload() });
  if (!res.ok) { sfxUi('error'); return showMpError(res.error || 'Could not join room.'); }
  state.currentRoom = res.room;
  sfxLobbyJoin();
  showScreen('screen-lobby');
  renderLobby(res.room);
}

async function joinRoomByCode(code) {
  clearMpError();
  const playerName = mpNameValue();
  profile.name = playerName; saveProfile(); syncProfileUI();
  const res = await net.joinRoom({ code, playerName, carColor: profile.carColor, carId: profile.vehicleId || 'apex', ...profileNetPayload() });
  if (!res.ok) {
    sfxUi('error');
    showMpError(res.error || 'Could not join room.');
    return;
  }
  state.currentRoom = res.room;
  sfxLobbyJoin();
  showScreen('screen-lobby');
  renderLobby(res.room);
}

async function onLeaveRoom() {
  sfxUi('back');
  state._mpGridPrepared = false;
  await net.leaveRoom();
  state.currentRoom = null;
  showScreen('screen-multiplayer');
  net.refreshRooms();
}

async function onToggleReady() {
  if (!state.currentRoom || state.currentRoom.state !== 'lobby') return;
  const btn = $('btn-ready');
  if (btn.disabled) return;
  btn.disabled = true;
  const myId = net.playerId;
  const me = (state.currentRoom.players || []).find(p => p.id === myId);
  const next = !(me && me.ready);
  sfxUi('toggle');
  await net.setReady(next);
  btn.disabled = false;
}

async function onHostStartRace() {
  $('lobby-error').textContent = '';
  const btn = $('btn-start-race');
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await net.startRace();
  btn.disabled = false;
  if (res && !res.ok) {
    sfxUi('error');
    $('lobby-error').textContent = res.error || 'Could not start race.';
  } else {
    sfxUi('toggle');
  }
}

function copyRoomCode() {
  const code = state.currentRoom?.code;
  if (!code) return;
  navigator.clipboard?.writeText(code).catch(() => {});
  $('btn-copy-code').textContent = 'COPIED!';
  setTimeout(() => $('btn-copy-code').textContent = 'COPY', 1200);
}

function showMpError(msg) { $('mp-error').textContent = msg; }
function clearMpError() { $('mp-error').textContent = ''; }

function renderRoomList(rooms) {
  const list = $('room-list');
  if (!rooms || rooms.length === 0) {
    list.innerHTML = '<div class="empty-state">No open rooms right now. Create one or hit Quick Match!</div>';
    return;
  }
  list.innerHTML = rooms.map(r => `
    <div class="room-item">
      <div>
        <div class="room-name">${escapeHtml(r.name)}</div>
        <div class="room-meta">CODE: ${escapeHtml(r.code)} · ${escapeHtml((ENVIRONMENTS[r.environment]?.name || 'NEON CITY'))} · ${r.totalLaps} laps · ${escapeHtml(r.state)}</div>
      </div>
      <div class="room-players">${r.playerCount}/${r.maxPlayers}</div>
      <button class="btn-secondary room-join-btn" data-join="${escapeHtml(r.code)}" ${r.state !== 'lobby' ? 'disabled' : ''}>JOIN</button>
    </div>
  `).join('');
  list.querySelectorAll('[data-join]').forEach(btn => {
    btn.addEventListener('click', () => {
      const code = btn.getAttribute('data-join');
      if (code) joinRoomByCode(code);
    });
  });
}

function renderLobby(room) {
  if (!room) return;
  state.currentRoom = room;
  $('lobby-room-code').textContent = room.code;
  $('lobby-code-copy').textContent = room.code;
  $('lobby-room-name').textContent = room.name;
  $('lobby-room-mode').textContent = (room.mode || 'multiplayer').toUpperCase();
  $('lobby-room-laps').textContent = String(room.totalLaps);
  const host = (room.players || []).find(p => p.isHost);
  $('lobby-room-host').textContent = host ? host.name : '-';
  $('lobby-count').textContent = `${room.playerCount}/${room.maxPlayers}`;

  const myId = net.playerId;
  const me = (room.players || []).find(p => p.id === myId);
  const inCountdown = room.state === 'countdown';
  $('btn-ready').textContent = (me && me.ready) ? 'UNREADY' : 'READY UP';
  $('btn-ready').classList.toggle('btn-primary', !(me && me.ready));
  $('btn-ready').classList.toggle('btn-secondary', !!(me && me.ready));
  $('btn-ready').disabled = inCountdown;

  const isHost = room.hostId === myId;
  $('btn-start-race').style.display = isHost ? '' : 'none';
  $('btn-start-race').disabled = inCountdown;
  const banner = $('lobby-countdown-banner');
  if (banner) banner.classList.toggle('hidden', !inCountdown);

  const readyCount = (room.players || []).filter(p => p.ready && p.connected !== false).length;
  $('lobby-note').textContent = inCountdown
    ? 'Countdown running — race grid locked!'
    : (isHost
      ? `Host controls ready (${readyCount}/${room.playerCount} ready). Race starts when all ready or when you press Start.`
      : `Ready check (${readyCount}/${room.playerCount} ready). Race starts once everyone is ready or host starts.`);

  const list = $('lobby-player-list');
  const players = room.players || [];
  const slots = Math.max(room.maxPlayers || 4, players.length);
  let html = players.map((p, idx) => {
    const veh = getVehicle(p.carId || 'apex');
    const online = p.connected !== false;
    return `
    <div class="lobby-player" style="--slot-color:${escapeHtml(p.carColor || '#00e5ff')}">
      <div class="lobby-car-preview">
        <span class="lobby-slot-num">P${idx + 1}</span>
        <span class="lobby-car-dot" style="background:${escapeHtml(p.carColor || '#00e5ff')}"></span>
      </div>
      <div class="lobby-player-name">
        <div class="lobby-name-line">
          <span class="lobby-conn-dot ${online ? 'on' : 'off'}" title="${online ? 'Connected' : 'Disconnected'}"></span>
          <span>${escapeHtml(p.name)}</span>
          ${p.id === myId ? '<span class="lobby-you-tag">YOU</span>' : ''}
        </div>
        <span class="lobby-player-car">${escapeHtml(veh.name)} · ${escapeHtml((veh.category || 'Sports').toUpperCase())}</span>
      </div>
      ${p.isHost ? '<div class="lobby-player-host">HOST</div>' : '<div></div>'}
      <div class="lobby-player-ready ${p.ready ? 'is-ready' : ''}">${!online ? 'OFFLINE' : (p.ready ? 'READY' : 'WAITING')}</div>
    </div>`;
  }).join('');
  for (let i = players.length; i < slots; i++) {
    html += `
    <div class="lobby-player lobby-player-empty">
      <div class="lobby-car-preview"><span class="lobby-slot-num">P${i + 1}</span><span class="lobby-car-dot"></span></div>
      <div class="lobby-player-name">OPEN GRID SLOT<span class="lobby-player-car">Waiting for challenger…</span></div>
      <div></div>
      <div class="lobby-player-ready">EMPTY</div>
    </div>`;
  }
  list.innerHTML = html;
}

/* ---------- Network handlers ---------- */
function setupNetworkHandlers() {
  net.on('_connected', () => {
    ui.connectionBadge.classList.add('online');
    ui.connectionBadge.querySelector('.conn-text').textContent = 'ONLINE';
    net.refreshRooms();
  });
  net.on('_disconnected', () => {
    ui.connectionBadge.classList.remove('online');
    ui.connectionBadge.querySelector('.conn-text').textContent = 'OFFLINE';
    if (state.inGame && state.game?.mode === 'multiplayer') {
      showRaceMessage('CONNECTION LOST — RECONNECTING…', 2500);
    }
  });

  net.on('_rejoined', (room) => {
    state.currentRoom = room;
    if (!room) return;
    const g = state.game;
    const me = (room.players || []).find(p => p.id === net.playerId);
    const inMultiplayerGame = state.inGame && g.mode === 'multiplayer';

    if (!inMultiplayerGame) {
      if (room.state === 'racing') {
        startMultiplayerRaceLocally({ room, totalLaps: room.totalLaps, elapsedMs: room.elapsedMs || 0 });
        if (me) g.snapLocalPlayerToServer(me);
        g.syncPickupStates(room.pickups);
        handleCountdown({ value: 0, go: true });
        unlockAudio();
        startEngine(g.player?.carId || profile.vehicleId || 'apex');
        showRaceMessage('RECONNECTED', 1500);
        return;
      }
      showScreen('screen-lobby');
      renderLobby(room);
      if (room.state === 'finished') {
        $('lobby-error').textContent = 'That race has finished — leave the room or wait for a rematch.';
      }
      return;
    }

    if (room.state === 'lobby') {
      exitToLobbyAfterRace();
      $('lobby-error').textContent = 'Connection was interrupted — race cancelled.';
      return;
    }
    if (room.state === 'countdown') {
      g.resetRaceCommon();
      g.setEnvironment(room.environment || 'neon_city');
      positionLocalPlayerForRoom(room);
      g.syncRoomPlayers(room.players);
      g.syncPickupStates(room.pickups);
      showRaceMessage('RECONNECTED', 1500);
      return;
    }
    if (room.state === 'racing') {
      if (!g.raceStarted) {
        startMultiplayerRaceLocally({ room, totalLaps: room.totalLaps, elapsedMs: room.elapsedMs || 0 });
        if (me) g.snapLocalPlayerToServer(me);
        g.syncPickupStates(room.pickups);
        handleCountdown({ value: 0, go: true });
        unlockAudio();
        startEngine(g.player?.carId || profile.vehicleId || 'apex');
      } else if (me) {
        g.snapLocalPlayerToServer(me);
        g.syncPickupStates(room.pickups);
        showRaceMessage('RECONNECTED', 1500);
      } else {
        g.syncPickupStates(room.pickups);
      }
      return;
    }
    if (room.state === 'finished' && me) {
      g.snapLocalPlayerToServer(me);
    }
  });

  net.on('_rejoin_failed', (res) => {
    const msg = (res && res.error) || 'Connection to the room was lost.';
    if (state.inGame && state.game?.mode === 'multiplayer') {
      quitToMenu();
      showScreen('screen-multiplayer');
      showMpError(`${msg} Please create or join a room again.`);
    } else if ($('screen-lobby').classList.contains('active')) {
      state.currentRoom = null;
      net.room = null;
      showScreen('screen-multiplayer');
      showMpError(`${msg} Please create or join a room again.`);
    }
  });

  net.on('room:list', (rooms) => renderRoomList(rooms));
  net.on('leaderboard:data', (data) => { state.leaderboard = data; renderLeaderboard(data); });
  net.on('room:state', (room) => {
    state.currentRoom = room;
    if (state.inGame && state.game?.mode === 'multiplayer' && state.game.raceActive) {
      state.game.syncPickupStates(room.pickups);
    }
    if ($('screen-lobby').classList.contains('active')) renderLobby(room);
  });

  net.on('pickup:collected', (data) => {
    if (state.game && data) state.game.applyPickupCollected(data);
  });

  net.on('race:countdown', ({ value }) => {
    const room = state.currentRoom || net.room;
    if (!state.inGame || !state._mpGridPrepared) {
      prepareMultiplayerGrid(room);
    }
    if (settings.sound) sfxCountdown();
    handleCountdown({ value, go: false });
  });

  net.on('race:go', (payload) => {
    const g = state.game;
    if (state.inGame && g?.mode === 'multiplayer' && g.raceStarted) return;
    const room = state.currentRoom || net.room;
    const elapsed = (payload && payload.serverNow != null && payload.startAt != null)
      ? payload.serverNow - payload.startAt
      : 0;
    startMultiplayerRaceLocally({
      room,
      totalLaps: payload.totalLaps || room?.totalLaps || 3,
      elapsedMs: elapsed,
      environment: payload.environment || room?.environment,
    });
    state.game.syncPickupStates(payload.pickups);
    handleCountdown({ value: 0, go: true });
    unlockAudio();
    if (settings.sound) startEngine(state.game.player?.carId || profile.vehicleId || 'apex');
    sfxGo();
  });

  net.on('race:countdown-cancelled', () => {
    state._mpGridPrepared = false;
    if (state.inGame && state.game?.mode === 'multiplayer') {
      exitToLobbyAfterRace();
      $('lobby-error').textContent = 'Countdown cancelled — a driver left the room.';
    } else {
      $('lobby-error').textContent = 'Countdown cancelled — a driver left the room.';
    }
  });

  net.on('player:state', (pstate) => {
    if (state.game && state.inGame) state.game.upsertRemotePlayer(pstate);
  });

  net.on('race:standings', ({ standings }) => {
    if (state.game && state.inGame) state.game.applyStandings(standings);
  });

  net.on('race:finished', (payload) => {
    if (!state.game || !payload) return;
    if (!state.inGame) {
      if (payload.mode !== 'multiplayer') return;
      enterMultiplayerGame();
      state.game.mode = 'multiplayer';
      state.game.totalLaps = (state.currentRoom && state.currentRoom.totalLaps) || 3;
      state.game.resetRaceCommon();
      state.game.handleServerRaceFinished(payload, { countStats: false });
      return;
    }
    state.game.handleServerRaceFinished(payload);
  });

  net.on('player:left', ({ id, name }) => {
    if (!state.inGame) return;
    showRaceMessage(`${name || 'A driver'} disconnected`, 1500);
    if (id && state.game) state.game.removeRemotePlayer(id);
  });

  net.on('room:rematch', () => {
    if (state.inGame) exitToLobbyAfterRace();
  });

  net.on('error:msg', ({ message }) => { console.warn('Server error:', message); });
}

function prepareMultiplayerGrid(room, totalLapsOverride = null, environmentOverride = null) {
  if (!state.game) return;
  const g = state.game;
  if (!state.inGame) enterMultiplayerGame();
  g.mode = 'multiplayer';
  g.roomCode = room?.code || net.roomCode || null;
  g.totalLaps = totalLapsOverride || room?.totalLaps || 3;
  const env = environmentOverride || room?.environment || settings.environment || 'neon_city';
  if (g.environmentId !== env) g.setEnvironment(env);
  g.resetRaceCommon();
  g.player.totalLaps = g.totalLaps;
  positionLocalPlayerForRoom(room);
  if (room && room.players) g.syncRoomPlayers(room.players);
  if (room && room.pickups) g.syncPickupStates(room.pickups);
  g.setMenuSuspended(false);
  g.resize(true);
  g.snapCamera();
  g.forceRender();
  state._mpGridPrepared = true;
}

function startMultiplayerRaceLocally({ room, totalLaps, elapsedMs, environment }) {
  const g = state.game;
  if (!state.inGame || !state._mpGridPrepared || g.mode !== 'multiplayer') {
    prepareMultiplayerGrid(room, totalLaps, environment);
  } else {
    g.totalLaps = totalLaps || room?.totalLaps || g.totalLaps || 3;
    g.player.totalLaps = g.totalLaps;
    if (room && room.players) g.syncRoomPlayers(room.players);
  }
  g.raceStartAt = Date.now() - Math.max(0, elapsedMs || 0);
  g.player.lapStartMs = g.raceStartAt;
  g.raceStarted = true;
  g.raceActive = true;
  g.countdownValue = 0;
}

function positionLocalPlayerForRoom(room) {
  if (!room || !state.game) return;
  const players = room.players || [];
  const idx = players.findIndex(p => p.id === net.playerId);
  const spawnIndex = idx >= 0 ? idx : 0;
  const start = state.game.getSpawnPoint(spawnIndex);
  const p = state.game.player;
  p.x = start.x; p.z = start.z; p.heading = start.heading;
  p.y = 0; p.speed = 0;
  state.game.playerCar.position.set(p.x, 0, p.z);
  state.game.playerCar.rotation.y = p.heading;
  state.game._prevProgress = null;
}

function enterMultiplayerGame() {
  if (state.inGame) return;
  state.garage?.stop();
  state.game.cameraMode = CAMERA_MODES.includes(settings.camera) ? settings.camera : '3d';
  state.game._raceCounted = false;
  state.inGame = true;
  state.paused = false;
  stopMusic();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  state.game.setMenuSuspended(false);
  ui.menuLayer.classList.add('in-game');
  ui.hud.classList.remove('hidden');
  ui.resultsOverlay.classList.add('hidden');
  ui.pauseOverlay.classList.add('hidden');
  applySettingsToGame();
  updateTouchControlsVisibility();
  if (state.currentRoom) state.game.syncRoomPlayers(state.currentRoom.players);
}

function exitToLobbyAfterRace() {
  state.inGame = false;
  state.paused = false;
  state._mpGridPrepared = false;
  if (state.game) {
    state.game.resetToStart();
    state.game.setMenuSuspended(true);
  }
  stopRaceUi();
  ui.menuLayer.classList.remove('in-game');
  ui.resultsOverlay.classList.add('hidden');
  ui.pauseOverlay.classList.add('hidden');
  if (settings.musicEnabled !== false) startMusic();
  showScreen('screen-lobby');
  if (state.currentRoom) renderLobby(state.currentRoom);
}

/* ---------- Game start / end ---------- */
async function startSolo(mode) {
  if (!state.game) {
    showStartupError('Game engine failed to initialize. WebGL may not be supported on this device.');
    return;
  }
  if (state._startingSolo) return;
  state._startingSolo = true;
  try {
    state.garage?.stop();
    if (ui.loading) {
      ui.loading.classList.remove('fade-out');
      ui.loading.style.display = '';
      ui.loading.style.opacity = '';
      ui.loading.style.visibility = '';
      setLoading(20, 'Preparing race...');
    }
    state._firstFrameRendered = false;

    state.pendingMode = mode;
    state.currentRoom = null;
    state._mpGridPrepared = false;
    const g = state.game;
    g.cameraMode = CAMERA_MODES.includes(settings.camera) ? settings.camera : '3d';
    g._raceCounted = false;
    g.setEnvironment(settings.environment || 'neon_city');
    g.setWeather(settings.weather || 'auto');
    g.setTimeOfDay(settings.timeOfDay != null ? settings.timeOfDay : null);

    const laps = (mode === 'practice' || mode === 'drift') ? 99 : (settings.soloLaps || MODES[mode]?.laps || 3);
    g.startSolo(mode, { laps, aiDifficulty: settings.aiDifficulty || 'pro' });
    g.setMenuSuspended(false);
    g.snapCamera();

    state.inGame = true;
    state.paused = false;
    stopMusic();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

    // Reveal canvas before forced render frames.
    ui.menuLayer.classList.add('in-game');
    ui.hud.classList.remove('hidden');
    ui.resultsOverlay.classList.add('hidden');
    ui.pauseOverlay.classList.add('hidden');
    applySettingsToGame();
    updateTouchControlsVisibility();

    g.resize(true);
    g.snapCamera();
    g.forceRender();
    state._firstFrameRendered = true;

    if (ui.loading) {
      setLoading(100, 'Ready');
      await new Promise((r) => setTimeout(r, 180));
      ui.loading.classList.add('fade-out');
    }
    unlockAudio();
  } finally {
    state._startingSolo = false;
  }
}

function stopRaceUi() {
  ui.hud.classList.add('hidden');
  ui.touchControls.classList.add('hidden');
  hideCountdown();
  hideRaceMessage();
}

function quitToMenu() {
  if (state.game?.mode === 'multiplayer' && net.room) {
    net.leaveRoom().catch(() => {});
    state.currentRoom = null;
  }
  state.inGame = false;
  state.paused = false;
  state._mpGridPrepared = false;
  state.game.resetToStart();
  state.game.clearRemotePlayers();
  state.game.setMenuSuspended(true);
  stopRaceUi();
  ui.menuLayer.classList.remove('in-game');
  ui.pauseOverlay.classList.add('hidden');
  ui.resultsOverlay.classList.add('hidden');
  if (settings.musicEnabled !== false) startMusic();
  showScreen('screen-home');
  fetchLeaderboard().catch(() => {});
  loadGlobalStats().catch(() => {});
}

function pauseRace() {
  if (!state.inGame || state.paused) return;
  if (!ui.resultsOverlay.classList.contains('hidden')) return;
  if (state.game.mode !== 'multiplayer' && !state.game.raceStarted) return;
  state.paused = true;
  state._pauseStartedAt = Date.now();
  state.game.clearInput();
  $$('.touch-btn.active').forEach(b => b.classList.remove('active'));
  updatePauseUi();
  ui.pauseOverlay.classList.remove('hidden');
  ui.touchControls.classList.add('hidden');
  state._wasRaceActive = state.game.raceActive;
  state._wasRaceStarted = state.game.raceStarted;
  if (state.game.mode !== 'multiplayer') {
    state.game.paused = true;
    state.game.raceActive = false;
    state.game.raceStarted = false;
  }
}

function resumeRace() {
  if (!state.inGame || !state.paused) return;
  state.paused = false;
  ui.pauseOverlay.classList.add('hidden');
  updateTouchControlsVisibility();
  if (state.game.mode !== 'multiplayer') {
    state.game.paused = false;
    state.game.raceStarted = state._wasRaceStarted;
    state.game.raceActive = state._wasRaceActive;
    if (state.game.raceStartAt) {
      const pausedFor = Date.now() - (state._pauseStartedAt || Date.now());
      state.game.raceStartAt += pausedFor;
      if (state.game.player.lapStartMs) state.game.player.lapStartMs += pausedFor;
      if (state.game.driftEndAt) state.game.driftEndAt += pausedFor;
    }
  }
}

function updatePauseUi() {
  const modeNote = $('pause-mode-note');
  const restartBtn = $('btn-restart-race');
  const quitBtn = $('btn-quit-race');
  if (!modeNote || !restartBtn || !quitBtn) return;
  if (state.game?.mode === 'multiplayer') {
    const isHost = state.currentRoom && state.currentRoom.hostId === net.playerId;
    modeNote.textContent = 'Multiplayer race keeps running while this menu is open.';
    restartBtn.textContent = isHost ? 'END RACE & RETURN TO LOBBY' : 'LEAVE RACE';
    quitBtn.textContent = 'QUIT TO MENU';
  } else {
    modeNote.textContent = 'Race paused — timer and car are frozen.';
    restartBtn.textContent = 'RESTART RACE';
    quitBtn.textContent = 'QUIT TO MENU';
  }
}

function restartRace() {
  ui.pauseOverlay.classList.add('hidden');
  ui.resultsOverlay.classList.add('hidden');
  state.paused = false;
  if (state.game.paused) state.game.paused = false;

  if (state.game.mode === 'multiplayer') {
    const isHost = state.currentRoom && state.currentRoom.hostId === net.playerId;
    if (isHost) net.requestRematch();
    else quitToMenu();
    return;
  }
  const mode = state.game.mode || state.pendingMode || 'single';
  state.game.resetToStart();
  startSolo(mode);
}

/* ---------- HUD updates ---------- */
function updateHud(data) {
  if (!state.inGame) return;
  $('hud-speed').textContent = String(data.speedKmh);
  $('hud-gear').textContent = data.gear;
  $('hud-lap').textContent = String(data.lap);
  $('hud-total-laps').textContent = String(data.totalLaps > 10 ? '∞' : data.totalLaps);
  $('hud-position').textContent = String(data.position);
  $('hud-position-total').textContent = '/' + String(data.totalPlayers);
  $('hud-timer').textContent = formatTime(data.timeMs || 0);
  const curLapEl = $('hud-cur-lap');
  if (curLapEl) curLapEl.textContent = formatTime(data.currentLapMs || 0);
  $('hud-best-lap').textContent = formatTime(data.bestLapMs);
  $('hud-last-lap').textContent = formatTime(data.lastLapMs);
  const progEl = $('hud-progress');
  if (progEl) progEl.textContent = `${data.progressPct || 0}%`;
  const wrongEl = $('wrong-way-banner');
  if (wrongEl) wrongEl.classList.toggle('hidden', !data.wrongWay);
  const muteBtn = $('btn-hud-mute');
  if (muteBtn) muteBtn.classList.toggle('is-muted', !settings.sound);
  const resetBtn = $('btn-reset-track');
  if (resetBtn) resetBtn.classList.toggle('hidden', data.mode === 'multiplayer');

  const speedRatio = Math.max(0, Math.min(1, data.speedKmh / 360));
  $('speedo-arc').setAttribute('stroke-dasharray', `${245 * speedRatio} 326`);

  // Speed FX vignette / streaks + HUD state classes
  ui.hud.classList.toggle('speed-high', speedRatio > 0.6);
  ui.hud.classList.toggle('nitro-on', !!data.nitroActive);
  if (ui.speedFx) {
    const fx = Math.max(0, Math.min(1, (speedRatio - 0.35) / 0.65));
    ui.speedFx.style.opacity = (fx * 0.85).toFixed(3);
  }

  // RPM bar
  const rpm = Math.max(0, Math.min(1, data.rpm || 0));
  const rpmEl = $('hud-rpm');
  if (rpmEl) rpmEl.style.transform = `scaleX(${rpm})`;
  const rpmPct = $('hud-rpm-pct');
  if (rpmPct) rpmPct.textContent = Math.round(rpm * 100) + '%';

  // Nitro
  const nitroRatio = Math.max(0, Math.min(1, data.nitro / data.nitroMax));
  $('hud-nitro').style.transform = `scaleX(${nitroRatio})`;
  const nitroGlow = $('hud-nitro-glow');
  if (nitroGlow) nitroGlow.style.opacity = String(data.nitroActive ? 1 : 0.35 + nitroRatio * 0.45);
  const touchNitroBtn = $('touch-nitro');
  if (touchNitroBtn) touchNitroBtn.classList.toggle('active', !!(data.nitroActive || state.game?._nitroLatched));
  ui.hud.classList.toggle('nitro-empty', nitroRatio <= 0.001);
  const pips = $$('#hud-nitro-charges .nitro-pip');
  const charges = Math.ceil(nitroRatio * 3);
  pips.forEach((pip, i) => pip.classList.toggle('empty', i >= charges));

  $('hud-mode').textContent = MODE_LABELS[data.mode] || 'RACE';
  const envEl = $('hud-env');
  if (envEl) {
    const envName = ENVIRONMENTS[data.environment]?.name || 'NEON CITY';
    const wx = data.weather && data.weather !== 'clear' ? ` · ${data.weather.toUpperCase()}` : '';
    envEl.textContent = envName + wx;
  }
  if (data.roomCode) {
    $('hud-room-code').textContent = 'ROOM: ' + data.roomCode;
    $('hud-room-code').classList.remove('hidden');
  } else {
    $('hud-room-code').classList.add('hidden');
  }

  const camLabel = $('hud-camera-label');
  if (camLabel) {
    const zoomVal = state.game?.getCameraZoom ? Number(state.game.getCameraZoom()) : 1;
    camLabel.textContent = `${CAMERA_LABELS[data.cameraMode] || '3D CHASE'} · ${zoomVal.toFixed(2)}x`;
  }

  // Drift challenge HUD
  const driftPill = $('hud-drift');
  if (driftPill) {
    const showDrift = data.mode === 'drift';
    driftPill.classList.toggle('hidden', !showDrift);
    if (showDrift) {
      $('hud-drift-score').textContent = String(data.driftScore || 0);
      $('hud-drift-combo').textContent = 'x' + (data.driftCombo || 1).toFixed(1);
      $('hud-drift-timer').textContent = data.driftRemainingMs != null ? formatTime(data.driftRemainingMs) : '';
    }
  }

  renderHudStandings(data.standings || []);
}

function renderHudStandings(standings) {
  const el = $('hud-standings');
  if (!standings || standings.length === 0) {
    el.innerHTML = '<div class="stand-row"><span class="stand-pos">1</span><span class="stand-dot" style="background:#00e5ff"></span><span class="stand-name">You</span><span class="stand-gap">--</span></div>';
    return;
  }
  const sorted = [...standings].sort((a, b) => (a.position || 99) - (b.position || 99));
  el.innerHTML = sorted.slice(0, 8).map(s => `
    <div class="stand-row ${s.isMe ? 'is-me' : ''}">
      <span class="stand-pos">${s.position || '-'}</span>
      <span class="stand-dot" style="background:${escapeHtml(s.color || '#888')}"></span>
      <span class="stand-name">${escapeHtml(s.name || 'Racer')}${s.isMe ? ' (You)' : ''}</span>
      <span class="stand-gap">${s.finished ? 'FIN' : `L${Math.max(0, s.lap || 0)}`}</span>
    </div>
  `).join('');
}

/* ---------- Countdown / messages ---------- */
function setCinematic(on) {
  ui.hud?.classList.toggle('race-intro', !!on);
  document.body.classList.toggle('cinematic-active', !!on);
  const bars = $('cinematic-bars');
  if (bars) bars.classList.toggle('show', !!on);
}

function handleCountdown({ value, go }) {
  if (go) {
    setCinematic(false);
    ui.countdownOverlay.classList.remove('hidden');
    ui.countdownValue.textContent = 'GO!';
    ui.countdownValue.classList.add('go');
    $('countdown-overlay').querySelector('.countdown-text').textContent = '';
    setTimeout(hideCountdown, 900);
  } else {
    setCinematic(true);
    ui.countdownOverlay.classList.remove('hidden');
    ui.countdownValue.textContent = String(value);
    ui.countdownValue.classList.remove('go');
    ui.countdownValue.style.animation = 'none';
    // eslint-disable-next-line no-unused-expressions
    ui.countdownValue.offsetHeight;
    ui.countdownValue.style.animation = '';
    $('countdown-overlay').querySelector('.countdown-text').textContent = 'GET READY';
  }
}

function hideCountdown() { ui.countdownOverlay.classList.add('hidden'); setCinematic(false); }

let _msgTimer = null;
function showRaceMessage(text, duration = 1200) {
  const el = ui.raceMessage;
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(_msgTimer);
  _msgTimer = setTimeout(() => el.classList.add('hidden'), duration);
}
function hideRaceMessage() { ui.raceMessage.classList.add('hidden'); clearTimeout(_msgTimer); }

/* ---------- Results ---------- */
function handleRaceFinished(payload) {
  const standings = payload.standings || [];
  const localId = payload.localPlayerId;
  const me = standings.find(s => s.id === localId) || standings[0];
  const mode = payload.mode || 'single';

  $('results-title').textContent = me && me.position === 1 ? 'VICTORY' : (me && me.finished ? `P${me.position} FINISH` : 'RACE OVER');

  const podium = $('results-podium');
  const top3 = [1, 2, 3].map(pos => standings.find(s => s.position === pos)).filter(Boolean);
  podium.innerHTML = top3.map(s => `
    <div class="podium-item ${s.position === 1 ? 'p1' : ''}">
      <div class="podium-place">P${s.position}</div>
      <div class="podium-name" style="color:${s.position === 1 ? '#ffd23b' : '#fff'}">${escapeHtml(s.name || 'Racer')}</div>
      <div class="podium-time">${s.finished ? formatTime(s.totalTimeMs || s.finishTimeMs) : 'DNF'}</div>
    </div>
  `).join('') || '<div class="podium-item p1"><div class="podium-place">P1</div><div class="podium-name">You</div><div class="podium-time">--:--.---</div></div>';

  const tbody = $('results-body');
  tbody.innerHTML = standings.map(s => `
    <tr style="${s.id === localId ? 'background:rgba(0,229,255,0.08);' : ''}">
      <td class="lb-rank ${s.position === 1 ? 'top' : ''}">${s.position}</td>
      <td><div class="lb-driver"><span class="lb-dot" style="background:${escapeHtml(s.carColor || getColorForStanding(s))}"></span><span>${escapeHtml(s.name || 'Racer')}${s.id === localId ? ' (You)' : ''}</span></div></td>
      <td>${s.finished ? formatTime(s.totalTimeMs || s.finishTimeMs) : 'DNF'}</td>
      <td>${formatTime(s.bestLapMs)}</td>
    </tr>
  `).join('');

  // Rewards (local prediction; the server persists authoritative XP on save).
  const myDrift = payload.driftScore != null
    ? payload.driftScore
    : (standings.find(s => s.id === localId)?.driftScore || 0);
  const xp = xpForResult({
    position: me?.position || 1,
    finished: !!(me && me.finished),
    lapsCompleted: me?.lap || 0,
    driftScore: myDrift,
    mode,
  });
  const prevTotalXp = state.globalStats ? (state.globalStats.xp || 0) : 0;
  $('results-xp').textContent = '+' + xp + ' XP';
  $('results-level').textContent = state.globalStats
    ? `LV ${levelForXp(prevTotalXp)} → ${levelForXp(prevTotalXp + xp)}`
    : `LV ${levelForXp(xp)}`;
  $('results-drift').textContent = mode === 'drift' ? `${myDrift} pts` : `${payload.peakSpeedKmh || 0} km/h`;
  const driftLabel = document.querySelector('#results-rewards .reward-item:nth-child(3) .reward-label');
  if (driftLabel) driftLabel.textContent = mode === 'drift' ? 'DRIFT SCORE' : 'TOP SPEED';
  $('results-time').textContent = formatTime(me ? (me.totalTimeMs || me.finishTimeMs) : 0);

  if (myDrift > (localStats.bestDriftScore || 0)) {
    localStats.bestDriftScore = myDrift;
  }
  localStats.totalDriftScore = (localStats.totalDriftScore || 0) + myDrift;
  saveLocalStats();

  const rematchBtn = $('btn-results-rematch');
  if (mode === 'multiplayer') {
    const isHost = state.currentRoom && state.currentRoom.hostId === net.playerId;
    rematchBtn.textContent = isHost ? 'REMATCH (HOST)' : 'WAITING FOR HOST';
    rematchBtn.disabled = !isHost;
    rematchBtn.style.opacity = isHost ? '' : '0.6';
    $('results-note').textContent = isHost ? 'Rematch returns everyone to the lobby.' : 'Host can start a rematch from the lobby.';
  } else {
    rematchBtn.textContent = 'RACE AGAIN';
    rematchBtn.disabled = false;
    rematchBtn.style.opacity = '';
    $('results-note').textContent = mode === 'practice'
      ? 'Practice mode: no lap limit pressure. Your best lap is saved locally.'
      : 'Result saved to the global leaderboard and persistent XP profile.';
  }

  ui.resultsOverlay.classList.remove('hidden');
  state.game.clearInput();
  $$('.touch-btn.active').forEach(b => b.classList.remove('active'));
  fetchLeaderboard().catch(() => {});
  loadGlobalStats().catch(() => {});
  syncProfileUI();
  syncHomeCommandDeck();
}

function getColorForStanding(s) {
  if (s.id === net.playerId) return profile.carColor;
  const rp = state.game?.remotePlayers?.get(s.id);
  return rp?.state?.carColor || '#888';
}

function setupResultsActions() {
  $('btn-results-rematch').addEventListener('click', () => {
    sfxUi();
    if (state.game?.mode === 'multiplayer') {
      net.requestRematch();
    } else {
      ui.resultsOverlay.classList.add('hidden');
      restartRace();
    }
  });
  $('btn-results-lobby').addEventListener('click', () => { sfxUi(); quitToMenu(); });
}

function toggleAudioMute() {
  settings.sound = !settings.sound;
  saveSettings();
  syncSettingsUI();
  applyVolumes();
  if (!settings.sound) {
    stopMusic();
    shutdownAudio();
  } else {
    unlockAudio();
    applyVolumes();
    if (state.inGame && state.game?.raceStarted) startEngine(state.game.player?.carId || profile.vehicleId || 'apex');
    else if (!state.inGame && settings.musicEnabled !== false) startMusic();
  }
  if (state.inGame) showRaceMessage(settings.sound ? 'AUDIO ON' : 'AUDIO MUTED', 800);
}

function setupPauseActions() {
  $('btn-pause').addEventListener('click', () => { if (state.paused) resumeRace(); else pauseRace(); });
  $('btn-resume').addEventListener('click', () => { sfxUi(); resumeRace(); });
  $('btn-restart-race').addEventListener('click', () => { sfxUi(); restartRace(); });
  $('btn-quit-race').addEventListener('click', () => { sfxUi(); quitToMenu(); });
  $('btn-reset-track')?.addEventListener('click', () => {
    if (!state.inGame || state.paused || !state.game) return;
    sfxUi('toggle');
    state.game.resetToTrack();
  });
  $('btn-hud-mute')?.addEventListener('click', () => {
    toggleAudioMute();
  });
}

/* ---------- Keyboard controls ---------- */
function setupKeyboard() {
  window.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code) && state.inGame) {
      e.preventDefault();
    }
    if (e.repeat) return;
    if (state.paused && !['Escape', 'KeyR', 'KeyF', 'KeyM'].includes(e.code)) return;

    switch (e.code) {
      case 'ArrowUp':
      case 'KeyW':
        state.game?.setInput('up', true); break;
      case 'ArrowDown':
      case 'KeyS':
        state.game?.setInput('down', true); break;
      case 'ArrowLeft':
      case 'KeyA':
        state.game?.setInput('left', true); break;
      case 'ArrowRight':
      case 'KeyD':
        state.game?.setInput('right', true); break;
      case 'Space':
        state.game?.setInput('brake', true); break;
      case 'ShiftLeft':
      case 'ShiftRight':
        state.game?.toggleNitro(); break;
      case 'KeyC':
        if (state.inGame && state.game) {
          state.game.toggleCameraMode();
          showRaceMessage((CAMERA_LABELS[state.game.cameraMode] || state.game.cameraMode) + ' VIEW', 800);
        }
        break;
      case 'Equal':
      case 'NumpadAdd':
        if (state.inGame && state.game) {
          e.preventDefault();
          const z = state.game.adjustCameraZoom(0.08);
          showRaceMessage(`ZOOM ${z.toFixed(2)}x`, 650);
        }
        break;
      case 'Minus':
      case 'NumpadSubtract':
        if (state.inGame && state.game) {
          e.preventDefault();
          const z = state.game.adjustCameraZoom(-0.08);
          showRaceMessage(`ZOOM ${z.toFixed(2)}x`, 650);
        }
        break;
      case 'KeyF':
        if (state.fullscreen) {
          e.preventDefault();
          state.fullscreen.toggle();
        }
        break;
      case 'KeyM':
        if (state.inGame) toggleAudioMute();
        break;
      case 'Escape':
        if (state.inGame) { if (state.paused) resumeRace(); else pauseRace(); }
        break;
      case 'KeyR':
        if (state.inGame && state.paused) restartRace();
        else if (state.inGame && !state.paused && state.game?.raceStarted) state.game.resetToTrack();
        break;
    }
  }, { passive: false });

  window.addEventListener('keyup', (e) => {
    switch (e.code) {
      case 'ArrowUp': case 'KeyW': state.game?.setInput('up', false); break;
      case 'ArrowDown': case 'KeyS': state.game?.setInput('down', false); break;
      case 'ArrowLeft': case 'KeyA': state.game?.setInput('left', false); break;
      case 'ArrowRight': case 'KeyD': state.game?.setInput('right', false); break;
      case 'Space': state.game?.setInput('brake', false); break;
    }
  }, { passive: true });
}

/* ---------- Gamepad controls (standard mapping) ---------- */
function setupGamepad() {
  const held = new Set();
  let prevEdges = {};
  let prevGamepadNitro = false;
  let raf = 0;
  let lastIdlePoll = 0;

  const clearHeld = () => {
    held.clear();
    prevGamepadNitro = false;
    state.game?.clearInput();
  };
  window.addEventListener('blur', clearHeld);
  window.addEventListener('pagehide', clearHeld);

  const poll = (now) => {
    raf = requestAnimationFrame(poll);
    // Avoid busy polling controllers while navigating menus.
    if (!state.inGame && now - lastIdlePoll < 250) return;
    lastIdlePoll = now;
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads
      ? navigator.getGamepads()
      : null;
    let active = null;
    if (pads) {
      for (const p of pads) {
        if (p && p.connected) { active = p; break; }
      }
    }
    if (!active || !state.inGame || !state.game) {
      if (held.size) clearHeld();
      prevEdges = {};
      return;
    }
    const data = readGamepadInput(active);
    if (!data) return;
    for (const [key, down] of Object.entries(data.inputs)) {
      if (key === 'nitro') {
        if (down && !prevGamepadNitro) state.game.toggleNitro();
        prevGamepadNitro = !!down;
        continue;
      }
      if (down) { held.add(key); state.game.setInput(key, true); }
      else if (held.has(key)) { held.delete(key); state.game.setInput(key, false); }
    }
    const edges = gamepadEdgeEvents(data.edges, prevEdges);
    prevEdges = data.edges;
    if (edges.pause) {
      if (state.paused) resumeRace(); else pauseRace();
    } else if (edges.camera && state.game) {
      state.game.toggleCameraMode();
      showRaceMessage((CAMERA_LABELS[state.game.cameraMode] || state.game.cameraMode) + ' VIEW', 800);
    } else if (edges.zoomIn && state.game) {
      const z = state.game.adjustCameraZoom(0.08);
      showRaceMessage(`ZOOM ${z.toFixed(2)}x`, 650);
    } else if (edges.zoomOut && state.game) {
      const z = state.game.adjustCameraZoom(-0.08);
      showRaceMessage(`ZOOM ${z.toFixed(2)}x`, 650);
    }
  };
  let active = true;
  raf = requestAnimationFrame(poll);
  window.addEventListener('pagehide', () => {
    active = false;
    cancelAnimationFrame(raf);
  });
  window.addEventListener('pageshow', () => {
    if (!active) {
      active = true;
      raf = requestAnimationFrame(poll);
    }
  });
}

/* ---------- Touch controls ---------- */
function releaseAllTouchInputs() {
  $$('.touch-btn.active').forEach(b => b.classList.remove('active'));
  if (state.game) state.game.clearInput();
}

function setupTouchControls() {
  bindTouchButton($('touch-left'), 'left');
  bindTouchButton($('touch-right'), 'right');
  bindTouchButton($('touch-gas'), 'up');
  bindTouchButton($('touch-brake'), 'down');
  bindTouchButton($('touch-drift'), 'brake');
  bindNitroToggleButton($('touch-nitro'));

  const camBtn = $('touch-camera');
  if (camBtn) {
    let camPointer = null;
    camBtn.addEventListener('pointerdown', (e) => {
      if (camPointer != null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      camPointer = e.pointerId;
      try { camBtn.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      camBtn.classList.add('active');
      if (state.game) {
        state.game.toggleCameraMode();
        showRaceMessage((CAMERA_LABELS[state.game.cameraMode] || state.game.cameraMode) + ' VIEW', 800);
      }
      unlockAudio();
    });
    const camUp = (e) => {
      if (camPointer != null && e && e.pointerId != null && e.pointerId !== camPointer) return;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      camPointer = null;
      camBtn.classList.remove('active');
      try {
        if (e && e.pointerId != null && camBtn.hasPointerCapture?.(e.pointerId)) camBtn.releasePointerCapture(e.pointerId);
      } catch { /* ignore */ }
    };
    camBtn.addEventListener('pointerup', camUp);
    camBtn.addEventListener('pointercancel', camUp);
    camBtn.addEventListener('lostpointercapture', camUp);
    camBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    camBtn.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  }

  // Multi-touch / focus-loss safety: release every held input if the game loses focus.
  window.addEventListener('blur', releaseAllTouchInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAllTouchInputs();
  });
  window.addEventListener('pagehide', releaseAllTouchInputs);

  updateTouchControlsVisibility();
  window.addEventListener('resize', updateTouchControlsVisibility);
  window.addEventListener('orientationchange', updateTouchControlsVisibility);
}

function bindNitroToggleButton(el) {
  if (!el) return;
  let activePointer = null;
  const press = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (activePointer != null) return;
    activePointer = e.pointerId;
    const on = !!state.game?.toggleNitro();
    el.classList.toggle('active', on);
    unlockAudio();
    try { el.setPointerCapture?.(e.pointerId); } catch { /* older browsers */ }
  };
  const release = (e) => {
    if (activePointer != null && e && e.pointerId != null && e.pointerId !== activePointer) return;
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    activePointer = null;
    try {
      if (e && e.pointerId != null && el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }
  };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
}

function bindTouchButton(el, inputKeys) {
  if (!el) return;
  const keys = Array.isArray(inputKeys) ? inputKeys : [inputKeys];
  let activePointer = null;
  const press = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    // One pointer per button: ignore a second finger landing on the same button.
    if (activePointer != null) return;
    activePointer = e.pointerId;
    el.classList.add('active');
    for (const k of keys) state.game?.setInput(k, true);
    unlockAudio();
    try { el.setPointerCapture?.(e.pointerId); } catch { /* older browsers */ }
  };
  const release = (e) => {
    if (activePointer != null && e && e.pointerId != null && e.pointerId !== activePointer) return;
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    activePointer = null;
    el.classList.remove('active');
    for (const k of keys) state.game?.setInput(k, false);
    try {
      if (e && e.pointerId != null && el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }
  };
  const leave = (e) => {
    // Mouse only: if pointer capture is unavailable, leaving the button must not stick.
    if (e.pointerType !== 'mouse' || activePointer == null) return;
    release(e);
  };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('pointerleave', leave);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  // Block synthesized mouse events / scrolling while holding a control.
  el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
}

function updateTouchControlsVisibility() {
  const show = state.inGame && (settings.touch || isTouchDevice());
  ui.touchControls.classList.toggle('hidden', !show);
  document.body.classList.toggle('touch-mode', show);
}

/* ---------- Misc ---------- */
['set-camera', 'set-zoom', 'set-rotate2d', 'set-touch', 'set-sound', 'set-music-enabled', 'set-minimap', 'set-shake'].forEach(id => {
  const el = $(id);
  if (el) el.addEventListener('change', () => { $('settings-saved').textContent = ''; });
});

const minimapWrap = document.querySelector('.mini-map-wrap');
function syncMinimapVisibility() { if (minimapWrap) minimapWrap.style.display = settings.minimap ? '' : 'none'; }
syncMinimapVisibility();
$('btn-save-settings').addEventListener('click', syncMinimapVisibility);

applySettingsToGame();
syncMinimapVisibility();

$('game-canvas').addEventListener('contextmenu', e => { if (state.inGame) e.preventDefault(); });

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.inGame && !state.paused && state.game?.mode !== 'multiplayer') {
    pauseRace();
  }
});

renderRoomList([]);

// Tear down WebAudio voices on tab close / navigation away.
window.addEventListener('pagehide', shutdownAudio);
window.addEventListener('beforeunload', shutdownAudio);

boot().catch((err) => {
  console.error('Boot failed', err);
  showStartupError(err && err.message ? err.message : 'Failed to start the game. Refresh the page.');
  ui.loadingBar.style.width = '100%';
  ui.loadingBar.style.background = '#ff3b5c';
});
