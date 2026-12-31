# AGENTS.md — BikeFitForFree Global Rules & Architecture Boundaries

BikeFitForFree is a **100% client-side, zero-install, static browser application** published on GitHub Pages (`src/`). All AI pose tracking, biomechanics analytics, session persistence, and MP4/PNG exports run locally on the user's device with zero backend servers and zero video uploads.

---

## Repository Layout

```text
bike-fit-app/
├── AGENTS.md           # Global rules, commands, architecture boundaries
├── SPEC.md             # Feature requirements, biomechanical formulas & angle targets
├── RUBRIC.md           # Exact verification commands & acceptance gates
├── README.md           # User-facing quickstart & GitHub Pages deployment
├── start-web.bat       # Local static preview launcher (127.0.0.1:8080)
├── src/                # Static web app deployed directly to GitHub Pages (zero build step)
│   ├── index.html      # App shell (relative paths only — works on subpaths)
│   ├── styles.css      # Dark/Light theme tokens & responsive layout down to 390px
│   ├── manifest.json   # PWA manifest ("Add to Home Screen")
│   ├── icon.svg        # App icon
│   ├── engine/         # Pure headless biomechanics & tracking (NO DOM dependencies)
│   │   ├── geometry.js
│   │   ├── smoothing.js
│   │   ├── analytics.js
│   │   └── demo.js
│   ├── media/          # Browser AI pose inference, IndexedDB storage, MP4/PNG/CSV/JSON export
│   │   ├── pose_engine.js
│   │   ├── storage.js
│   │   └── exporter.js
│   └── ui/             # Canvas overlay, pedal-stroke chart, and SPA controller
│       ├── overlay.js
│       ├── chart.js
│       └── app.js
├── tests/
│   └── engine.test.mjs # Native Node ESM unit & stress test suite
├── docs/               # Market & design research memos
├── issues/             # Historical spec documents
└── archive/            # Archived legacy Python + FastAPI + ffmpeg implementation (read-only)
```

---

## Architecture Boundaries (Hard Rules)

1. **`src/engine/` MUST remain pure, headless ES modules (zero DOM/browser globals at import time).**
   - `geometry.js`, `smoothing.js`, `analytics.js`, and `generateDemoPoses()` in `demo.js` must execute directly in Node (`node --test`) without mocking `window`, `document`, or `<canvas>`.
   - Never import from `src/ui/` or `src/media/` inside `src/engine/`.
2. **`src/media/` owns browser-only heavy I/O (MediaPipe WASM/WebGL, IndexedDB, WebCodecs / MediaRecorder).**
   - Always call `segMask.close()` in a `finally` block after reading MediaPipe segmentation masks so WebGL textures never leak.
   - Always call `videoFrame.close()` immediately after `encoder.encode(videoFrame)` in WebCodecs loops.
   - Always keep a fallback path when WebCodecs H.264 is unavailable (canvas fallback for Demo; `MediaRecorder` fallback for MP4 export).
3. **`src/ui/` owns DOM, events, theming, and Canvas 2D rendering.**
   - `overlay.js` is the **single source of truth** for visual rendering — both live preview (`app.js`) and offline MP4/PNG exports (`exporter.js`) call `drawOverlay()`.
   - Preview-only indicators (hover halos, touch-lift tether, amber low-confidence rings, horizon draft points) must NEVER burn into exported MP4s or PNGs.
4. **Zero Build Step & Relative Asset Paths.**
   - `src/` must run directly from any static HTTP server or GitHub Pages subpath (`https://<user>.github.io/<repo>/`). Never use root-absolute `/...` paths in `src/index.html` or `src/**/*.js`.
   - External browser libraries (`@mediapipe/tasks-vision`, `mp4-muxer`) must use pinned jsDelivr ESM versions.
5. **Domain & Data Invariants.**
   - **Always compute angles, lengths, and velocities in pixel space (`x * width`, `y * height`)**, never raw normalized `[0, 1]` coordinates (prevents aspect-ratio distortion).
   - **Backward compatibility:** Old sessions saved in IndexedDB missing newer fields (`rider_profile`, `display.show_kops`, `display.show_orbit`, `display.show_back_contour`) must load seamlessly via `ensureSessionDefaults()`.
   - **Reference-photo default aesthetic:** New visual guides (`show_kops`, `show_orbit`, `show_back_contour`, `color_by_fit_zone`, `show_hud`) MUST default to `false` so first-time overlays match the clean neon-green-and-white reference look.
   - **Do not modify `archive/`** unless explicitly asked.

---

## Standard Commands

| Task | Command (Windows PowerShell) |
|---|---|
| Run all engine unit & stress tests | `node --test tests/engine.test.mjs` |
| Syntax-check every JS module | `Get-ChildItem src -Recurse -Filter *.js \| ForEach-Object { node --check $_.FullName }` |
| Preview locally (`127.0.0.1:8080`) | `py -m http.server 8080 --bind 127.0.0.1 --directory src` (or double-click `start-web.bat`) |
| Deploy to GitHub Pages | Push to `main` (`.github/workflows/deploy-pages.yml` publishes `src/`) |

See [RUBRIC.md](./RUBRIC.md) for the full verification gate required before shipping any change.
