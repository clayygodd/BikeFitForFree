# Bike Fit App Market & Open-Source Landscape Research

*Compiled: December 2026*

## 1. Paid / Commercial App Market

Most consumer bike-fit tools sit between **\$10–\$75/year** (or short 14–60 day passes) and target riders who want 80–90% of a \$250–\$400 studio fit at home.

| App | Platform | Pricing | Key Strengths | Known User Complaints (r/bikefit, reviews) |
|---|---|---|---|---|
| **MyVeloFit** | Web app (any browser) | Free starter; ~\$35 / 2-week Enthusiast; ~\$75/yr Pro | Guided mobility assessment, AI video analysis, iterative adjust-and-retest workflow, pre-purchase bike sizing ("Virtual Fit First"), optional human fitter review | No real-time tracking (upload/wait loop); often omits detailed ankle/foot pitch; can push overly high saddle recommendations; sensitive to clothing/lighting |
| **Bike Fast Fit (BFF)** | iOS-only (EZ / Elite / Pro) | ~\$10/yr EZ, ~\$30/yr Elite, \$99–\$140/yr Pro | 70+ metrics including foot/ankle/heel, marker or markerless tracking, side + front/rear views, "what-if" position simulation, client reports | iOS-only lock-in; manual dot placement feels tedious; rigid geometric ideals can overextend casual riders |
| **Apiir** | Mobile app | Historically ~\$25–\$42 per 7–60 day pass | Guided mobile workflow with physical-therapy framing | **Reportedly shut down** (app removed from stores, website offline), highlighting subscription/cloud-app fragility |
| **OpenBikeFit** (`openbikefit.com`) | Web app (client-side WASM) | Proprietary web app (local-first) | Runs MediaPipe locally in the browser with no cloud video uploads | Closed-source / proprietary first-party code |
| **Kinovea** | Windows desktop | Free / Open-source (GPLv2) | Gold standard for manual goniometers, plumb lines, frame-by-frame side-by-side comparison | Fully manual (no automatic pose tracking, no bike-fit presets or automated BDC/TDC detection) |

---

## 2. Existing Open-Source GitHub Projects

Yes — there is an emerging wave of open-source CV bike-fit projects on GitHub, though almost all of them have notable gaps in either **usability (install friction)** or **interactive correction**:

1. **`pgeedh/OpenVelo`** (Python, local web app — closest full-featured open-source peer)
   - Uses MediaPipe / RTMPose on 30-second phone clips.
   - Notable ideas worth studying: **back roundness / spine curvature analysis**, **95% confidence intervals** on angles, **ranked adjustment plan** (prioritized order: saddle height → setback → reach), and an **offline onboarding Q&A** (flexibility, crank length, discomfort/pain areas).
   - Gap: Requires local Python environment setup.
2. **`doniwirawan/bike-fit-analyzer` & `guzlz/ai-bike-fit`** (Python, YOLO11-pose + OpenCV)
   - CLI / script-oriented: grades BDC angles against green/red zones and outputs an annotated video + `report.md`.
   - Gap: COCO 17-keypoint YOLO models **lack heel and toe landmarks** (cannot measure foot pitch/ankling), and there is no interactive canvas to fix bad tracking frames.
3. **`FitMyBike/FitMyBike`** (C# / WPF / ONNX Runtime)
   - Windows desktop app with automated angle overlays and spin-stage visualization.
4. **`pymmog/GravelFit`** (Swift 6 / SwiftUI / Apple Vision)
   - Clean macOS-only native app supporting Continuity Camera (iPhone) and live webcam.
5. **`williamsaether/BikeFit`** (Browser / MoveNet / GitHub Pages)
   - Zero-install browser demo for quick angle checks on static photos/frames, but not a full multi-stroke video analyzer + annotated MP4 exporter.

### Where BikeFit Studio Already Stands Out
- Tracks **all 8 joints including heel & toe** (MediaPipe Pose Landmarker), matching studio-style overlays.
- **Interactive 60 FPS joint dragging** (both *Keyframe Pin* with smooth cosine blending and *Anatomical Offset* for true bony landmarks like the greater trochanter) + **2-point horizon leveling** — directly solving the #1 complaint on Reddit about AI bike-fit apps (*"tracking dots drift or miss my actual hip bone"*).
- Clean **photo-matched slow-mo MP4 export** + clickable BDC/TDC waveform chart + before/after session comparison.

---

## 3. High-Impact Features to Add (Prioritized Roadmap)

### Tier 1 — High Value, Low-to-Medium Effort (Biggest Bang for Buck)
1. **Ranked Adjustment Order & Pain/Discomfort Context** *(inspired by OpenVelo & MyVeloFit)*
   - Ask 3–4 optional quick checkboxes before scoring: *Front knee pain*, *Back-of-knee pain*, *Lower back / neck strain*, *Hand numbness*, *Saddle pressure / hip rocking*, plus a 3-level **flexibility** selector (*Low / Average / High*) that gently adjusts target ranges so riders aren't pushed into overly aggressive positions.
   - Rank cues in real bike-fit priority order: **1. Saddle Height → 2. Saddle Fore/Aft → 3. Cockpit Reach & Drop**.
2. **KOPS Plumb Line (3 o'clock Check) & Pedal-Orbit Trail**
   - Automatically detect the **3 o'clock (max-forward knee/ankle)** frame in addition to BDC & TDC, and draw a vertical plumb line from the knee down to the ball of the foot / pedal spindle (toggleable overlay).
   - Optional **ankle/knee orbit trace** (faint loop showing smooth vs. choppy pedaling path).
3. **Hip Stability / Vertical Bounce Metric**
   - Measure peak-to-peak vertical movement of the hip joint across each revolution (normalized by femur length) to flag **hip rocking / bouncing** (classic sign of an overly high saddle, even when knee angle looks "okay").
4. **Side-by-Side Synchronized Before/After Video & Snapshot Comparison**
   - Upgrade the current table-only comparison modal to also display **Before vs. After BDC snapshots side by side** (or synced video players) so riders can visually see posture changes immediately.
5. **95% Consistency / Confidence Indicator & Filming Guide Checklist**
   - Show angle consistency (± std across strokes) and a 15-second pre-upload filming checklist (camera height at hip level, ~2.5–3 m away, level lens, contrasting shorts/wall, steady cadence) to eliminate parallax error.

### Tier 2 — Deeper Biomechanics (Medium Effort)
6. **Front / Rear View Mode (Knee Tracking & Hip Drop)**
   - Separate mode for a front- or rear-facing camera clip that draws a vertical alignment band from hip → knee → ankle to visualize lateral knee wobble (valgus/varus) and pelvic tilt — addressing cleat & insole issues that side view cannot see.
7. **Back Roundness / Spine Posture Score**
   - Extract the torso silhouette/contour between hip and shoulder to indicate neutral vs. excessively rounded lumbar/thoracic spine.
8. **Interactive "What-If" Geometry Simulator** *(popular in Bike Fast Fit)*
   - Sliders to virtually test *"What if I raise saddle +10 mm or shorten stem -20 mm?"* and preview projected knee/torso/shoulder angle changes before grabbing a hex key.

---

## 4. Making It Truly Free & Easy for Everyone to Access

Right now, BikeFit Studio requires installing Python + `uv` + `ffmpeg` locally. That works well for developers, **but 95% of everyday cyclists will bounce if they see a terminal**.

Here are the three best ways to make it genuinely free and zero-friction:

### Option A (Recommended): 100% Client-Side Browser Web App (GitHub Pages / Cloudflare Pages)
- **How it works:** Run Google's official `@mediapipe/tasks-vision` (`PoseLandmarker` Heavy/Full via WebAssembly + WebGL) **directly inside the user's browser** — desktop, iPad, or phone!
- **Cost to host:** **\$0 forever** (static HTML/JS/CSS on GitHub Pages or Cloudflare Pages; zero backend servers, scales to 100,000 users for free).
- **Privacy:** Videos **never leave the user's device** (zero upload wait times, zero privacy risk).
- **Reuse:** Our `geometry.js`, `overlay.js`, `chart.js`, keyframe/offset editor, and UI are **already pure browser ES6**! We would only port the Savitzky-Golay smoothing + BDC/TDC peak finder (~150 lines of JS), wire `@mediapipe/tasks-vision` for frame analysis, use IndexedDB for local session storage, and export MP4 via WebCodecs (`mp4-muxer`) or WebM/MP4 via `MediaRecorder` / `ffmpeg.wasm`.
- **Bonus:** Add **PWA (Progressive Web App)** support so cyclists can tap *"Add to Home Screen"* on iPhone/Android and use it like a native phone app without paying App Store fees!

### Option B: One-Click Local Desktop App (Keep Python + Package with PyInstaller / Tauri)
- Ship a single downloadable `.exe` (Windows) / `.dmg` (macOS) via GitHub Releases with `ffmpeg` bundled.
- Good for offline power users and guaranteed ultra-fast H.264 MP4 export, but requires OS code-signing to avoid Windows SmartScreen / macOS Gatekeeper warnings and doesn't work on phones.

### Option C: Hybrid (Best of Both Worlds)
- Ship **Option A (static browser PWA on GitHub Pages)** as the primary public link so *anyone* (desktop or phone) can click a URL and get a free bike fit in 30 seconds — while keeping this local Python repo for power users who want heavy batch/60fps local rendering.
