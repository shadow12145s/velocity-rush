/**
 * VELOCITY RUSH 4.0 — standard-mapping gamepad adapter.
 *
 * Pure input translation so desktop controllers work on Chrome/Edge/Firefox
 * without any external library. Returns the same key names used by keyboard
 * and touch controls, plus edge-triggered UI actions.
 *
 *   RT / A      accelerate        LT / B   brake & reverse
 *   Left stick  steer             D-pad L/R steer
 *   X / RB      nitro             Y        handbrake / drift
 *   Start       pause             Back     cycle camera
 *   D-pad U/D   zoom in/out
 */
export const GAMEPAD_DEADZONE = 0.18;

export function readGamepadInput(gp) {
  if (!gp || typeof gp !== 'object') return null;
  const axes = Array.isArray(gp.axes) ? gp.axes : [];
  const buttons = Array.isArray(gp.buttons) ? gp.buttons : [];
  const pressed = (i) => {
    const b = buttons[i];
    return !!(b && (b.pressed || (Number(b.value) || 0) > 0.5));
  };
  const stickX = Number(axes[0]) || 0;
  const stickY = Number(axes[1]) || 0;

  return {
    inputs: {
      up: pressed(7) || pressed(0) || stickY < -0.75,
      down: pressed(6) || pressed(1),
      left: stickX < -GAMEPAD_DEADZONE || pressed(14),
      right: stickX > GAMEPAD_DEADZONE || pressed(15),
      brake: pressed(3),
      nitro: pressed(2) || pressed(5),
    },
    edges: {
      pause: pressed(9),
      camera: pressed(8),
      zoomIn: pressed(12),
      zoomOut: pressed(13),
    },
  };
}

/** Compute newly pressed edge actions given the previous frame's edge state. */
export function gamepadEdgeEvents(current, previous = {}) {
  if (!current) return { pause: false, camera: false, zoomIn: false, zoomOut: false };
  return {
    pause: !!current.pause && !previous.pause,
    camera: !!current.camera && !previous.camera,
    zoomIn: !!current.zoomIn && !previous.zoomIn,
    zoomOut: !!current.zoomOut && !previous.zoomOut,
  };
}
