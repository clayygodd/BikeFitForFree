---
id: 001
title: BikeFit Studio v1 Public Launch — Rider Context, Biomechanics & Mobile-Ready Browser Release
status: open
labels:
  - ready-for-agent
created: 2026-12-29
---

# BikeFit Studio v1 Public Launch

## Problem Statement

Everyday cyclists who want to check or refine their bike fit at home face a frustrating market: studio fits cost \$250–\$400, commercial apps (like MyVeloFit and Bike Fast Fit) charge recurring fees or lock users to iOS, and open-source tools either require installing Python/CLI environments or stop at raw 2D angles with no context. Even when cyclists get basic joint angles, they still run into five recurring problems:

1. **Rigid one-size-fits-all angle targets** ignore a rider's flexibility and physical discomfort, often pushing casual riders toward overly high saddles or aggressive front ends.
2. **Side-view knee angles alone miss key fit clues** like hip rocking (vertical pelvic bounce from a high saddle) and knee-over-pedal-spindle (KOPS) alignment at 3 o'clock.
3. **Comparing before/after bike changes is purely numeric**, making it hard to visually inspect posture improvements or share results.
4. **Poor filming angles or jittery clips silently skew results** without guiding riders on camera setup or warning them when stroke-to-stroke variance is high.
5. **First-time visitors cannot test the tool without filming a video first**, and cyclists opening the link on their phone struggle to drag small joint markers underneath their fingertip.

## Solution

Upgrade the zero-install, 100% client-side BikeFit Studio web app for public GitHub Pages launch so anyone on desktop or mobile can open a single free link, immediately explore via a 1-click animated Demo Session, or drop a side-view trainer clip and receive personalized, prioritized, visual bike-fit analysis with zero uploads and zero setup friction.

Specifically, v1 delivers seven cohesive upgrades while keeping the default video overlay faithful to the clean neon-green-and-white reference aesthetic:

- **Inline Rider Profile & Discomfort Context** with flexibility-adjusted target bands and a studio-ordered ranked adjustment plan (**#1 Saddle Height → #2 Saddle Fore/Aft → #3 Cockpit Reach & Drop**).
- **3 o'clock KOPS Plumb Line & Ankle Orbit Trail** (opt-in overlay toggles + automatic 3 o'clock detection and jump button).
- **Scale-Invariant Hip Stability / Vertical Bounce Check** (% of femur length) integrated into metrics, comparison, and saddle-height advice.
- **Side-by-Side Before/After Visual Comparison** with BDC / TDC / 3 o'clock pose switching and 1-click combined PNG download.
- **Pre-Upload Filming Guide & Angle Consistency (`± std`)** on every metric card with high-variance warnings.
- **1-Click Programmatic Demo Session** (zero repo bloat) so visitors can try every interactive tool and export immediately.
- **Mobile Phone Touch & Responsive Polish** down to `390px` width, including finger-offset touch dragging so a user's thumb never hides the joint being positioned.

## User Stories

### Rider Profile, Flexibility & Ranked Fit Guidance
1. As a cyclist reviewing my fit, I want to select my flexibility level (*Low*, *Average*, or *High*) directly inside the Fit Analysis panel without going through a pre-upload wizard, so that target ranges adapt to my body immediately without slowing down my workflow.
2. As a less flexible rider, I want choosing *Low* flexibility to shift target ranges conservatively (slightly more upright torso, slightly more open TDC hip clearance, slightly less extreme BDC knee extension), so that the app does not push me into an uncomfortable race posture.
3. As a highly flexible rider, I want choosing *High* flexibility to permit slightly lower torso and tighter aero targets, so that an aggressive racing fit isn't falsely flagged as out of range.
4. As a cyclist experiencing discomfort, I want to toggle any combination of five common symptom chips (*Front Knee*, *Back of Knee*, *Lower Back / Neck*, *Hand Numbness*, *Saddle / Hip Rock*), so that the app contextualizes my angles against what I actually feel on the bike.
5. As a cyclist making adjustments at home, I want fit recommendations ordered in standard bike-fit priority (**#1 Saddle Height → #2 Saddle Fore/Aft → #3 Cockpit Reach & Drop**), so that I fix foundational contact points before changing stem length or spacer height.
6. As a cyclist with a selected discomfort symptom, I want the biomechanical causes linked to my symptom elevated with clear priority callouts, so that I immediately see the most relevant adjustment first.
7. As a cyclist using an automated tool for discomfort, I want a concise, clear disclaimer reminding me to consult a physical therapist or professional bike fitter for persistent, sharp, or asymmetrical pain, so that I understand the boundaries of 2D video analysis.
8. As a returning user, I want my selected flexibility level and discomfort chips saved automatically with my session in browser storage, so that reopening the session preserves my personalized fit profile.

### 3 o'clock KOPS Plumb Line & Pedal-Orbit Trail
9. As a cyclist checking saddle fore/aft position, I want the app to automatically detect every 3 o'clock (maximum forward knee/pedal) frame inside my trimmed range and identify the single most representative Best 3 o'clock frame, so that I don't have to hunt frame-by-frame.
10. As a cyclist reviewing my stroke phases, I want a **"Jump to 3 o'clock"** button right beside **Jump to Best BDC** and **Jump to Best TDC**, so that I can inspect all three classic fitting checkpoints in one click each.
11. As a cyclist who likes the clean minimalist reference-photo video overlay, I want the KOPS plumb line and ankle orbit trail turned **off by default**, so that my default preview and exported MP4 stay uncluttered unless I opt in.
12. As a cyclist checking KOPS alignment, I want an Overlay toggle to display a crisp cyan dashed vertical plumb line (aligned to leveled true vertical via horizon calibration) dropped from my knee to foot level along with a scale-independent offset label (*Ahead*, *Aligned*, or *Behind* relative to the ball of the foot / pedal spindle), so that I can judge saddle fore/aft objectively.
13. As a cyclist evaluating pedaling smoothness, I want an Overlay toggle to display a subtle translucent loop tracing my ankle's path across the trimmed pedal strokes, so that I can visually spot choppy or uneven stroke mechanics.
14. As a cyclist exporting a video or PNG snapshot, I want my active KOPS plumb line and ankle orbit toggles to render identically on exported MP4s and PNGs, so that what I see in the preview matches what I download.

### Hip Stability / Vertical Bounce Check
15. As a cyclist checking whether my saddle is too high, I want the app to measure my peak-to-peak vertical hip oscillation across each pedal revolution, so that I can detect hip rocking even if my BDC knee angle looks acceptable.
16. As a cyclist filming from varying distances or zoom levels, I want hip vertical bounce normalized as a percentage of my femur length (projected onto leveled true vertical), so that the stability score is consistent regardless of camera distance or video resolution.
17. As a cyclist reading my Fit Analysis summary, I want a dedicated **Hip Stability / Bounce** metric card color-coded as Stable (`< 3.0%`), Mild Bounce (`3.0–5.5%`), or Hip Rocking (`> 5.5%`), so that I can assess pelvic steadiness at a glance.
18. As a cyclist whose saddle is causing pelvic rocking, I want elevated hip bounce (`> 3.0%`) factored directly into the **#1 Saddle Height** recommendation, so that the guidance warns me before I raise my saddle further or advises lowering it.
19. As a cyclist comparing two bike setups, I want Hip Bounce included in the Before/After comparison table, so that I can verify whether lowering my saddle actually stabilized my pelvis.

### Side-by-Side Before/After Visual Comparison
20. As a cyclist iterating on bike adjustments, I want the Compare modal to display annotated **Before** and **After** video snapshots side by side above the numeric delta table, so that I can visually see posture changes alongside the degree deltas.
21. As a cyclist checking different phases of the pedal stroke, I want a pose switcher inside the Compare modal (**Best BDC**, **Best TDC**, **Best 3 o'clock**), so that I can compare knee extension, closed hip angle, and KOPS fore/aft visually between two sessions.
22. As a cyclist asking for feedback on cycling forums or sharing with a coach, I want a 1-click **"Download Side-by-Side PNG"** button in the Compare modal that exports a single cleanly labeled Before/After image (with session names, pose badge, and key angle delta strip), so that I can share my fit progress effortlessly.

### Pre-Upload Filming Guide & Angle Consistency (`± std`)
23. As a first-time user about to record my riding video, I want a collapsible **"Filming Tips for Accurate Angles"** strip directly below the upload dropzone (covering camera height at hip level, 2.5–3 m distance, level lens, contrasting shorts/background, and 15–30 s steady cadence), so that I get accurate measurements on my first try without cluttering the screen for repeat users.
24. As a cyclist interpreting my summary numbers, I want every averaged metric card to display its stroke-to-stroke standard deviation (e.g., `142.7° ± 1.4°`), so that I know how steady and trustworthy each measurement is.
25. As a cyclist whose clip includes mounting/dismounting or brief tracking glitches, I want any metric with high variance (`std > 5.0°`) to display a subtle consistency warning prompting me to trim steady pedaling frames or check joint tracking, so that I don't make bike adjustments based on noisy data.

### 1-Click Programmatic Demo Session
26. As a first-time visitor landing on the GitHub Pages site without a video ready, I want a prominent **"Try Demo Session"** button on the landing screen, so that I can experience the full analyzer in one click.
27. As a visitor testing the Demo Session, I want it to load instantly with zero large video downloads by generating a smooth ~4-second, 90 RPM animated side-view road bike and cyclist directly in the browser, so that the page remains fast and lightweight.
28. As a visitor exploring the Demo Session, I want every interactive tool to work identically to a real uploaded clip — play/pause, frame stepping, BDC/TDC/3 o'clock jumping, dragging joint dots in Keyframe Pin or Anatomical Offset mode, horizon leveling, KOPS/orbit toggles, flexibility/pain updates, and MP4/PNG/CSV/JSON export — so that I can evaluate the entire app before filming myself.
29. As a user returning to my own sessions, I want the Demo Session clearly labeled as a demo (and easily deletable or non-polluting), so that it doesn't get confused with my real bike-fit recordings.

### Mobile Phone UX & Touch Polish
30. As a cyclist opening the web app on a `390px`-wide smartphone, I want the header, dropzone, video viewport, transport controls, chart, and inspector tabs to stack cleanly with no horizontal overflow or clipped buttons, so that the app feels purpose-built for mobile.
31. As a cyclist refining joint positions on a touchscreen phone, I want larger touch hit-targets on joint circles and a vertical touch-drag offset (lifting the dragged joint cleanly above my fingertip while dragging), so that my finger never blocks the exact anatomical point I'm placing.
32. As a cyclist using the app on mobile, I want touch-friendly tap sizes on transport controls, quick-jump buttons, pain chips, and modal controls, so that I can review and edit my fit comfortably with one hand.

## Implementation Decisions

### Rider Profile, Flexibility & Ranked Cues (Analytics & State Layer)
- **Session State Schema Extension:** Add a `rider_profile` object to session state with defaults `{ flexibility: "average", pain_areas: [] }`, persisted alongside existing session state in IndexedDB. Older saved sessions missing `rider_profile` transparently fall back to these defaults.
- **Flexibility Range Shifting:** Compute effective preset target ranges dynamically from the base discipline preset (`road_endurance`, `road_race`, `gravel`, `tt_tri`) plus a deterministic flexibility delta table:
  - `low`: `torso` shifted `+4°` (more upright), `tdc_hip` shifted `+3°` (more open), `bdc_knee` upper bound tightened `-2°`, `shoulder` shifted `-3°`.
  - `average`: `0°` shift (unmodified base preset).
  - `high`: `torso` shifted `-3°`, `tdc_hip` shifted `-2°`, `bdc_knee` upper bound `+1°`, `shoulder` shifted `+2°`.
  - Effective ranges are returned in analytics output so metric cards, fit-zone coloring, and chart target bands all reflect the rider's flexibility automatically.
- **Pain-Aware Ranked Adjustment Plan:** Replace flat cue ordering with a priority-ranked adjustment generator:
  - Assign each cue an explicit bike-fit priority tier (`1: Saddle Height`, `2: Saddle Fore/Aft (KOPS)`, `3: Cockpit Reach & Drop`, `4: Pedaling & Contact Points`) and a severity score derived from zone status (`red` > `amber` > `green`) plus whether any selected `pain_areas` map to that cue:
    - `front_knee` → elevates Saddle Height (too low) & Saddle Fore/Aft (too far forward).
    - `back_knee` → elevates Saddle Height (too high) & Hip Bounce / Toe-pointing.
    - `lower_back_neck` → elevates Torso Angle, TDC Hip tightness, and Reach.
    - `hand_numbness` → elevates Reach (Shoulder), Torso drop, and Elbow lock.
    - `saddle_hip_rock` → elevates Saddle Height (too high) and Hip Bounce.
  - Display a concise non-medical disclaimer banner inside the Fit Guidance card whenever any discomfort chip is active.

### 3 o'clock KOPS Detection & Pedal-Orbit Trail (Analytics & Overlay Layer)
- **3 o'clock Phase Detection:** For each detected pedal cycle (between consecutive TDC and BDC frames, i.e., the downstroke), locate the frame where the ankle reaches its maximum horizontal forward projection along the leveled forward unit vector `u_fwd`. Record all `three_oclock_frames` and choose `best_three_oclock_frame` (whose knee-to-toe horizontal offset is closest to the median across cycles).
- **KOPS Offset Metric:** At each 3 o'clock frame, project `(knee - toe)` onto `u_fwd` and normalize by femur length (`(knee_fwd - toe_fwd) / femur_len * 100`), producing a scale-invariant signed percentage (`+` = knee ahead of ball of foot, `-` = knee behind, within `±6%` = Aligned/Green, `±12%` = Amber, beyond = Red).
- **Display Settings Extension:** Add `show_kops: false` and `show_orbit: false` to `display` settings (backward-compatible defaults).
- **Overlay Rendering:**
  - When `show_kops` is enabled, draw a cyan dashed vertical line along leveled downward unit vector `u_down` from `knee` down to the foot's horizontal level, mark the intersection point relative to `toe`, and render a compact offset tag (`KOPS +3.2%` / `KOPS Aligned` / `KOPS -4.1%`).
  - When `show_orbit` is enabled, draw a subtle translucent continuous polyline tracing the `ankle` trajectory over one representative revolution (or the trimmed segment's recent cycle window) with a gentle highlight at the current frame's ankle position.
  - Because the live canvas preview and the in-browser MP4/PNG exporter share the exact same overlay renderer, both KOPS and orbit trails automatically render identically on exports when toggled on.

### Hip Stability / Vertical Bounce (Analytics Layer)
- **Scale-Invariant Computation:** Project every trimmed frame's `hip` position onto leveled upward unit vector `u_up` (in pixel space). For each detected pedal stroke window (between consecutive BDC frames, or across the trimmed window if `< 2` strokes), compute `(max_up - min_up) / median_femur_px * 100`.
- **Thresholds & Integration:**
  - `green`: `< 3.0%` (Stable), `amber`: `3.0%–5.5%` (Mild Bounce), `red`: `> 5.5%` (Hip Rocking).
  - Expose `hip_bounce` in `analytics.summary` (`mean`, `std`, `min`, `max`), in `analytics.zones`, in the Fit Analysis metrics grid, in the Before/After comparison table, and in the `#1 Saddle Height` cue logic (explicitly warning against raising the saddle further or recommending lowering by 5–10 mm when hip bounce exceeds threshold).

### Side-by-Side Before/After Visual Comparison (Exporter & Compare Modal Layer)
- **Visual Snapshot Rendering:** Extend the comparison flow to render annotated Before and After canvases offscreen for the selected comparison pose (`best_bdc_frame`, `best_tdc_frame`, or `best_three_oclock_frame`) using each session's own saved video blob, tracks, horizon calibration, and display settings.
- **Combined Shareable PNG Export:** Compose a single high-resolution side-by-side PNG canvas containing:
  - Top header with pose label (`Best BDC` / `Best TDC` / `Best 3 o'clock`), Before/After session names, and dates.
  - Equal-height side-by-side annotated frames with clean framing.
  - Bottom compact delta bar highlighting key angle changes (`BDC Knee`, `TDC Hip`, `Torso`, `Hip Bounce`, `KOPS`).

### Filming Guide & Angle Consistency (`± std`)
- **Landing Filming Checklist:** Add a native `<details>` collapsible panel directly under the landing dropzone with 5 crisp, scannable filming bullets (camera at hip height, 2.5–3 m distance, level orientation, contrasting shorts vs. wall, 15–30 s steady cadence).
- **Consistency Readout & Variance Warning:** Render `± std` beside every metric value when `stroke_count >= 2`. Flag any angle metric with `std > 5.0°` with a subtle amber variance indicator and tooltip suggesting trimming start/end transition frames or verifying joint tracking.

### 1-Click Programmatic Demo Session (Demo Generator Module)
- **Self-Contained Synthetic Demo Module:** Build a dedicated lightweight demo generator that produces:
  1. Realistic 4-second, 90 RPM (120 frames at 30 fps) `RawFramePose[]` cycling tracks with natural knee extension (`~143°` BDC), closed hip (`~52°` TDC), torso pitch (`~42°`), subtle foot pitch (`~5°`), and clean far-leg cycling.
  2. A short programmatic animated side-view road bike + cyclist silhouette video Blob generated on the fly on an offscreen canvas (encoded via the existing WebCodecs/MediaRecorder helper or, as an ultra-instant fallback if MediaRecorder/WebCodecs is unavailable, a live canvas-backed demo playback source so the demo works on 100% of browsers including restricted mobile environments!).
  - *Decision for maximum reliability & speed:* Generate the animated cyclist video Blob on demand in `< 0.5 s` via offscreen WebCodecs H.264 (`mp4-muxer`) when supported (giving a real playable `video/mp4` Blob that works identically with `<video>`, IndexedDB, scrubbing, PNG snapshots, and MP4 export!), with automatic fallback to a lightweight frame-synced canvas renderer if a browser lacks WebCodecs encoding.
- **Demo Identification:** Mark demo sessions with `is_demo: true` and a clean `Demo` badge on the session card so users can distinguish and delete them easily.

### Mobile Phone UX & Touch Polish (UI & Overlay Interaction Layer)
- **Touch-Offset Dragging:** When `event.pointerType === "touch"` on the overlay canvas:
  - Increase joint hit-test radius (`>= 26px` CSS pixels) for forgiving finger selection.
  - Apply a vertical finger-lift offset (`-38px` in CSS canvas coordinates, clamped inside the frame) while dragging, drawing a subtle tether dot at the touch point and a magnified crosshair ring around the actual placed joint so the user's thumb never occludes the landmark.
- **Responsive `390px` Layout:** Refine CSS breakpoints (`<= 640px` and `<= 420px`) so the top bar wraps cleanly without hiding actions, toolbar mode buttons fit cleanly, quick-jump buttons wrap gracefully with ≥ 36px touch targets, the viewport scales cleanly without vertical clipping, and the Compare modal stacks Before/After images cleanly on narrow screens.

## Testing Decisions

### What Makes a Good Test Here
- Tests verify **external, observable behavior** through public module entrypoints rather than asserting private helper internals or CSS class names.
- Every biomechanical formula, threshold boundary, and ranking rule is verified against physically meaningful synthetic cycling sequences so regressions in angles, phase detection, or coaching logic fail loudly.

### Seams & Modules Tested
- **Primary Seam — Pure Engine Unit & Integration Suite (`node --test`):** Extending the existing Node ESM test suite (prior art: the current 5-test suite covering geometry, horizon recovery, Savitzky-Golay smoothing, leg-swap repair, BDC/TDC cadence, and before/after delta comparison) to test all new v1 behaviors through the public engine contracts:
  1. **Flexibility & Pain-Ranked Guidance:** Verify `low` / `average` / `high` flexibility deterministically shifts target ranges; verify cues are ranked in priority order (`Saddle Height → Fore/Aft → Reach`); verify selecting pain chips (e.g., `front_knee`, `back_knee`, `saddle_hip_rock`) elevates the relevant priority cue and flags the medical disclaimer.
  2. **3 o'clock KOPS Detection & Offset Math:** Verify 3 o'clock frames are detected on every downstroke between TDC and BDC, `best_three_oclock_frame` is selected accurately, and shifting knee forward/back relative to toe flips KOPS offset sign (`+` ahead vs. `-` behind) identically for both left-facing and right-facing riders (including under tilted horizon calibration).
  3. **Hip Stability / Vertical Bounce:** Verify a stationary hip yields `< 1%` bounce (`green`), a moderate synthetic vertical oscillation yields `amber`, and excessive pelvic bobbing (`> 5.5%` of femur length) classifies as `red` (`Hip Rocking`) and triggers a saddle-height warning cue.
  4. **Angle Consistency (`± std`) & Variance Flagging:** Verify steady synthetic strokes report low `std` (no variance warning), while injecting noisy strokes triggers the `high_variance` flag (`std > 5°`).
  5. **Demo Session Generator & Before/After Comparison:** Verify the demo generator produces valid multi-stroke pose data (~90 RPM, realistic road-endurance angles) and that `compareSessionAnalytics` includes `hip_bounce` and `kops_offset` deltas cleanly.
- **Secondary Verification — Live Browser Smoke Check:** Syntax-check all JS modules (`node --check`) and verify the live static app in browser across desktop and `390px` mobile viewports (Demo launch, KOPS/orbit toggles, flexibility/pain updates, touch-drag behavior, and side-by-side Before/After PNG download).

## Out of Scope

- **Front / Rear View Mode** (lateral knee-tracking valgus/varus & coronal pelvic drop) — deferred to v2 to keep v1 tightly scoped around side-view mastery.
- **Interactive "What-If" Saddle/Stem Geometry Simulator** — deferred to v2.
- **Back Roundness / Spine Silhouette Segmentation** — deferred to v2.
- **Server-side accounts, cloud video storage, or paid tiers** — BikeFit Studio remains 100% free, client-side, and private on GitHub Pages.
- **Changes to the archived local Python version** (`archive/python-local/`) — stays untouched as an archival reference.

## Further Notes

- **Backward Compatibility:** Existing sessions saved in browser `IndexedDB` before v1 must open cleanly without migration failures by defaulting missing fields (`rider_profile`, `display.show_kops`, `display.show_orbit`) at load time.
- **Overlay Fidelity:** All new visual guides (KOPS plumb line, ankle orbit trail) remain **off by default** so first-time exports preserve the exact minimalist green-and-white aesthetic of the original reference photo.
- **Zero-Cost Hosting:** All v1 additions must keep `web/` 100% static (no build server or backend required) so the existing GitHub Actions Pages workflow deploys cleanly on `git push`.
