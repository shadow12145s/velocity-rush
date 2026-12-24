/**
 * VELOCITY RUSH — pure viewport sizing helpers for the WebGL renderer.
 *
 * Keeps canvas sizing independent of window.innerWidth/Height, which can be
 * stale during fullscreen transitions and Android orientation changes.
 */

/**
 * Measure the CSS layout size of the game viewport. Never returns zero so the
 * WebGL drawing buffer and camera projection always stay valid.
 */
export function measureViewport(rootEl, canvasEl, fallbackWin = {}) {
  const w = (rootEl && rootEl.clientWidth)
    || (canvasEl && canvasEl.clientWidth)
    || fallbackWin.innerWidth
    || 1;
  const h = (rootEl && rootEl.clientHeight)
    || (canvasEl && canvasEl.clientHeight)
    || fallbackWin.innerHeight
    || 1;
  return { w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor(h)) };
}

/** Cap devicePixelRatio to a sane maximum so fullscreen/4K stays fast. */
export function getEffectivePixelRatio(devicePixelRatio, cap = 2) {
  return Math.min(Math.max(1, cap), Math.max(1, devicePixelRatio || 1));
}

/**
 * Skip redundant renderer.setSize() calls: reassigning canvas.width clears the
 * WebGL backbuffer and can cause a one-frame black flash during fullscreen.
 */
export function shouldResize(prev, next) {
  return !prev
    || prev.w !== next.w
    || prev.h !== next.h
    || prev.dpr !== next.dpr;
}
