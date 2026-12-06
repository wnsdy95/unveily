# unveily mascot, logo and dynamic icon

Status: approved direction from the publisher (concept images, behaviour table and icon logic supplied on 2026-12-06).
Branch: `feat/mascot-brand`, stacked on `feat/clear-verdicts` (PR #11).

## What the publisher asked for

- A logo: purple gradient shield with a white down-arrow and the "unveily" wordmark in a rounded bold sans (recreated rather than cropped).
- A mascot: a small white character in a purple hood. Low = smile, holding a green shield; caution = surprised, holding a yellow warning sign; high = flustered, holding a red siren.
- A dynamic toolbar icon: the mascot in a lavender rounded tile whose expression and motion follow the site's level, with a corner mark (green shield ✓ / yellow ! / red !).
- One place at a time: when the mascot is shown on the page (the on-page badge), the toolbar shows the shield logo; when real-time watching is on but the on-page mascot is off, the toolbar shows the animated mascot.

## Decisions

- **Logo** is SVG traced from the user's original artwork (`src/brand/logo-mark.svg`, `src/brand/logo-wordmark.svg`): shield gradient #9478E8 → #664BD5 sampled from the concept, arrow #F8F7FD, wordmark strokes #1F212C with round caps. No font files are shipped; body text keeps the system font (the wordmark style has no Hangul).
- **Mascot models** come from Tripo (image → 3D, HD v3.5, textured, 100k faces) generated from the publisher's concept crops: base (neutral smile), low (shield), caution (warning sign), high (siren). They are rendered headlessly in Blender on a transparent background. Source models and renders stay out of the repository (gitignored `eval-data/mascot/`); only the rendered PNG/WebP assets are committed.
- **Levels** stay four (low / caution / high / not enough information) plus "analyzing". The publisher's "critical" state folds into high (red mark and a short shake).
- **Toolbar icon**: frames per state at 16 and 32 px (10 frames, 10 fps) swapped with `chrome.action.setIcon` for about one second when the level changes on the active tab, then the last frame is held. Each level has its own face, cropped from its state model so it reads at 16–32 px: low = smile with a small bob and a green ✓; caution = surprised face with a head tilt and a yellow !; high = flustered face with a sway and a short shake and a red !. Analyzing = the neutral face looking left and right, no mark; unknown = neutral, still, with a grey ? so it differs from the default icon. The corner mark is drawn into the frames, so the mascot mode sets no badge text. The welcome page's legend uses 64 px pictures of the same faces (`src/brand/legend/<state>.png`), shown at 32 px. In logo mode the toolbar shows the static shield with the existing badge text (OK / ! / !! / ?).
- **Popup**: the verdict card shows the state's mascot (rendered rotation frames as a sprite, played once with CSS `steps()`, then held).
- **On-page mascot**: the page badge becomes the state's mascot image with CSS transform motions on level change. No `web_accessible_resources` are exposed to sites. As built, the images are not inlined in the content script (that would load them on every page): the badge asks the worker for one picture by state name (`GET_MASCOT_IMAGE`, content scripts of this extension only), and the worker answers with a `data:image/webp` URL read once from the packaged file.
- **Reduced motion**: extension pages record `prefers-reduced-motion` in storage; when set, the worker shows the final frame only and the popup/page skip motion.
- **Static icons** (manifest 16/32/48/128 and the store icon) are the smiling mascot in the lavender tile.

## Implementation notes

- Toolbar icon paths start at the extension root (`/src/brand/toolbar/...`): from a service worker in `src/`, Chrome resolves a relative `setIcon` path against `src/` and the fetch fails.
- `src/toolbarIcon.js` holds the mode decision, the frame paths and the frame player; `src/mascotImages.js` the page pictures; `src/motionPreference.js` the reduced-motion record (`prefersReducedMotion` in trusted local storage).
- The bare shield mark (`src/brand/logo-mark.svg`) is a source file and is not packaged; the headers use the wordmark, which includes the shield.
