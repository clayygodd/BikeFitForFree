# RUBRIC.md — Exact Verification Commands & Release Checklist

Run every automated gate below from the repository root (`d:\Clay.Chiang\桌面\Bike fit`) before committing or pushing to GitHub Pages. All gates must exit with code `0`.

---

## Gate 1 — JavaScript Syntax Check (All `src/` Modules)

```powershell
Get-ChildItem src -Recurse -Filter *.js | ForEach-Object {
    node --check $_.FullName
    if ($LASTEXITCODE -ne 0) { throw "Syntax error in $($_.FullName)" }
}
Write-Host "PASS: All src JS modules syntax-checked"
```

---

## Gate 2 — Architecture Boundary Check (`src/engine/` Pure Headless)

Confirm `src/engine/` never imports from `src/ui/` or `src/media/`:

```powershell
$bad = Select-String -Path src/engine/*.js -Pattern '\.\./(ui|media)/'
if ($bad) { $bad; throw "Architecture boundary violation in src/engine/" }
Write-Host "PASS: src/engine/ has zero upward imports"
```

---

## Gate 3 — Engine Unit & Stress Test Suite (`node --test`)

Covers geometry & horizon tilt recovery, quadratic Savitzky-Golay weights, Hip Bounce zones, 3 o'clock KOPS left/right invariance, Flexibility & Pain-ranked cues, `± std` high-variance flagging, programmatic 90 RPM Demo, multi-frame Viterbi leg+arm swap repair, 2D crank-circle fit, `0.72` ball-of-foot spindle, 2-link IK knee recovery, rigid foot stabilization + UI warnings, and Back Contour curvature scoring:

```powershell
node --test tests/engine.test.mjs
```

**Expected:** `fail 0` (all tests green).

---

## Gate 4 — Static Hosting & Relative Asset Smoke Check

Verify `src/` serves cleanly with HTTP 200 on every entry asset and module (simulating GitHub Pages):

```powershell
$p = Start-Process py -ArgumentList '-m','http.server','8089','--bind','127.0.0.1','--directory','src' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 1
try {
    $paths = @(
        '/', '/styles.css', '/manifest.json', '/icon.svg',
        '/engine/geometry.js', '/engine/smoothing.js', '/engine/analytics.js', '/engine/demo.js',
        '/media/pose_engine.js', '/media/storage.js', '/media/exporter.js',
        '/ui/overlay.js', '/ui/chart.js', '/ui/app.js'
    )
    foreach ($u in $paths) {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:8089$u" -UseBasicParsing
        if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode) for $u" }
    }
    Write-Host "PASS: All $($paths.Count) static assets returned HTTP 200"
} finally {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
}
```

---

## Gate 5 — Optional Real-Clip Pose Regression Check

If an archived local session exists under `archive/python-local/sessions/b433072e71/`, verify the engine runs cleanly over all 1,296 real frames and fits the crank circle with zero runtime errors:

```powershell
node -e "
import fs from 'node:fs';
import { buildProcessedTracks } from './src/engine/smoothing.js';
import { computeSessionAnalytics } from './src/engine/analytics.js';
const p = 'archive/python-local/sessions/b433072e71/pose.json';
if (!fs.existsSync(p)) { console.log('SKIP: no local archive clip'); process.exit(0); }
const st = JSON.parse(fs.readFileSync('archive/python-local/sessions/b433072e71/state.json','utf8'));
const poses = JSON.parse(fs.readFileSync(p,'utf8'));
const { correctedTracks, trackingQuality } = buildProcessedTracks(poses, st.side, 7, st.video.fps, {}, {}, { width: st.video.width, height: st.video.height });
const an = computeSessionAnalytics({ correctedTracks, width: st.video.width, height: st.video.height, fps: st.video.fps, side: st.side, trimStart: 0, trimEnd: poses.length-1 });
if (!trackingQuality.crank_circle || !an.summary.bdc_knee.mean) throw new Error('Regression failure');
console.log('PASS: Real 1296f clip -> BDC knee:', an.summary.bdc_knee.mean, 'Crank R:', trackingQuality.crank_circle.r_px, 'KOPS(0.72):', an.summary.kops_offset.mean);
"
```

---

## Gate 6 — Manual Browser & Mobile QA Sign-Off (Before Pushing to GitHub Pages)

Launch locally via `start-web.bat` (`http://127.0.0.1:8080`) and verify:

- [ ] **Landing:** Dropzone, collapsible Filming Tips, **Try 1-Click Demo Session**, Ko-Fi link (`https://ko-fi.com/bikefitforfree`), and Day/Night (`☀️`/`🌙`) toggle all render with zero console errors.
- [ ] **Demo Session:** Opens cleanly at Best BDC, plays smoothly, jumps cleanly to **Best TDC** and **3 o'clock**.
- [ ] **Overlay Toggles:** Default overlay is clean green/white (reference look); toggling **KOPS Plumb**, **Ankle Orbit**, and **Back Contour** draws each guide accurately.
- [ ] **Rider Context:** Switching Flexibility (*Low / Avg / High*) updates target ranges; toggling Discomfort chips reorders the Ranked Fit Plan and shows the disclaimer.
- [ ] **Interactive Editing:** Dragging a joint dot in **Keyframe Pin** and **Anatomical Offset** updates angles at 60 FPS and persists across page refresh.
- [ ] **Exports & Compare:** Exporting `0.5×` MP4, BDC PNG, CSV/JSON, and Side-by-Side Comparison PNG (with BDC/TDC/3 o'clock pose switcher) all download cleanly.
- [ ] **Mobile (`390×844` DevTools):** Zero horizontal overflow (`scrollWidth <= innerWidth`), stacked cards, and touch-drag lifts the joint above fingertip with crosshair reticle.
