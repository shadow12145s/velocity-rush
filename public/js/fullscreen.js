/**
 * VELOCITY RUSH — browser Fullscreen API controller.
 *
 * Uses the real Fullscreen API (including WebKit/legacy prefixed variants) for
 * the document root. It never simulates fullscreen by hiding page elements.
 * enter()/exit() call the browser synchronously so they still run inside the
 * click/keydown user gesture that browsers require.
 */

const ENTER_FN_NAMES = [
  'requestFullscreen',
  'webkitRequestFullscreen',
  'webkitRequestFullScreen',
  'mozRequestFullScreen',
  'msRequestFullscreen',
];
const EXIT_FN_NAMES = [
  'exitFullscreen',
  'webkitExitFullscreen',
  'webkitCancelFullScreen',
  'mozCancelFullScreen',
  'msExitFullscreen',
];
const ELEMENT_PROPS = [
  'fullscreenElement',
  'webkitFullscreenElement',
  'webkitCurrentFullScreenElement',
  'mozFullScreenElement',
  'msFullscreenElement',
];
const ENABLED_PROPS = ['fullscreenEnabled', 'webkitFullscreenEnabled', 'mozFullScreenEnabled', 'msFullscreenEnabled'];
const CHANGE_EVENTS = ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'];
const ERROR_EVENTS = ['fullscreenerror', 'webkitfullscreenerror', 'mozfullscreenerror', 'MSFullscreenError'];

/** Inspect the document/root for real Fullscreen API support. */
export function getFullscreenSupport(doc = typeof document !== 'undefined' ? document : null, rootArg = null) {
  if (!doc) return { supported: false, enabled: false, enterFn: null, exitFn: null };
  const root = rootArg || doc.documentElement || doc.body;
  if (!root) return { supported: false, enabled: false, enterFn: null, exitFn: null };
  const enterFn = ENTER_FN_NAMES.find((name) => typeof root[name] === 'function') || null;
  const exitFn = EXIT_FN_NAMES.find((name) => typeof doc[name] === 'function') || null;
  let enabled = true;
  for (const prop of ENABLED_PROPS) {
    if (prop in doc) {
      enabled = doc[prop] !== false;
      break;
    }
  }
  return { supported: !!(enterFn && exitFn), enabled, enterFn, exitFn };
}

/** Return the element currently in fullscreen, or null. */
export function getFullscreenElement(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return null;
  for (const prop of ELEMENT_PROPS) {
    if (doc[prop]) return doc[prop];
  }
  return null;
}

export function isFullscreen(doc = typeof document !== 'undefined' ? document : null) {
  return !!getFullscreenElement(doc);
}

function describeFullscreenError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Fullscreen was blocked by the browser. Tap the fullscreen button again.';
  }
  if (name === 'TypeError' || name === 'NotSupportedError') {
    return 'Fullscreen is not supported by this browser.';
  }
  return 'Could not switch fullscreen. Try again or use your browser menu.';
}

/**
 * Create a controller bound to a document (defaults to the global document).
 * options: { doc, win, root, onChange(isFs), onError(message, error) }
 */
export function createFullscreenController(options = {}) {
  const doc = options.doc || (typeof document !== 'undefined' ? document : null);
  const win = options.win || (typeof window !== 'undefined' ? window : null);
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  let attached = false;
  let lastKnown = isFullscreen(doc);

  function getRoot() {
    // Prefer <body> over <html>: on Android WebViews requesting fullscreen on
    // documentElement can leave position:fixed children on a black compositor
    // layer. Body is the fullscreen element, so #game-root and all HUD/overlay
    // descendants remain in the same fullscreen layer.
    return options.root || (doc && (doc.body || doc.documentElement)) || null;
  }

  function getSupport() {
    return getFullscreenSupport(doc, getRoot());
  }

  function notifyChange(force = false) {
    const active = isFullscreen(doc);
    if (!force && active === lastKnown) return;
    lastKnown = active;
    onChange(active);
  }

  /** Safety net for WebViews that omit fullscreenchange after enter/exit. */
  function scheduleNotify() {
    setTimeout(() => { if (attached) notifyChange(); }, 80);
  }

  function handleChange() {
    notifyChange();
  }

  function handleError() {
    onError(describeFullscreenError({ name: 'NotSupportedError' }), null);
  }

  function attach() {
    if (attached || !doc || typeof doc.addEventListener !== 'function') return;
    attached = true;
    CHANGE_EVENTS.forEach((ev) => doc.addEventListener(ev, handleChange));
    ERROR_EVENTS.forEach((ev) => doc.addEventListener(ev, handleError));
  }

  function detach() {
    if (!attached || !doc || typeof doc.removeEventListener !== 'function') return;
    attached = false;
    CHANGE_EVENTS.forEach((ev) => doc.removeEventListener(ev, handleChange));
    ERROR_EVENTS.forEach((ev) => doc.removeEventListener(ev, handleError));
  }

  function isSupported() {
    const support = getSupport();
    return !!(support.supported && support.enabled !== false);
  }

  function unlockOrientation() {
    try {
      const orientation = win && win.screen && win.screen.orientation;
      if (orientation && typeof orientation.unlock === 'function') {
        const result = orientation.unlock();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch { /* best-effort only */ }
  }

  function lockLandscapeIfMobile() {
    try {
      const coarse = !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches);
      if (!coarse) return;
      const orientation = win && win.screen && win.screen.orientation;
      if (!orientation || typeof orientation.lock !== 'function') return;
      const result = orientation.lock('landscape');
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* orientation lock is optional and often rejected on desktop */ }
  }

  function callEnter(target, fnName) {
    try {
      // Synchronous browser call — still inside the original user gesture.
      return Promise.resolve(target[fnName]({ navigationUI: 'hide' }));
    } catch (err) {
      // Legacy WebKit builds can reject the options argument synchronously.
      if (err && err.name === 'TypeError') {
        try {
          return Promise.resolve(target[fnName]());
        } catch (err2) {
          return Promise.reject(err2);
        }
      }
      return Promise.reject(err);
    }
  }

  async function enter() {
    const support = getSupport();
    const target = getRoot();
    if (!support.supported || support.enabled === false || !target || !support.enterFn) {
      const error = 'Fullscreen is not supported by this browser.';
      onError(error, null);
      return { ok: false, unsupported: true, error };
    }
    try {
      await callEnter(target, support.enterFn);
      lockLandscapeIfMobile();
      // Wait for the browser's fullscreenchange event so CSS layout has
      // settled before resizing the renderer. scheduleNotify() is only a
      // fallback for WebViews that omit the event.
      scheduleNotify();
      return { ok: true, fullscreen: isFullscreen(doc) };
    } catch (err) {
      const error = describeFullscreenError(err);
      onError(error, err);
      return { ok: false, error };
    }
  }

  async function exit() {
    if (!isFullscreen(doc)) {
      notifyChange();
      return { ok: true, fullscreen: false };
    }
    const support = getSupport();
    if (!support.exitFn) {
      const error = 'Fullscreen is not supported by this browser.';
      onError(error, null);
      return { ok: false, unsupported: true, error };
    }
    try {
      await Promise.resolve(doc[support.exitFn]());
      unlockOrientation();
      // Wait for fullscreenchange event instead of notifying here.
      scheduleNotify();
      return { ok: true, fullscreen: isFullscreen(doc) };
    } catch (err) {
      const error = describeFullscreenError(err);
      onError(error, err);
      return { ok: false, error };
    }
  }

  function toggle() {
    return isFullscreen(doc) ? exit() : enter();
  }

  return {
    attach,
    detach,
    enter,
    exit,
    toggle,
    isSupported,
    isFullscreen: () => isFullscreen(doc),
    getElement: () => getFullscreenElement(doc),
    getSupport,
  };
}
