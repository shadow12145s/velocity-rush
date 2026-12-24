# VELOCITY RUSH UI Refresh

This update is a visual-only refresh layered over the existing VELOCITY RUSH 4.0 project.

## What changed
- Premium futuristic dark-glass dashboard styling with cyan/electric-blue accents.
- Stronger home hero typography, CTA hierarchy, and dashboard quick-access panel.
- Improved navigation, active states, button feedback, focus-visible accessibility, and mobile header layout.
- Mobile bottom navigation remains horizontally usable on narrow screens.
- Consistent screen-card, form-control, and panel styling.
- Reduced-motion preference support.

## Compatibility
- Existing HTML IDs, data-screen routing, button IDs, game logic, multiplayer logic, and control bindings were not intentionally changed.
- Changes are contained in the appended UI refresh section of `public/css/style.css`, plus this note.

## Validation
- `node --test tests/fullscreen-viewport.test.js tests/client-logic.test.js`
- Result: 18 tests passed.
- This is a code-level validation; visual behavior still needs checking in Android Chrome and desktop browsers.
