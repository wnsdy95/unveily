# Brand assets

The mascot images in `src/brand/` and `icons/` are rendered from 3D models generated with Tripo from the publisher's concept art. The models and renders are not committed (they live in the gitignored `eval-data/mascot/`).

To regenerate:

1. Render frames with Blender (5.x) for each state:
   `blender -b -P scripts/brand/render_frames.py -- <model.glb> <look|bob|tilt|shake|none> <frames> 256 <outdir>`
   - Popup and page images use the state models (`low`, `medium`, `high` with their props; `base` for `analyzing` and `unknown`).
   - Toolbar frames use the base model for every state (props are noise at 16–32 px); the corner mark carries the state.
2. Compose the outputs (needs Chrome and `puppeteer-core`):
   `node scripts/brand/compose.mjs <stateFramesDir> <toolbarFramesDir> <repoRoot>`
   This writes `src/brand/toolbar/<state>/<NN>-{16,32}.png`, `src/brand/toolbar/logo-{16,32}.png`, `src/brand/popup/<state>.webp` (10-frame sprites, 192 px), `src/brand/page/<state>.webp` (96 px) and `icons/icon-{16,32,48}.png`, `icons/icon.png`.

The logo (`src/brand/logo-mark.svg`, `src/brand/logo-wordmark.svg`) is hand-drawn SVG.
