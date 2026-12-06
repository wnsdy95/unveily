# Brand assets

The mascot images in `src/brand/` and `icons/` are rendered from 3D models generated with Tripo from the publisher's concept art. The models and renders are not committed (they live in the gitignored `eval-data/mascot/`).

To regenerate:

1. Render frames with Blender (5.x) for each state:
   `blender -b -P scripts/brand/render_frames.py -- <model.glb> <look|bob|tilt|shake|none> <frames> 256 <outdir>`
   - Popup and page images use the state models (`low`, `medium`, `high` with their props; `base` for `analyzing` and `unknown`).
   - Toolbar frames: `analyzing` and `unknown` use the base model; `low`, `medium` and `high` use their state models cropped to the face (eyes and mouth) with the bottom faded out, so the props never show at 16–32 px. The corner mark (green ✓, yellow !, red !, grey ?) carries the state too.
2. Compose the outputs (needs Chrome and `puppeteer-core`):
   `node scripts/brand/compose.mjs <stateFramesDir> <toolbarFramesDir> <repoRoot>`
   This writes `src/brand/toolbar/<state>/<NN>-{16,32}.png`, `src/brand/toolbar/logo-{16,32}.png`, `src/brand/popup/<state>.webp` (10-frame sprites, 192 px), `src/brand/page/<state>.webp` (96 px) and `src/brand/legend/<state>.png` (64 px, last frame, for the welcome and settings legends), `icons/icon-{16,32,48}.png`, `icons/icon.png`.

The logo (`src/brand/logo-wordmark.svg`, and the bare shield `src/brand/logo-mark.svg`) is traced from the publisher's original wordmark artwork (`eval-data/mascot/logo-wordmark.webp`, not committed) with `node scripts/brand/trace-logo.mjs <logo-wordmark.webp>` (needs Chrome and `puppeteer-core`; it prints the overlap with the artwork per shape). After changing `logo-mark.svg`, redo the toolbar logo (`src/brand/toolbar/logo-{16,32}.png`) alone with `node scripts/brand/compose.mjs --logo <repoRoot>`.
