import assert from "node:assert/strict";
import test from "node:test";

import {
  compareSessionAnalytics,
  computeSessionAnalytics,
  findPeaks,
  getEffectivePresetRanges,
} from "../src/engine/analytics.js";
import { generateDemoPoses } from "../src/engine/demo.js";
import {
  computeBackRoundnessPct,
  computeFrameAngles,
  computeHorizonAngleDeg,
  computePedalSpindle,
} from "../src/engine/geometry.js";
import {
  buildProcessedTracks,
  detectFacingSide,
  fitCrankCircle,
  savgolQuadratic1D,
} from "../src/engine/smoothing.js";

function makeCyclistFrame(
  frameIdx,
  {
    fps = 30,
    rpm = 90,
    side = "left",
    saddleScale = 1.0,
    hipBounceAmpNorm = 0.0,
    kneeFwdShiftNorm = 0.0,
    extraKneeJitter = 0.0,
  } = {}
) {
  const t = frameIdx / fps;
  const theta = 2 * Math.PI * (rpm / 60) * t;
  const sign = side === "left" ? -1 : 1;

  const hip = [
    side === "left" ? 0.55 : 0.45,
    0.36 + hipBounceAmpNorm * Math.sin(theta),
  ];
  const shoulder = [hip[0] + sign * 0.16, hip[1] - 0.25];
  const elbow = [shoulder[0] + sign * 0.08, shoulder[1] + 0.18];
  const wrist = [elbow[0] + sign * 0.09, elbow[1] + 0.13];

  const bb = [hip[0] + sign * 0.06, 0.36 + 0.38 * saddleScale];
  const ankleX = bb[0] + sign * 0.055 * Math.cos(theta);
  const ankleY = bb[1] + 0.098 * Math.sin(theta);

  const midX = 0.5 * (hip[0] + ankleX);
  const midY = 0.5 * (hip[1] + ankleY);
  const dist = Math.hypot(ankleX - hip[0], ankleY - hip[1]);
  const bend = Math.max(0.025, 0.22 - 0.38 * dist) + extraKneeJitter;
  const knee = [midX + sign * (bend + kneeFwdShiftNorm), midY - 0.015];
  const heel = [ankleX - sign * 0.015, ankleY + 0.045];
  const toe = [heel[0] + sign * 0.085, heel[1] + 0.01];

  const near = {
    wrist: { x: wrist[0], y: wrist[1], visibility: 0.95 },
    elbow: { x: elbow[0], y: elbow[1], visibility: 0.95 },
    shoulder: { x: shoulder[0], y: shoulder[1], visibility: 0.98 },
    hip: { x: hip[0], y: hip[1], visibility: 0.98 },
    knee: { x: knee[0], y: knee[1], visibility: 0.98 },
    ankle: { x: ankleX, y: ankleY, visibility: 0.95 },
    heel: { x: heel[0], y: heel[1], visibility: 0.92 },
    toe: { x: toe[0], y: toe[1], visibility: 0.92 },
  };

  const thetaFar = theta + Math.PI;
  const farAnkleX = bb[0] + sign * 0.055 * Math.cos(thetaFar);
  const farAnkleY = bb[1] + 0.098 * Math.sin(thetaFar);
  const far = {
    ...near,
    ankle: { x: farAnkleX, y: farAnkleY, visibility: 0.45 },
    knee: { x: 0.5 * (hip[0] + farAnkleX) + sign * 0.1, y: 0.5 * (hip[1] + farAnkleY), visibility: 0.45 },
  };

  return {
    frame: frameIdx,
    timestamp: Math.round(t * 10000) / 10000,
    left: side === "left" ? near : far,
    right: side === "left" ? far : near,
    nose: { x: shoulder[0] + sign * 0.08, y: shoulder[1] - 0.06, visibility: 0.9 },
    detected: true,
  };
}

test("JS geometry & horizon leveling match exact analytical angles", () => {
  const w = 1280, h = 720;
  const hip = [700, 300];
  const shoulder = [500, 100];
  const elbow = [400, 200];
  const wrist = [300, 300];
  const knee = [700, 500];
  const ankle = [750, 680];
  const heel = [760, 700];
  const r10 = (10 * Math.PI) / 180;
  const toe = [heel[0] - 100 * Math.cos(r10), heel[1] + 100 * Math.sin(r10)];

  const jointsNorm = Object.fromEntries(
    Object.entries({ hip, shoulder, elbow, wrist, knee, ankle, heel, toe }).map(([k, p]) => [
      k,
      [p[0] / w, p[1] / h],
    ])
  );
  const ang = computeFrameAngles(jointsNorm, w, h, "left", 0);
  assert.ok(Math.abs(ang.torso - 45) < 0.1);
  assert.ok(Math.abs(ang.shoulder - 90) < 0.1);
  assert.ok(Math.abs(ang.hip - 135) < 0.1);
  assert.ok(Math.abs(ang.elbow - 180) < 0.1);
  assert.ok(Math.abs(ang.foot - 10) < 0.1);
  assert.ok(Math.abs(ang.knee + ang.knee_flexion - 180) < 0.05);

  const tilt = (6 * Math.PI) / 180;
  const cx = w / 2, cy = h / 2;
  const rot = (pt) => {
    const dx = pt[0] - cx, dy = pt[1] - cy;
    return [
      (cx + dx * Math.cos(tilt) - dy * Math.sin(tilt)) / w,
      (cy + dx * Math.sin(tilt) + dy * Math.cos(tilt)) / h,
    ];
  };
  const tilted = Object.fromEntries(
    Object.entries(jointsNorm).map(([k, v]) => [k, rot([v[0] * w, v[1] * h])])
  );
  const p1 = rot([200, 650]);
  const p2 = rot([1000, 650]);
  const hDeg = computeHorizonAngleDeg({ x: p1[0], y: p1[1] }, { x: p2[0], y: p2[1] }, w, h);
  assert.ok(Math.abs(hDeg - 6) < 0.05);

  const leveled = computeFrameAngles(tilted, w, h, "left", hDeg);
  assert.ok(Math.abs(leveled.torso - 45) < 0.1);
  assert.ok(Math.abs(leveled.foot - 10) < 0.1);
});

test("JS Savitzky-Golay preserves quadratic signal exactly", () => {
  const quad = Float64Array.from({ length: 21 }, (_, i) => 2 * i * i - 5 * i + 7);
  const sm = savgolQuadratic1D(quad, 7);
  for (let i = 3; i <= 17; i++) {
    assert.ok(Math.abs(sm[i] - quad[i]) < 1e-9);
  }
});

test("JS smoothing repairs leg swaps and applies global offsets + keyframe pins", () => {
  const frames = Array.from({ length: 90 }, (_, i) => makeCyclistFrame(i));
  assert.equal(detectFacingSide(frames), "left");

  const origX = frames[40].left.ankle.x;
  const origY = frames[40].left.ankle.y;
  [frames[40].left.ankle, frames[40].right.ankle] = [frames[40].right.ankle, frames[40].left.ankle];

  const { baseTracks, correctedTracks } = buildProcessedTracks(
    frames,
    "left",
    7,
    30,
    { hip: { x: -0.02, y: 0.01 } },
    { knee: [{ frame: 20, x: 0.4, y: 0.5, radius: 10 }] }
  );

  assert.ok(Math.abs(baseTracks.ankle[40][0] - origX) < 0.03);
  assert.ok(Math.abs(baseTracks.ankle[40][1] - origY) < 0.03);
  assert.ok(Math.abs(correctedTracks.hip[10][0] - (baseTracks.hip[10][0] - 0.02)) < 1e-6);
  assert.ok(Math.abs(correctedTracks.knee[20][0] - 0.4) < 1e-6);
  assert.ok(Math.abs(correctedTracks.knee[20][1] - 0.5) < 1e-6);
  assert.ok(Math.abs(correctedTracks.knee[5][0] - baseTracks.knee[5][0]) < 1e-6);
});

test("Ticket 01: Hip stability / vertical bounce classifies stable, mild, and rocking", () => {
  const run = (amp) => {
    const frames = Array.from({ length: 120 }, (_, i) => makeCyclistFrame(i, { hipBounceAmpNorm: amp }));
    const { correctedTracks } = buildProcessedTracks(frames, "left", 5, 30);
    return computeSessionAnalytics({
      correctedTracks,
      width: 1280,
      height: 720,
      fps: 30,
      side: "left",
      trimStart: 0,
      trimEnd: 119,
      preset: "road_endurance",
    });
  };

  const stable = run(0.0);
  const mild = run(0.006); // ~4% of femur length
  const rocking = run(0.014); // > 7% of femur length

  assert.equal(stable.zones.hip_bounce, "green");
  assert.ok(stable.summary.hip_bounce.mean < 1.0);
  assert.equal(mild.zones.hip_bounce, "amber");
  assert.equal(rocking.zones.hip_bounce, "red");
  assert.ok(rocking.summary.hip_bounce.mean > 5.5);
  // High hip bounce must trigger a saddle-height warning cue
  const saddleCue = rocking.cues.find((c) => c.id === "saddle_height");
  assert.ok(saddleCue && saddleCue.status === "red");
  assert.match(saddleCue.message, /hip rocking/i);
});

test("Ticket 02: 3 o'clock KOPS detection & sign invariance (left and right facing)", () => {
  for (const side of ["left", "right"]) {
    const fwdFrames = Array.from({ length: 120 }, (_, i) =>
      makeCyclistFrame(i, { side, kneeFwdShiftNorm: 0.06 })
    );
    const backFrames = Array.from({ length: 120 }, (_, i) =>
      makeCyclistFrame(i, { side, kneeFwdShiftNorm: -0.06 })
    );

    const anFwd = computeSessionAnalytics({
      correctedTracks: buildProcessedTracks(fwdFrames, side, 5, 30).correctedTracks,
      width: 1280,
      height: 720,
      fps: 30,
      side,
      trimStart: 0,
      trimEnd: 119,
    });
    const anBack = computeSessionAnalytics({
      correctedTracks: buildProcessedTracks(backFrames, side, 5, 30).correctedTracks,
      width: 1280,
      height: 720,
      fps: 30,
      side,
      trimStart: 0,
      trimEnd: 119,
    });

    assert.ok(anFwd.three_oclock_frames.length >= 4);
    assert.ok(anFwd.ankle_orbit.length >= 10);
    assert.ok(anFwd.summary.kops_offset.mean > anBack.summary.kops_offset.mean + 20);
  }
});

test("Ticket 03: Flexibility range shifts, ranked cues, pain elevation, and medical disclaimer", () => {
  const lowR = getEffectivePresetRanges("road_endurance", "low");
  const avgR = getEffectivePresetRanges("road_endurance", "average");
  const highR = getEffectivePresetRanges("road_endurance", "high");

  assert.equal(lowR.torso[1], avgR.torso[1] + 4);
  assert.equal(lowR.tdc_hip[1], avgR.tdc_hip[1] + 3);
  assert.equal(lowR.bdc_knee[2], avgR.bdc_knee[2] - 2);
  assert.equal(highR.torso[1], avgR.torso[1] - 3);

  // Low saddle + front_knee pain -> #1 Saddle Height should be top cue with painMatch
  const frames = Array.from({ length: 120 }, (_, i) => makeCyclistFrame(i, { saddleScale: 0.88 }));
  const { correctedTracks } = buildProcessedTracks(frames, "left", 5, 30);

  const noPain = computeSessionAnalytics({
    correctedTracks,
    width: 1280,
    height: 720,
    fps: 30,
    side: "left",
    trimStart: 0,
    trimEnd: 119,
    riderProfile: { flexibility: "average", pain_areas: [] },
  });
  assert.equal(noPain.show_medical_disclaimer, false);

  const withPain = computeSessionAnalytics({
    correctedTracks,
    width: 1280,
    height: 720,
    fps: 30,
    side: "left",
    trimStart: 0,
    trimEnd: 119,
    riderProfile: { flexibility: "low", pain_areas: ["front_knee"] },
  });
  assert.equal(withPain.show_medical_disclaimer, true);
  assert.equal(withPain.cues[0].painMatch, true);
  assert.ok(withPain.cues[0].painLabels.includes("Front Knee"));
});

test("Ticket 05: Steady strokes pass consistency while noisy strokes trigger high_variance", () => {
  const steadyFrames = Array.from({ length: 120 }, (_, i) => makeCyclistFrame(i));
  const noisyFrames = Array.from({ length: 120 }, (_, i) => {
    const strokeIdx = Math.floor(i / 20);
    // Alternate genuine rider seat/reach shifts between strokes -> valid bone lengths, std > 5 deg
    const saddleScale = strokeIdx % 2 === 0 ? 0.9 : 1.04;
    return makeCyclistFrame(i, { saddleScale });
  });

  const anSteady = computeSessionAnalytics({
    correctedTracks: buildProcessedTracks(steadyFrames, "left", 5, 30).correctedTracks,
    width: 1280,
    height: 720,
    fps: 30,
    side: "left",
    trimStart: 0,
    trimEnd: 119,
  });
  const anNoisy = computeSessionAnalytics({
    correctedTracks: buildProcessedTracks(noisyFrames, "left", 0, 30).correctedTracks,
    width: 1280,
    height: 720,
    fps: 30,
    side: "left",
    trimStart: 0,
    trimEnd: 119,
  });

  assert.equal(anSteady.summary.bdc_knee.high_variance, false);
  assert.equal(anNoisy.summary.bdc_knee.high_variance, true);
  assert.ok(anNoisy.high_variance_metrics.includes("bdc_knee"));
});

test("Ticket 06 + 04: Programmatic Demo generator produces realistic 90 RPM cycling & comparison rows", () => {
  const { metadata, poses } = generateDemoPoses({ fps: 30, durationSec: 4.0, rpm: 90, width: 960, height: 540 });
  assert.equal(poses.length, 120);
  assert.equal(detectFacingSide(poses), "left");

  const { correctedTracks } = buildProcessedTracks(poses, "left", 5, metadata.fps);
  const an = computeSessionAnalytics({
    correctedTracks,
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    side: "left",
    trimStart: 0,
    trimEnd: poses.length - 1,
    preset: "road_endurance",
  });

  assert.ok(an.stroke_count >= 5);
  assert.ok(Math.abs(an.cadence_rpm - 90) < 4);
  assert.ok(an.summary.bdc_knee.mean >= 135 && an.summary.bdc_knee.mean <= 152);
  assert.ok(an.summary.torso.mean >= 39 && an.summary.torso.mean <= 44);
  assert.equal(an.zones.hip_bounce, "green");
  assert.ok(an.three_oclock_frames.length >= 4);

  const cmp = compareSessionAnalytics(
    { state: { session_id: "a", name: "Before" }, analytics: an },
    { state: { session_id: "b", name: "After" }, analytics: an }
  );
  const keys = cmp.rows.map((r) => r.key);
  assert.ok(keys.includes("hip_bounce"));
  assert.ok(keys.includes("kops_offset"));
});

test("JS findPeaks matches prominence & distance filtering", () => {
  const signal = [0, 1, 5, 1, 0, 2, 1, 0, 6, 1, 0];
  const peaks = findPeaks(signal, { distance: 4, prominence: 3 });
  assert.deepEqual(peaks, [2, 8]);
});

test("Blur/swap stress test: whole-leg swap repair, IK knee recovery, and rigid foot constraint + UI warnings", () => {
  const { metadata, poses } = generateDemoPoses({
    fps: 30,
    durationSec: 4.0,
    rpm: 90,
    width: 960,
    height: 540,
    side: "right",
  });

  // Save clean reference tracks first
  const clean = buildProcessedTracks(poses, "right", 5, 30, {}, {}, { width: 960, height: 540 });

  // 1) Inject 3-frame whole-leg L/R swap on knee + ankle (frames 30..32)
  const corrupted = structuredClone(poses);
  for (let f = 30; f <= 32; f++) {
    [corrupted[f].right.knee, corrupted[f].left.knee] = [corrupted[f].left.knee, corrupted[f].right.knee];
    [corrupted[f].right.ankle, corrupted[f].left.ankle] = [corrupted[f].left.ankle, corrupted[f].right.ankle];
  }

  // 2) Inject severe blurred knee collapse onto shin on frames 50..52 (ankle stays good -> IK should recover knee!)
  for (let f = 50; f <= 52; f++) {
    corrupted[f].right.knee.x = corrupted[f].right.ankle.x - 0.14;
    corrupted[f].right.knee.y = corrupted[f].right.ankle.y - 0.05;
  }

  // 3) Inject dark-shoe-on-black-crank collapse on 40% of frames (frames 60..108)
  for (let f = 60; f <= 108; f++) {
    corrupted[f].right.heel.x = corrupted[f].right.ankle.x + 0.01;
    corrupted[f].right.heel.y = corrupted[f].right.ankle.y + 0.01;
    corrupted[f].right.toe.x = corrupted[f].right.ankle.x - 0.04; // flipped backward onto crank!
    corrupted[f].right.toe.y = corrupted[f].right.ankle.y + 0.08;
    corrupted[f].right.toe.visibility = 0.08;
  }

  const res = buildProcessedTracks(corrupted, "right", 5, 30, {}, {}, { width: 960, height: 540 });
  const tq = res.trackingQuality;

  // Whole-leg swap and IK knee recovery should stay close to clean track
  assert.ok(tq.swap_repairs >= 1);
  assert.ok(tq.ik_recoveries >= 1);
  for (const f of [31, 51]) {
    const errK = Math.hypot(
      (res.correctedTracks.knee[f][0] - clean.correctedTracks.knee[f][0]) * 960,
      (res.correctedTracks.knee[f][1] - clean.correctedTracks.knee[f][1]) * 540
    );
    assert.ok(errK < 22, `Expected recovered knee error < 22px at F${f}, got ${errK.toFixed(1)}px`);
  }

  // Dark/blurred shoe frames must trigger UI warning AND keep toe physically ahead of heel (facing right!)
  assert.equal(tq.foot_warning, true);
  assert.ok(tq.foot_low_conf_ratio >= 0.35);
  assert.ok(tq.low_conf_frames.toe.includes(80));
  for (let f = 60; f <= 108; f++) {
    const dx = res.correctedTracks.toe[f][0] - res.correctedTracks.heel[f][0];
    assert.ok(dx > 0.03, `Stabilized toe must stay ahead of heel on blurred frame ${f}`);
  }
});

test("OpenVelo upgrades: Viterbi multi-frame leg+arm swap, 2D crank circle, 0.72 spindle, and back contour", () => {
  // 1) Exact 2D crank circle fit
  const pts = Array.from({ length: 36 }, (_, k) => {
    const th = (k / 36) * 2 * Math.PI;
    return [420 + 62 * Math.cos(th), 340 + 62 * Math.sin(th)];
  });
  const circ = fitCrankCircle(pts);
  assert.ok(circ && Math.abs(circ.cx - 420) < 0.2 && Math.abs(circ.cy - 340) < 0.2 && Math.abs(circ.r - 62) < 0.2);

  // 2) 0.72 ball-of-foot spindle helper
  const sp = computePedalSpindle([0.5, 0.8], [0.4, 0.8]);
  assert.ok(Math.abs(sp[0] - 0.428) < 1e-6 && Math.abs(sp[1] - 0.8) < 1e-6);

  // 3) Viterbi repairs a long 12-frame leg swap + 6-frame arm swap cleanly
  const { metadata, poses } = generateDemoPoses({ fps: 30, durationSec: 4.0, rpm: 90, width: 960, height: 540 });
  // Give realistic distinct far-arm position and z-depth cues
  const base = structuredClone(poses);
  for (const fp of base) {
    fp.left.knee.z = -0.15;
    fp.right.knee.z = 0.15;
    fp.left.elbow.z = -0.12;
    fp.right.elbow.z = 0.12;
    fp.right.elbow.x += 0.05;
    fp.right.wrist.x += 0.05;
  }
  const clean = buildProcessedTracks(base, "left", 5, 30, {}, {}, { width: 960, height: 540 });

  const swapped = structuredClone(base);
  for (let f = 25; f <= 36; f++) {
    for (const j of ["knee", "ankle", "heel", "toe"]) {
      [swapped[f].left[j], swapped[f].right[j]] = [swapped[f].right[j], swapped[f].left[j]];
    }
  }
  for (let f = 70; f <= 75; f++) {
    for (const j of ["elbow", "wrist"]) {
      [swapped[f].left[j], swapped[f].right[j]] = [swapped[f].right[j], swapped[f].left[j]];
    }
  }
  const repaired = buildProcessedTracks(swapped, "left", 5, 30, {}, {}, { width: 960, height: 540 });
  assert.equal(repaired.trackingQuality.swap_repairs, 12);
  assert.equal(repaired.trackingQuality.arm_swap_repairs, 6);
  assert.ok(repaired.trackingQuality.crank_circle && repaired.trackingQuality.crank_circle.r_px > 20);
  const kneeErr = Math.hypot(
    (repaired.correctedTracks.knee[30][0] - clean.correctedTracks.knee[30][0]) * 960,
    (repaired.correctedTracks.knee[30][1] - clean.correctedTracks.knee[30][1]) * 540
  );
  assert.ok(kneeErr < 1.0, `Expected Viterbi knee error < 1px, got ${kneeErr}`);

  // 4) Back contour roundness scoring & pain-elevated posture cue
  const makeArchContour = (archFrac) =>
    Array.from({ length: 15 }, (_, k) => {
      const u = k / 14;
      // Straight chord from (0.60, 0.40) to (0.40, 0.20) in 960x540 -> bulge perpendicularly upward-right
      const x = 0.6 - 0.2 * u + archFrac * 0.14 * Math.sin(Math.PI * u);
      const y = 0.4 - 0.2 * u - archFrac * 0.35 * Math.sin(Math.PI * u);
      return [x, y];
    });
  const flatPct = computeBackRoundnessPct(makeArchContour(0.04), 960, 540);
  const roundedPct = computeBackRoundnessPct(makeArchContour(0.22), 960, 540);
  assert.ok(flatPct < 8.0 && roundedPct > 13.0, `Expected flat<8 & rounded>13, got ${flatPct} / ${roundedPct}`);

  const anRounded = computeSessionAnalytics({
    correctedTracks: clean.correctedTracks,
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    side: "left",
    trimStart: 0,
    trimEnd: poses.length - 1,
    riderProfile: { flexibility: "average", pain_areas: ["lower_back_neck"] },
    backContours: Array.from({ length: poses.length }, () => makeArchContour(0.22)),
  });
  assert.equal(anRounded.zones.back_roundness, "red");
  const backCue = anRounded.cues.find((c) => c.id === "back_roundness");
  assert.ok(backCue && backCue.painMatch && backCue.status === "red");
});

test("Foot reliability & edge-crop detection catches blurry shoes, missing feet, and missing top", () => {
  const { poses } = generateDemoPoses({ fps: 30, durationSec: 4.0, rpm: 108, width: 960, height: 540 });

  // 1) Crisp high-cadence clip -> high confidence, zero false warnings
  const cleanRes = buildProcessedTracks(poses, "left", 7, 30, {}, {}, { width: 960, height: 540 });
  assert.equal(cleanRes.trackingQuality.foot_confidence, "high");
  assert.equal(cleanRes.trackingQuality.foot_warning, false);
  assert.equal(cleanRes.trackingQuality.cropped_feet_warning, false);
  assert.equal(cleanRes.trackingQuality.cropped_upper_warning, false);

  // 2) Blurry/jittery dark shoe (even with MediaPipe visibility = 1.0!) -> must catch & warn!
  const blurry = structuredClone(poses);
  for (let i = 0; i < blurry.length; i++) {
    const jitter = (i % 2 === 0 ? 1 : -1) * 0.032;
    blurry[i].left.toe.x += jitter;
    blurry[i].left.toe.y += Math.abs(jitter) * 1.4;
    blurry[i].left.heel.y += 0.025 * (i % 3 === 0 ? 1 : 0);
    blurry[i].left.toe.visibility = 1.0;
    blurry[i].left.heel.visibility = 1.0;
  }
  const blurRes = buildProcessedTracks(blurry, "left", 7, 30, {}, {}, { width: 960, height: 540 });
  assert.equal(blurRes.trackingQuality.foot_warning, true);
  assert.equal(blurRes.trackingQuality.foot_confidence, "low");
  assert.ok(blurRes.trackingQuality.foot_reasons.length >= 1);

  // 3) Cropped feet (missingfeet.mp4 scenario) -> cropped_feet_warning + foot_warning
  const croppedFeet = structuredClone(poses);
  for (const fp of croppedFeet) {
    fp.left.heel.y = 0.99;
    fp.left.toe.y = 0.995;
  }
  const feetRes = buildProcessedTracks(croppedFeet, "left", 7, 30, {}, {}, { width: 960, height: 540 });
  assert.equal(feetRes.trackingQuality.cropped_feet_warning, true);
  assert.equal(feetRes.trackingQuality.foot_warning, true);

  // 4) Cropped upper body (missingtop.mp4 scenario) -> cropped_upper_warning
  const croppedTop = structuredClone(poses);
  for (const fp of croppedTop) {
    fp.left.shoulder.y = 0.01;
  }
  const topRes = buildProcessedTracks(croppedTop, "left", 7, 30, {}, {}, { width: 960, height: 540 });
  assert.equal(topRes.trackingQuality.cropped_upper_warning, true);
});

