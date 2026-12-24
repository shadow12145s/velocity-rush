# VELOCITY RUSH — source patch notes

## Android black-screen / fullscreen stability patch

Changes in this patch:

- Fullscreen now targets `#game-root`, keeping the WebGL canvas, HUD, overlays and touch controls in one fullscreen surface.
- Added `ResizeObserver` on the actual game viewport because Android Chrome can change the fullscreen element size without a dependable `window.resize` event.
- Added `pageshow` and `visibilitychange` recovery resizes when returning from tab/app switching.
- `webglcontextlost` now calls `preventDefault()` so the browser is allowed to restore the WebGL context. The previous handler marked the context as lost but did not opt in to restoration, which could leave the game permanently black after a GPU/context reset.
- Added cleanup for the observer and lifecycle listeners.
- Updated fullscreen regression tests to target the game surface.

## Verification

- Focused client + fullscreen tests: 18/18 passed.
- Full test command: 27 tests passed; 3 test files could not start because `socket.io-client` was unavailable in this execution environment. It is already declared in `devDependencies`; run `npm install` (or `npm ci`) before running the full suite.
- Real Android Chrome/WebGL hardware testing and live Render deployment were not available here. This patch is not a claim that those have been device-verified.

## Deploy

Upload this ZIP to the same Git repository / hosting workflow used by the existing project, then deploy. Keep a copy of the previous project so you can roll back.
