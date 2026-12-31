# BikeFitForFree

Free, private, zero-install side-view bike fit video analyzer running **100% in your browser** (desktop, tablet, or phone).

- **On-device AI:** Google MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`, WebGL GPU + CPU fallback) with automatic Rider ROI auto-crop and dorsal back-contour segmentation. Videos never leave your device.
- **Robust Cycling Tracking:** Two-State Viterbi global anti-swap decoder (legs + arms), 2D crank-circle guardrail, 2-link analytical IK knee recovery, and rigid ankle-anchored foot stabilization with transparent low-confidence warnings.
- **Complete Side-View Biomechanics:** BDC / TDC / 3 o'clock (0.72 ball-of-foot KOPS) detection, cadence (RPM), hip stability/bounce `%`, back posture arch `%`, `± std` consistency warnings, flexibility-adjusted targets, and pain-prioritized ranked fit guidance.
- **Interactive Corrections & Exports:** Drag any joint dot for Keyframe Pins or Anatomical Offsets (with touch-lifted crosshair on phones), 2-point horizon leveling, Day/Night mode, 1-click 90 RPM Demo Session, H.264 MP4 slow-mo export, PNG snapshots, and Side-by-Side Before/After PNG export.

## Live Web App

Open directly in your browser (no install needed):
https://clayygodd.github.io/BikeFitForFree/

## Support

If BikeFitForFree helped dial in your ride, you can support the project on Ko-Fi:
https://ko-fi.com/bikefitforfree

## Project Docs & Architecture

- [AGENTS.md](./AGENTS.md) — Global rules, commands, and architecture boundaries (`src/engine/`, `src/media/`, `src/ui/`)
- [SPEC.md](./SPEC.md) — Feature requirements, formulas, and biomechanical angle targets
- [RUBRIC.md](./RUBRIC.md) — Exact verification commands and QA checklist

## Preview Locally

Double-click `start-web.bat` (opens `http://127.0.0.1:8080`), or run:

```powershell
py -m http.server 8080 --bind 127.0.0.1 --directory src
```

## Deploy Free on GitHub Pages

1. Create a new public repository on GitHub (e.g. `BikeFitForFree`).
2. Push this folder to the `main` branch.
3. In your GitHub repo, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
4. `.github/workflows/deploy-pages.yml` automatically publishes `src/` to `https://clayygodd.github.io/BikeFitForFree/`.

## Tests

```powershell
node --test tests/engine.test.mjs
```

## Archived Local Python Version

The earlier local Python + FastAPI + `ffmpeg` implementation is preserved in `archive/python-local/` (launch via `archive/python-local/start.bat`).
