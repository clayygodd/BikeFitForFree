# SPEC.md — BikeFitForFree Feature Requirements & Biomechanical Targets

## 1. Product Goal

Provide a **free, private, zero-install side-view bike fit video analyzer** (`BikeFitForFree`) running 100% inside desktop and mobile browsers (hosted free on GitHub Pages, optionally supported via `https://ko-fi.com/bikefitforfree`).

- **Privacy:** Videos and session data stay strictly on-device (`IndexedDB` + in-browser WebGL/WASM inference).
- **Default Visual Fidelity:** Neon-green hollow joint markers with center dots, solid skeleton segments, dashed angle arcs, and crisp white degree labels with dark outlines.

---

## 2. Tracked Landmarks & Angle Definitions

All angles and distances are computed in **aspect-corrected pixel space** (`x * width`, `y * height`) using the rider's camera-facing side (`left` or `right`, auto-detected with manual override) and **leveled horizon basis** (`u_fwd`, `u_up`, rotated by `-horizon_deg` from optional 2-point horizon calibration).

### 8 Tracked Joints (MediaPipe Pose Landmarker — 33 Landmarks)
`wrist`, `elbow`, `shoulder`, `hip`, `knee`, `ankle`, `heel`, `toe` (`foot_index`), plus `nose` (for facing-side detection) and optional 15-point dorsal `back_contour` (from MediaPipe person segmentation mask).

### Core & Optional Metrics

| Metric | Default Shown | Formula / Definition | Convention |
|---|---|---|---|
| **Shoulder Angle** | Yes | Included angle `elbow – shoulder – hip` | `[0°, 180°]` |
| **Torso Angle** | Yes | Elevation of `hip → shoulder` above leveled `u_fwd` | `+°` above horizontal |
| **Hip Angle** | Yes | Included angle `shoulder – hip – knee` | Evaluated at TDC (closed) & BDC (open) |
| **Knee Angle** | Yes | Included angle `hip – knee – ankle` | Default **Extension** (`142.7°`); toggleable **Flexion** (`180° − ext = 37.3°`) |
| **Foot Pitch** | Yes | Pitch of `heel → toe` relative to leveled `u_fwd` | `+°` = toe down, `-°` = heel down |
| **Elbow Angle** | Opt-in | Included angle `shoulder – elbow – wrist` | `[0°, 180°]` |
| **Ankle Angle** | Opt-in | Included angle `knee – ankle – toe` | `[0°, 180°]` |
| **Hip Bounce** | Fit card | Per-stroke `(max(hip·u_up) − min(hip·u_up)) / median_femur_px × 100` | `%` of femur length (camera-distance independent) |
| **3 o'clock KOPS** | Fit card + Opt-in plumb | At 3 o'clock downstroke: `((knee − spindle)·u_fwd) / median_femur_px × 100` where `spindle = heel + 0.72 × (toe − heel)` | `+` = knee ahead of spindle, `-` = behind |
| **Back Posture (Arch)** | Fit card + Opt-in contour | Top-3 mean outward dorsal deviation across 15 mask stations (`18%–94%` hip→shoulder) normalized by chord length | `%` arch (`0–8%` neutral) |

---

## 3. Biomechanical Target Ranges

Bounds format: **`Amber Low | Green Low – Green High | Amber High`** (outside Amber = Red).

### Base Discipline Presets

| Metric | Road Endurance | Road Race | Gravel / All-Road | TT / Triathlon |
|---|---|---|---|---|
| **BDC Knee (Ext)** | `133 | 138–148° | 153` | `135 | 140–150° | 154` | `131 | 136–146° | 151` | `135 | 140–150° | 154` |
| **BDC Knee (Flexion equiv.)** | `47 | 42–32° | 27` | `45 | 40–30° | 26` | `49 | 44–34° | 29` | `45 | 40–30° | 26` |
| **TDC Hip (Closed)** | `43 | 48–62° | 68` | `38 | 43–55° | 62` | `45 | 50–65° | 72` | `35 | 40–52° | 58` |
| **Torso Angle** | `37 | 42–52° | 58` | `27 | 32–44° | 50` | `40 | 45–56° | 62` | `8 | 12–28° | 34` |
| **Shoulder Angle** | `68 | 75–90° | 96` | `73 | 80–95° | 102` | `66 | 72–88° | 95` | `76 | 82–98° | 104` |
| **Elbow Angle** | `142 | 150–170° | 176` | `138 | 145–168° | 175` | `138 | 145–168° | 175` | `78 | 85–105° | 114` |
| **BDC Foot Pitch** | `-6 | 0–15° | 22` | `-5 | 0–18° | 24` | `-8 | -2–14° | 20` | `-4 | 0–20° | 26` |
| **Hip Bounce** | `0 | < 3.0% | 5.5%` | `0 | < 3.0% | 5.5%` | `0 | < 3.0% | 5.5%` | `0 | < 3.0% | 5.5%` |
| **3 o'clock KOPS** | `-12 | -6 to +6% | +12` | `-12 | -6 to +6% | +12` | `-12 | -6 to +6% | +12` | `-8 | -2 to +10% | +16` |
| **Back Arch** | `-3 | 0–8% | 13%` | `-3 | 0–9% | 14%` | `-3 | 0–8% | 13%` | `-3 | 0–11% | 16%` |

### Flexibility Shifts (`rider_profile.flexibility`)

| Flexibility | Torso | TDC Hip | BDC Knee Upper Bounds | Shoulder |
|---|---|---|---|---|
| **Low** | `+4°` (more upright) | `+3°` (more open) | `-2°` (less extreme extension) | `-3°` |
| **Average** | `0°` | `0°` | `0°` | `0°` |
| **High** | `-3°` (more aero) | `-2°` | `+1°` | `+2°` |

---

## 4. Ranked Fit Plan & Discomfort Context

Cues follow studio priority order (**#1 Saddle Height → #2 Saddle Fore/Aft → #3 Cockpit & Posture → #4 Foot & Cleat**), with active discomfort chips elevating matching causes to the top and displaying a non-medical disclaimer:

- **Front Knee:** elevates Saddle Height (too low), Saddle Fore/Aft (too far forward), TDC Hip tightness.
- **Back of Knee:** elevates Saddle Height (too high), Hip Bounce, BDC Foot toe-pointing/heel-drop.
- **Lower Back / Neck:** elevates Torso drop, TDC Hip tightness, Back Rounding, stretched Reach, rearward KOPS.
- **Hand Numbness:** elevates stretched Reach, locked Elbows, Torso drop, forward KOPS, Back Rounding.
- **Saddle / Hip Rock:** elevates Saddle Height (too high), Hip Bounce (`> 3.0%`), BDC toe-pointing.

---

## 5. Tracking & Stabilization Pipeline

1. **Rider ROI Auto-Crop:** 3-frame probe locates rider bounding box (+22–24% padding) to deliver ~1.5–2× sharper leg/shoe pixels into MediaPipe, with per-frame full-frame fallback.
2. **Segmentation Back Contour:** `outputSegmentationMasks: true` traces 15 dorsal spine stations (`18%–94%` hip→shoulder) and immediately closes each mask texture.
3. **Two-State Viterbi Global Anti-Swap:** Globally repairs L/R limb swaps across the clip for both lower-body (`knee/ankle/heel/toe`) and arm (`elbow/wrist`) groups using combined limb displacement + MediaPipe `z`-depth + native-label prior (`0.02`), plus single-joint ankle swap guard.
4. **2D Crank-Circle Guardrail:** Algebraic Kåsa circle fit on valid ankles rejects wild off-orbit blur spikes and projects low-confidence ankle frames back onto the circular crank path.
5. **2-Link Analytical IK Knee Recovery:** Reconstructs blurred/distorted knee frames from `hip`, `ankle`, and median femur/tibia lengths (bending forward).
6. **Cadence-Aware Zero-Phase Savitzky-Golay Smoothing:** Estimates stroke period from ankle motion and caps lower-leg window to ≤ 28% of a full revolution so fast 100+ RPM circular orbits never sag inward; `heel` & `toe` are reconstructed once without double-smoothing.
7. **Rigid Ankle-Anchored Foot Stabilization:** Clamps learned `heel → toe` and `ankle → heel` geometry to plausible human proportions relative to tibia length and reconstructs blurred/dark-crank frames rigidly from stabilized ankle + smooth pitch.
8. **Multi-Signal Tracking Reliability & Edge-Crop Warnings:** Evaluates per-frame distortion/jitter plus clip-wide shoe-length CV (`≥ 13%`), median shoe jitter (`≥ 8.5%` of shin), low-confidence frame ratio (`≥ 18%`), and frame-edge cropping (`cropped_feet_warning`, `cropped_upper_warning`). Preview draws amber dashed halos on auto-stabilized joints; Fit Analysis displays explicit warning banners (with 1-click **Hide Foot Pitch Overlay**), `⚠ Verify pins` tags on Foot Pitch & KOPS, and `⚠ High var` whenever stroke-to-stroke `std > 5.0°`.

---

## 6. Interactive Features, Exports & UX Requirements

- **Interactive Canvas Editing:** Drag any joint dot at 60 FPS in **Keyframe Pin** (cosine-blended over configurable frame radius) or **Anatomical Offset** (uniform clip-wide shift) mode, plus **2-Point Horizon Leveling** and **Trim In/Out**.
- **Phase Detection & Navigation:** Auto-detects BDC, TDC, and 3 o'clock frames + estimated cadence (RPM), clickable angle-over-time chart, and quick-jump buttons (**Best BDC**, **Best TDC**, **3 o'clock**, **Prev/Next BDC**).
- **1-Click Programmatic Demo Session:** Generates a 4-second, 90 RPM animated side-view road cyclist on demand (0 KB repo bloat; WebCodecs MP4 with instant canvas playback fallback).
- **Exports:** Annotated H.264 MP4 (`1×`, `0.5×`, `0.25×` via WebCodecs + `mp4-muxer`, with `MediaRecorder` fallback), PNG snapshots (Current, Best BDC, Best TDC, Best 3 o'clock), CSV & JSON angle reports.
- **Side-by-Side Before/After Comparison:** Visual snapshot comparison with **Best BDC / Best TDC / 3 o'clock** pose switcher, numeric delta table (including Hip Bounce, KOPS, Back Arch), and 1-click **Download Side-by-Side PNG**.
- **Theme, Support & Mobile Polish:** Persisted **Day / Night** mode switch, **Ko-Fi** support link (`https://ko-fi.com/bikefitforfree`), collapsible pre-upload **Filming Tips**, PWA manifest, `390px` responsive layout, and `38px` touch-lifted dragging with crosshair reticle.

---

## 7. Out of Scope (Deferred to v2)

- Front / Rear camera view (coronal knee tracking & pelvic drop).
- Interactive "What-If" saddle/stem millimeter geometry simulator.
- Cloud user accounts, remote video uploads, or paid paywalls.
