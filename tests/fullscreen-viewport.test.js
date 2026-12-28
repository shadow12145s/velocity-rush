/**
 * VELOCITY RUSH 3.0 — fullscreen / viewport resize regression tests.
 * Verifies the black-screen fix: CSS-owned canvas layout, non-zero viewport
 * dimensions, redundant-resize suppression and Fullscreen API lifecycle.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-fs-test-'));

function loadEsm(relPath) {
  const dest = path.join(TMP, relPath.replace(/[\\/]/g, '_').replace(/\.js$/, '.mjs'));
  fs.copyFileSync(path.join(ROOT, relPath), dest);
  return import(pathToFileURL(dest).href);
}

function makeFakeDoc({ supported = true, optionsTypeError = false } = {}) {
  const listeners = new Map();
  const doc = {
    fullscreenEnabled: true,
    body: { clientWidth: 1280, clientHeight: 720 },
    documentElement: { clientWidth: 1280, clientHeight: 720 },
    fullscreenElement: null,
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = listeners.get(ev) || [];
      listeners.set(ev, arr.filter((f) => f !== fn));
    },
    dispatch(ev) {
      for (const fn of listeners.get(ev) || []) fn({ type: ev });
    },
    calls: [],
  };
  if (supported) {
    doc.body.requestFullscreen = (opts) => {
      doc.calls.push(['enter', opts]);
      if (optionsTypeError && opts) throw new TypeError('options not supported');
      doc.fullscreenElement = doc.body;
      return Promise.resolve();
    };
    doc.exitFullscreen = () => {
      doc.calls.push(['exit']);
      doc.fullscreenElement = null;
      return Promise.resolve();
    };
  }
  return doc;
}

test('viewport: measures CSS root, falls back safely, never zero', async () => {
  const { measureViewport, getEffectivePixelRatio, shouldResize } = await loadEsm('public/js/viewport.js');

  assert.deepEqual(
    measureViewport({ clientWidth: 1920, clientHeight: 1080 }, { clientWidth: 1280, clientHeight: 720 }, { innerWidth: 800, innerHeight: 600 }),
    { w: 1920, h: 1080 }
  );
  assert.deepEqual(measureViewport(null, { clientWidth: 1024, clientHeight: 576 }, { innerWidth: 800, innerHeight: 600 }), { w: 1024, h: 576 });
  assert.deepEqual(measureViewport(null, null, { innerWidth: 800, innerHeight: 600 }), { w: 800, h: 600 });
  assert.deepEqual(measureViewport({ clientWidth: 0, clientHeight: 0 }, { clientWidth: 0, clientHeight: 0 }, { innerWidth: 0, innerHeight: 0 }), { w: 1, h: 1 });

  assert.equal(getEffectivePixelRatio(3, 2), 2);
  assert.equal(getEffectivePixelRatio(0, 2), 1);
  assert.equal(getEffectivePixelRatio(1.5, 2), 1.5);

  const current = { w: 1280, h: 720, dpr: 1 };
  assert.equal(shouldResize(current, { w: 1280, h: 720, dpr: 1 }), false);
  assert.equal(shouldResize(current, { w: 1920, h: 1080, dpr: 1 }), true);
  assert.equal(shouldResize(current, { w: 1280, h: 720, dpr: 2 }), true);
  assert.equal(shouldResize(null, current), true);
});

test('fullscreen controller: targets configured game root, waits for fullscreenchange, cleans listeners', async () => {
  const { createFullscreenController } = await loadEsm('public/js/fullscreen.js');
  const doc = makeFakeDoc();
  const changes = [];
  const errors = [];
  const gameRoot = { clientWidth: 1280, clientHeight: 720 };
  gameRoot.requestFullscreen = (opts) => { doc.calls.push(['enter', opts]); doc.fullscreenElement = gameRoot; return Promise.resolve(); };
  const ctrl = createFullscreenController({ doc, win: {}, root: gameRoot, onChange: (v) => changes.push(v), onError: (m) => errors.push(m) });

  assert.equal(ctrl.isSupported(), true);
  assert.equal(ctrl.isSupported(), true);
  ctrl.attach();

  const res = await ctrl.enter();
  assert.equal(res.ok, true);
  assert.deepEqual(doc.calls[0], ['enter', { navigationUI: 'hide' }]);
  assert.equal(ctrl.isFullscreen(), true);
  // Must not notify before the browser fires fullscreenchange (layout settle).
  assert.deepEqual(changes, []);

  doc.dispatch('fullscreenchange');
  assert.deepEqual(changes, [true]);

  const ex = await ctrl.exit();
  assert.equal(ex.ok, true);
  assert.deepEqual(doc.calls[1], ['exit']);
  doc.dispatch('fullscreenchange');
  assert.deepEqual(changes, [true, false]);

  ctrl.detach();
  assert.equal(errors.length, 0);
});

test('fullscreen controller: uses the supplied game surface as fullscreen root', async () => {
  const { createFullscreenController } = await loadEsm('public/js/fullscreen.js');
  const doc = makeFakeDoc();
  const gameRoot = { clientWidth: 1280, clientHeight: 720 };
  gameRoot.requestFullscreen = (opts) => { doc.calls.push(['enter', opts]); doc.fullscreenElement = gameRoot; return Promise.resolve(); };
  const ctrl = createFullscreenController({ doc, win: {}, root: gameRoot });
  ctrl.attach();
  await ctrl.enter();
  assert.deepEqual(doc.calls[0], ['enter', { navigationUI: 'hide' }]);
  assert.equal(ctrl.getElement(), gameRoot, 'fullscreen element must be the configured game root');
  await ctrl.exit();
  ctrl.detach();
});

test('fullscreen controller: main.js targets document.body so menu/pause overlays stay visible', async () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'public/js/main.js'), 'utf8');
  assert.match(mainSrc, /root:\s*document\.body\b/, 'setupFullscreen() must fullscreen document.body so #menu-layer overlays stay visible');
  const fsMod = await loadEsm('public/js/fullscreen.js');
  const doc = makeFakeDoc();
  const ctrl = fsMod.createFullscreenController({ doc, win: {}, root: doc.body });
  const res = await ctrl.enter();
  assert.equal(res.ok, true);
  assert.equal(doc.calls[0][0], 'enter');
  assert.equal(ctrl.getElement(), doc.body);
  await ctrl.exit();
  ctrl.detach();
});

test('fullscreen controller: legacy TypeError retry and unsupported graceful fallback', async () => {
  const { createFullscreenController } = await loadEsm('public/js/fullscreen.js');

  const legacyDoc = makeFakeDoc({ optionsTypeError: true });
  const legacy = createFullscreenController({ doc: legacyDoc, win: {} });
  const legacyRes = await legacy.enter();
  assert.equal(legacyRes.ok, true);
  assert.deepEqual(legacyDoc.calls, [['enter', { navigationUI: 'hide' }], ['enter', undefined]]);

  const badDoc = makeFakeDoc({ supported: false });
  const errors = [];
  const unsupported = createFullscreenController({ doc: badDoc, win: {}, onError: (m) => errors.push(m) });
  assert.equal(unsupported.isSupported(), false);
  const badRes = await unsupported.enter();
  assert.equal(badRes.ok, false);
  assert.equal(badRes.unsupported, true);
  assert.equal(errors.length, 1);
});
