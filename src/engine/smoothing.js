import { JOINT_NAMES, applyUserCorrections } from "./geometry.js";

const UPPER_ANCHOR_JOINTS = ["shoulder", "hip"];
const ARM_JOINTS = ["elbow", "wrist"];

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function stdDev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const sq = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / values.length;
  return Math.sqrt(sq);
}

export function detectFacingSide(frames) {
  const votes = [];
  for (const fp of frames) {
    if (!fp.detected) continue;
    if (fp.nose && fp.left?.shoulder && fp.right?.shoulder) {
      const shX = 0.5 * (fp.left.shoulder.x + fp.right.shoulder.x);
      votes.push(fp.nose.x - shX);
    }
    if (fp.left?.wrist && fp.left?.shoulder) {
      votes.push(fp.left.wrist.x - fp.left.shoulder.x);
    }
    if (fp.left?.toe && fp.left?.heel) {
      votes.push(fp.left.toe.x - fp.left.heel.x);
    }
  }
  if (!votes.length) return "left";
  return median(votes) < 0 ? "left" : "right";
}

function interpolateMissing(arr, valid) {
  const n = arr.length;
  const out = new Float64Array(n);
  const good = [];
  for (let i = 0; i < n; i++) {
    if (valid[i]) good.push(i);
  }
  if (good.length === 0) return out;
  if (good.length === 1) {
    out.fill(arr[good[0]]);
    return out;
  }
  let gIdx = 0;
  for (let i = 0; i < n; i++) {
    if (valid[i]) {
      out[i] = arr[i];
      continue;
    }
    if (i <= good[0]) {
      out[i] = arr[good[0]];
      continue;
    }
    if (i >= good[good.length - 1]) {
      out[i] = arr[good[good.length - 1]];
      continue;
    }
    while (gIdx + 1 < good.length && good[gIdx + 1] < i) {
      gIdx++;
    }
    const i0 = good[gIdx];
    const i1 = good[gIdx + 1];
    const t = (i - i0) / (i1 - i0);
    out[i] = arr[i0] * (1 - t) + arr[i1] * t;
  }
  return out;
}

/**
 * Exact 2-link analytical IK in aspect-corrected pixel space for knee recovery
 * when motion blur or leg crossing corrupts knee while hip & ankle remain valid.
 */
function solveKneeFromHipAnkle(hipPx, anklePx, femurPx, tibiaPx, fwdSign) {
  const dx = anklePx[0] - hipPx[0];
  const dy = anklePx[1] - hipPx[1];
  const d = Math.max(1e-3, Math.min(femurPx + tibiaPx - 1e-3, Math.hypot(dx, dy)));
  const a = (femurPx * femurPx - tibiaPx * tibiaPx + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, femurPx * femurPx - a * a));
  const mx = hipPx[0] + (a / d) * dx;
  const my = hipPx[1] + (a / d) * dy;
  const p1 = [mx + (h / d) * dy, my - (h / d) * dx];
  const p2 = [mx - (h / d) * dy, my + (h / d) * dx];
  return (p1[0] - mx) * fwdSign >= (p2[0] - mx) * fwdSign ? p1 : p2;
}

/**
 * Exact closed-form zero-phase Savitzky-Golay filter (polyorder = 2).
 */
export function savgolQuadratic1D(arr, windowLength) {
  const n = arr.length;
  let win = Math.min(windowLength, n % 2 === 1 ? n : n - 1);
  if (win < 5) return Float64Array.from(arr);
  if (win % 2 === 0) win -= 1;

  const m = (win - 1) / 2;
  const denom = (2 * m + 1) * (4 * m * m + 4 * m - 3);
  const weights = new Float64Array(win);
  for (let k = -m; k <= m; k++) {
    weights[k + m] = (3 * (3 * m * m + 3 * m - 1 - 5 * k * k)) / denom;
  }

  const out = new Float64Array(n);
  const reflectIdx = (idx) => {
    let r = idx;
    while (r < 0 || r >= n) {
      if (r < 0) r = -r;
      if (r >= n) r = 2 * (n - 1) - r;
    }
    return r;
  };

  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -m; k <= m; k++) {
      acc += weights[k + m] * arr[reflectIdx(i + k)];
    }
    out[i] = acc;
  }
  return out;
}

/**
 * Estimate rough pedal revolution period (in frames) from ankle vertical motion
 * so temporal smoothing never over-smooths fast circular foot trajectories at 100+ RPM.
 */
function estimateStrokePeriodFrames(anklePairs, fps) {
  const n = anklePairs.length;
  if (n < 16) return Math.round(fps * 0.75);
  const ys = anklePairs.map((p) => p[1]);
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  const centered = ys.map((v) => v - meanY);

  const minLag = Math.max(6, Math.round(fps * 0.35)); // <= 170 RPM
  const maxLag = Math.min(Math.floor(n / 2), Math.round(fps * 1.5)); // >= 40 RPM
  if (maxLag <= minLag) return Math.round(fps * 0.75);

  let bestLag = Math.round(fps * 0.75);
  let bestCorr = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let d1 = 0;
    let d2 = 0;
    const lim = n - lag;
    for (let i = 0; i < lim; i++) {
      const a = centered[i];
      const b = centered[i + lag];
      num += a * b;
      d1 += a * a;
      d2 += b * b;
    }
    const corr = d1 > 1e-9 && d2 > 1e-9 ? num / Math.sqrt(d1 * d2) : 0;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  return bestCorr > 0.35 ? bestLag : Math.round(fps * 0.75);
}

/**
 * Algebraic least-squares 2D circle fit (Kasa method) for pedal / ankle crank orbit.
 * Returns { cx, cy, r, medianResidual } in pixel space, or null if degenerate.
 */
export function fitCrankCircle(pointsPx) {
  const n = pointsPx.length;
  if (n < 10) return null;

  let mx = 0, my = 0;
  for (const [x, y] of pointsPx) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;

  let sUU = 0, sUV = 0, sVV = 0, sU = 0, sV = 0;
  let sUR = 0, sVR = 0, sR = 0;
  for (const [x, y] of pointsPx) {
    const u = x - mx;
    const v = y - my;
    const r2 = u * u + v * v;
    sUU += u * u;
    sUV += u * v;
    sVV += v * v;
    sU += u;
    sV += v;
    sUR += u * r2;
    sVR += v * r2;
    sR += r2;
  }

  const A = [
    [2 * sUU, 2 * sUV, sU, sUR],
    [2 * sUV, 2 * sVV, sV, sVR],
    [2 * sU, 2 * sV, n, sR],
  ];

  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
    }
    if (Math.abs(A[pivot][col]) < 1e-8) return null;
    if (pivot !== col) [A[col], A[pivot]] = [A[pivot], A[col]];

    const div = A[col][col];
    for (let j = col; j < 4; j++) A[col][j] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      for (let j = col; j < 4; j++) A[row][j] -= factor * A[col][j];
    }
  }

  const a = A[0][3];
  const b = A[1][3];
  const c = A[2][3];
  const r2 = a * a + b * b + c;
  if (!Number.isFinite(r2) || r2 <= 4) return null;

  const cx = mx + a;
  const cy = my + b;
  const r = Math.sqrt(r2);
  const residuals = pointsPx.map(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r));
  return { cx, cy, r, medianResidual: median(residuals) };
}

/**
 * Global Two-State Viterbi (HMM) decoder for repairing left/right limb label swaps
 * across the entire video (inspired by OpenVelo).
 */
export function viterbiUnswapGroup(
  frames,
  side,
  jointWeights,
  normScalePx,
  width,
  height,
  { priorSwap = 0.02, switchCost = 0.03, zWeight = 0.08 } = {}
) {
  const n = frames.length;
  const states = new Uint8Array(n);
  if (n < 2) return states;

  const entries = Object.entries(jointWeights);
  const scale = Math.max(20, normScalePx);

  const getMap = (fp, st, isNear) => {
    const pickLeft = (side === "left") === (st === 0 ? isNear : !isNear);
    return pickLeft ? fp.left : fp.right;
  };

  const emitCost = (t, st) => {
    let cost = st === 1 ? priorSwap : 0;
    const fp = frames[t];
    if (!fp.detected) return cost;
    const nearM = getMap(fp, st, true);
    const farM = getMap(fp, st, false);

    let zSum = 0;
    let zW = 0;
    for (const [j, w] of entries) {
      const nj = nearM?.[j];
      const fj = farM?.[j];
      if (nj && fj && Number.isFinite(nj.z) && Number.isFinite(fj.z) && (nj.z !== 0 || fj.z !== 0)) {
        const diff = Math.max(-0.3, Math.min(0.45, (nj.z - fj.z) * 1.2));
        zSum += w * diff;
        zW += w;
      }
    }
    if (zW > 0) cost += zWeight * (zSum / zW);
    return cost;
  };

  const transCost = (tPrev, sPrev, tCur, sCur) => {
    const fpA = frames[tPrev];
    const fpB = frames[tCur];
    if (!fpA.detected || !fpB.detected) return sPrev === sCur ? 0 : switchCost;

    const nearA = getMap(fpA, sPrev, true);
    const farA = getMap(fpA, sPrev, false);
    const nearB = getMap(fpB, sCur, true);
    const farB = getMap(fpB, sCur, false);

    let dSum = 0;
    let wSum = 0;
    for (const [j, w] of entries) {
      let jDist = 0;
      let sides = 0;
      if (nearA?.[j] && nearB?.[j]) {
        jDist += Math.hypot((nearB[j].x - nearA[j].x) * width, (nearB[j].y - nearA[j].y) * height) / scale;
        sides++;
      }
      if (farA?.[j] && farB?.[j]) {
        jDist += Math.hypot((farB[j].x - farA[j].x) * width, (farB[j].y - farA[j].y) * height) / scale;
        sides++;
      }
      if (sides > 0) {
        dSum += w * jDist;
        wSum += w;
      }
    }

    const disp = wSum > 0 ? dSum / wSum : 0;
    return disp + (sPrev === sCur ? 0 : switchCost);
  };

  const dp0 = new Float64Array(n);
  const dp1 = new Float64Array(n);
  const bp0 = new Uint8Array(n);
  const bp1 = new Uint8Array(n);

  dp0[0] = emitCost(0, 0);
  dp1[0] = emitCost(0, 1);

  for (let t = 1; t < n; t++) {
    const e0 = emitCost(t, 0);
    const e1 = emitCost(t, 1);

    const c00 = dp0[t - 1] + transCost(t - 1, 0, t, 0);
    const c10 = dp1[t - 1] + transCost(t - 1, 1, t, 0);
    if (c00 <= c10) {
      dp0[t] = c00 + e0;
      bp0[t] = 0;
    } else {
      dp0[t] = c10 + e0;
      bp0[t] = 1;
    }

    const c01 = dp0[t - 1] + transCost(t - 1, 0, t, 1);
    const c11 = dp1[t - 1] + transCost(t - 1, 1, t, 1);
    if (c01 <= c11) {
      dp1[t] = c01 + e1;
      bp1[t] = 0;
    } else {
      dp1[t] = c11 + e1;
      bp1[t] = 1;
    }
  }

  states[n - 1] = dp0[n - 1] <= dp1[n - 1] ? 0 : 1;
  for (let t = n - 2; t >= 0; t--) {
    states[t] = states[t + 1] === 0 ? bp0[t + 1] : bp1[t + 1];
  }
  return states;
}

function cleanJointTrack(frames, side, joint, swapStates = null) {
  const n = frames.length;
  const otherSide = side === "left" ? "right" : "left";
  const rawX = new Float64Array(n).fill(NaN);
  const rawY = new Float64Array(n).fill(NaN);
  const vis = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const fp = frames[i];
    if (!fp.detected) continue;
    const useSide = swapStates && swapStates[i] === 1 ? otherSide : side;
    const j = (useSide === "left" ? fp.left : fp.right)?.[joint];
    if (j) {
      rawX[i] = j.x;
      rawY[i] = j.y;
      vis[i] = j.visibility ?? 1;
    }
  }

  const valid = new Array(n);
  let vCount = 0;
  for (let i = 0; i < n; i++) {
    const ok = !Number.isNaN(rawX[i]) && vis[i] >= 0.25;
    valid[i] = ok;
    if (ok) vCount++;
  }
  if (vCount < 2) {
    vCount = 0;
    for (let i = 0; i < n; i++) {
      const ok = !Number.isNaN(rawX[i]);
      valid[i] = ok;
      if (ok) vCount++;
    }
  }
  if (vCount >= 3) {
    const xs0 = interpolateMissing(rawX, valid);
    const ys0 = interpolateMissing(rawY, valid);
    for (let i = 1; i < n - 1; i++) {
      if (!valid[i]) continue;
      const lo = Math.max(0, i - 2);
      const hi = Math.min(n, i + 3);
      const wx = [], wy = [];
      for (let k = lo; k < hi; k++) {
        wx.push(xs0[k]);
        wy.push(ys0[k]);
      }
      if (Math.hypot(xs0[i] - median(wx), ys0[i] - median(wy)) > 0.08) {
        valid[i] = false;
      }
    }
  }

  const xs = interpolateMissing(rawX, valid);
  const ys = interpolateMissing(rawY, valid);
  const pairs = new Array(n);
  for (let i = 0; i < n; i++) pairs[i] = [xs[i], ys[i]];
  return pairs;
}

/**
 * Full hybrid tracking, stabilization & reliability diagnostics pipeline:
 *  1) Global Two-State Viterbi anti-swap for lower-body (knee/ankle/heel/toe) AND upper-arm (elbow/wrist)
 *  2) 2D Crank-Circle fit guardrail on ankle orbit
 *  3) Bone-length + velocity validation with 2-link analytical IK knee recovery
 *  4) Cadence-aware Savitzky-Golay smoothing (no double-smoothing inward sag on fast strokes!)
 *  5) Rigid ankle-anchored foot stabilization with anatomical ratio bounds
 *  6) Multi-signal foot & upper-body reliability / edge-crop detection so the UI warns honestly
 */
function trackAndStabilizeAll(frames, side, width, height, smoothing, fps) {
  const n = frames.length;
  const otherSide = side === "left" ? "right" : "left";
  const fwdSign = side === "left" ? -1 : 1;
  const tracks = {};
  const lowConf = { knee: [], ankle: [], heel: [], toe: [] };
  let ikRecoveries = 0;

  if (n === 0) {
    for (const j of JOINT_NAMES) tracks[j] = [];
    return {
      tracks,
      trackingQuality: {
        low_conf_frames: lowConf,
        foot_low_conf_ratio: 0,
        leg_low_conf_ratio: 0,
        foot_confidence: "high",
        foot_reasons: [],
        foot_len_cv: 0,
        foot_jitter_pct: 0,
        cropped_feet_ratio: 0,
        cropped_upper_ratio: 0,
        cropped_feet_warning: false,
        cropped_upper_warning: false,
        swap_repairs: 0,
        arm_swap_repairs: 0,
        ik_recoveries: 0,
        crank_circle: null,
        foot_warning: false,
        leg_warning: false,
      },
    };
  }

  const distPx = (a, b) => Math.hypot((a[0] - b[0]) * width, (a[1] - b[1]) * height);

  // 1. Clean hip & shoulder anchors first
  for (const joint of UPPER_ANCHOR_JOINTS) {
    tracks[joint] = cleanJointTrack(frames, side, joint);
  }
  const hipTrack = tracks.hip;

  // 2. Estimate median bone lengths from detected near-side frames + check frame-edge cropping
  const femLens = [], tibLens = [], footLens = [], ahLens = [];
  let croppedFeetFrames = 0;
  let croppedUpperFrames = 0;

  for (let i = 0; i < n; i++) {
    const fp = frames[i];
    if (!fp.detected) continue;
    const s = side === "left" ? fp.left : fp.right;
    if (!s) continue;

    // Edge-crop checks (feet cut off at bottom/sides, or shoulder/head cut off at top)
    const footOut =
      !s.ankle || !s.heel || !s.toe ||
      s.heel.y > 0.975 || s.toe.y > 0.975 || s.ankle.y > 0.975 ||
      s.toe.x < 0.015 || s.toe.x > 0.985 || s.heel.x < 0.015 || s.heel.x > 0.985;
    if (footOut) croppedFeetFrames++;

    const upperOut =
      !s.shoulder || !s.hip ||
      s.shoulder.y < 0.025 || s.shoulder.x < 0.015 || s.shoulder.x > 0.985;
    if (upperOut) croppedUpperFrames++;

    if (s.hip && s.knee && (s.knee.visibility ?? 1) >= 0.3) {
      femLens.push(distPx([s.hip.x, s.hip.y], [s.knee.x, s.knee.y]));
    }
    if (s.knee && s.ankle && (s.ankle.visibility ?? 1) >= 0.3) {
      tibLens.push(distPx([s.knee.x, s.knee.y], [s.ankle.x, s.ankle.y]));
    }
    if (s.heel && s.toe && (s.toe.x - s.heel.x) * fwdSign > 0) {
      footLens.push(distPx([s.heel.x, s.heel.y], [s.toe.x, s.toe.y]));
    }
    if (s.ankle && s.heel) {
      ahLens.push(distPx([s.ankle.x, s.ankle.y], [s.heel.x, s.heel.y]));
    }
  }

  const medFemur = femLens.length ? median(femLens) : Math.max(80, height * 0.22);
  const medTibia = tibLens.length ? median(tibLens) : medFemur;
  const rawMedFoot = footLens.length ? median(footLens) : medTibia * 0.56;
  const rawMedAH = ahLens.length ? median(ahLens) : rawMedFoot * 0.38;

  // Clamp foot bone priors to plausible human proportions relative to tibia so systematically
  // stretched/dropped detections on blurry black shoes can't bias the rigid model into thin air
  const medFoot = Math.max(medTibia * 0.40, Math.min(medTibia * 0.74, rawMedFoot));
  const medAH = Math.max(medTibia * 0.14, Math.min(medTibia * 0.32, rawMedAH));
  const footRatioDistorted =
    footLens.length > 0 && (rawMedFoot < medTibia * 0.38 || rawMedFoot > medTibia * 0.80 || rawMedAH > medTibia * 0.36);

  // 3. Global Two-State Viterbi anti-swap decoder for lower leg AND arm groups
  const legSwapStates = viterbiUnswapGroup(
    frames,
    side,
    { knee: 1.0, ankle: 1.0, heel: 0.2, toe: 0.2 },
    medFemur,
    width,
    height,
    { priorSwap: 0.02, switchCost: 0.03, zWeight: 0.08 }
  );
  const armSwapStates = viterbiUnswapGroup(
    frames,
    side,
    { elbow: 1.0, wrist: 1.0 },
    medFemur,
    width,
    height,
    { priorSwap: 0.02, switchCost: 0.03, zWeight: 0.08 }
  );

  let swapRepairs = 0;
  let armSwapRepairs = 0;
  for (let i = 0; i < n; i++) {
    if (legSwapStates[i] === 1) swapRepairs++;
    if (armSwapStates[i] === 1) armSwapRepairs++;
  }

  for (const joint of ARM_JOINTS) {
    tracks[joint] = cleanJointTrack(frames, side, joint, armSwapStates);
  }

  // 4. Extract Viterbi-unswapped knee & ankle and validate with bone lengths + 2D crank circle
  const chosenKneeX = new Float64Array(n).fill(NaN);
  const chosenKneeY = new Float64Array(n).fill(NaN);
  const chosenAnkleX = new Float64Array(n).fill(NaN);
  const chosenAnkleY = new Float64Array(n).fill(NaN);
  const kneeValid = new Array(n).fill(false);
  const ankleValid = new Array(n).fill(false);

  let prevK = null, prevA = null;
  let velK = [0, 0], velA = [0, 0];

  for (let i = 0; i < n; i++) {
    const fp = frames[i];
    if (!fp.detected) continue;
    const useSide = legSwapStates[i] === 1 ? otherSide : side;
    const altSide = useSide === "left" ? "right" : "left";
    const map = useSide === "left" ? fp.left : fp.right;
    const altMap = altSide === "left" ? fp.left : fp.right;
    if (!map?.knee || !map?.ankle) continue;

    const kJ = map.knee;
    let aJ = map.ankle;
    const hipPx = [hipTrack[i][0] * width, hipTrack[i][1] * height];
    const kPx = [kJ.x * width, kJ.y * height];
    let aPx = [aJ.x * width, aJ.y * height];

    // Guard against isolated single-joint ankle swaps
    if (prevA && altMap?.ankle) {
      const predA = [prevA[0] + velA[0] * 0.72, prevA[1] + velA[1] * 0.72];
      const dCur = Math.hypot(aPx[0] - predA[0], aPx[1] - predA[1]);
      const altPx = [altMap.ankle.x * width, altMap.ankle.y * height];
      const dAlt = Math.hypot(altPx[0] - predA[0], altPx[1] - predA[1]);
      if (dCur > medTibia * 0.38 && dAlt < dCur * 0.55) {
        aJ = altMap.ankle;
        aPx = altPx;
        swapRepairs++;
      }
    }

    chosenKneeX[i] = kJ.x;
    chosenKneeY[i] = kJ.y;
    chosenAnkleX[i] = aJ.x;
    chosenAnkleY[i] = aJ.y;

    const femErr = Math.abs(Math.hypot(kPx[0] - hipPx[0], kPx[1] - hipPx[1]) - medFemur) / Math.max(1, medFemur);
    const tibErr = Math.abs(Math.hypot(aPx[0] - kPx[0], aPx[1] - kPx[1]) - medTibia) / Math.max(1, medTibia);
    const hipAnkleDist = Math.hypot(aPx[0] - hipPx[0], aPx[1] - hipPx[1]);
    const reachOk = hipAnkleDist > medFemur * 0.35 && hipAnkleDist < (medFemur + medTibia) * 1.08;

    const ankleJump = prevA
      ? Math.hypot(aPx[0] - (prevA[0] + velA[0] * 0.72), aPx[1] - (prevA[1] + velA[1] * 0.72)) / Math.max(1, medTibia)
      : 0;
    const kneeJump = prevK
      ? Math.hypot(kPx[0] - (prevK[0] + velK[0] * 0.72), kPx[1] - (prevK[1] + velK[1] * 0.72)) / Math.max(1, medFemur)
      : 0;

    const aOk = (aJ.visibility ?? 1) >= 0.25 && ankleJump < 0.42 && reachOk;
    const kOk = (kJ.visibility ?? 1) >= 0.25 && kneeJump < 0.42 && femErr < 0.24 && tibErr < 0.28;

    ankleValid[i] = aOk;
    kneeValid[i] = kOk;

    if (aOk && kOk) {
      if (prevK && prevA) {
        velK = [0.65 * (kPx[0] - prevK[0]) + 0.35 * velK[0], 0.65 * (kPx[1] - prevK[1]) + 0.35 * velK[1]];
        velA = [0.65 * (aPx[0] - prevA[0]) + 0.35 * velA[0], 0.65 * (aPx[1] - prevA[1]) + 0.35 * velA[1]];
      }
      prevK = kPx;
      prevA = aPx;
    } else if (aOk && prevA) {
      velA = [0.6 * (aPx[0] - prevA[0]) + 0.4 * velA[0], 0.6 * (aPx[1] - prevA[1]) + 0.4 * velA[1]];
      prevA = aPx;
    }
  }

  // 5. Fit 2D Crank Circle on valid ankle frames as an extra physical blur guardrail
  const validAnklePts = [];
  for (let i = 0; i < n; i++) {
    if (ankleValid[i]) validAnklePts.push([chosenAnkleX[i] * width, chosenAnkleY[i] * height]);
  }
  const rawCircle = fitCrankCircle(validAnklePts);
  let crankCircle = null;
  if (
    rawCircle &&
    rawCircle.r >= medTibia * 0.16 &&
    rawCircle.r <= medTibia * 0.75 &&
    rawCircle.medianResidual < rawCircle.r * 0.24
  ) {
    crankCircle = {
      cx: Math.round((rawCircle.cx / width) * 100000) / 100000,
      cy: Math.round((rawCircle.cy / height) * 100000) / 100000,
      r_px: Math.round(rawCircle.r * 10) / 10,
      residual_px: Math.round(rawCircle.medianResidual * 10) / 10,
    };
    for (let i = 0; i < n; i++) {
      if (!ankleValid[i]) continue;
      const radDist = Math.hypot(chosenAnkleX[i] * width - rawCircle.cx, chosenAnkleY[i] * height - rawCircle.cy);
      if (radDist < rawCircle.r * 0.58 || radDist > rawCircle.r * 1.42) {
        ankleValid[i] = false;
      }
    }
  }

  const spikeFilter = (xsRaw, ysRaw, validArr, maxDev) => {
    const vCnt = validArr.filter(Boolean).length;
    if (vCnt < 3) return;
    const xs0 = interpolateMissing(xsRaw, validArr);
    const ys0 = interpolateMissing(ysRaw, validArr);
    for (let i = 1; i < n - 1; i++) {
      if (!validArr[i]) continue;
      const lo = Math.max(0, i - 2);
      const hi = Math.min(n, i + 3);
      const wx = [], wy = [];
      for (let k = lo; k < hi; k++) {
        wx.push(xs0[k]);
        wy.push(ys0[k]);
      }
      if (Math.hypot((xs0[i] - median(wx)) * width, (ys0[i] - median(wy)) * height) > maxDev) {
        validArr[i] = false;
      }
    }
  };
  spikeFilter(chosenAnkleX, chosenAnkleY, ankleValid, medTibia * 0.34);
  spikeFilter(chosenKneeX, chosenKneeY, kneeValid, medFemur * 0.30);

  if (!ankleValid.some(Boolean)) {
    for (let i = 0; i < n; i++) ankleValid[i] = !Number.isNaN(chosenAnkleX[i]);
  }
  if (!kneeValid.some(Boolean)) {
    for (let i = 0; i < n; i++) kneeValid[i] = !Number.isNaN(chosenKneeX[i]);
  }

  for (let i = 0; i < n; i++) {
    if (!ankleValid[i]) lowConf.ankle.push(i);
    if (!kneeValid[i]) lowConf.knee.push(i);
  }

  const ankX = interpolateMissing(chosenAnkleX, ankleValid);
  const ankY = interpolateMissing(chosenAnkleY, ankleValid);

  if (rawCircle && crankCircle) {
    for (const i of lowConf.ankle) {
      const dx = ankX[i] * width - rawCircle.cx;
      const dy = ankY[i] * height - rawCircle.cy;
      const d = Math.hypot(dx, dy);
      if (d > 4) {
        ankX[i] = (rawCircle.cx + (dx / d) * rawCircle.r) / width;
        ankY[i] = (rawCircle.cy + (dy / d) * rawCircle.r) / height;
      }
    }
  }

  const knX = interpolateMissing(chosenKneeX, kneeValid);
  const knY = interpolateMissing(chosenKneeY, kneeValid);

  for (let i = 0; i < n; i++) {
    if (!kneeValid[i]) {
      const hipPx = [hipTrack[i][0] * width, hipTrack[i][1] * height];
      const ankPx = [ankX[i] * width, ankY[i] * height];
      const d = Math.hypot(ankPx[0] - hipPx[0], ankPx[1] - hipPx[1]);
      if (d > medFemur * 0.3 && d < (medFemur + medTibia) * 1.05) {
        const ikK = solveKneeFromHipAnkle(hipPx, ankPx, medFemur, medTibia, fwdSign);
        knX[i] = ikK[0] / width;
        knY[i] = ikK[1] / height;
        ikRecoveries++;
      }
    }
  }

  tracks.ankle = Array.from({ length: n }, (_, i) => [ankX[i], ankY[i]]);
  tracks.knee = Array.from({ length: n }, (_, i) => [knX[i], knY[i]]);

  // 6. Cadence-aware zero-phase Savitzky-Golay smoothing
  // Prevents fast circular lower-leg motion at 100+ RPM from shrinking inward or lagging!
  const fpsScale = Math.max(1.0, fps / 30.0);
  let upperWin = smoothing > 0 ? Math.round(smoothing * fpsScale) : 0;
  if (upperWin > 0 && upperWin % 2 === 0) upperWin += 1;
  if (upperWin > 0) upperWin = Math.max(5, upperWin);

  const periodF = estimateStrokePeriodFrames(tracks.ankle, fps);
  // Keep lower-leg smoothing <= ~28% of a full pedal revolution so circular orbit doesn't sag
  let maxLegWin = Math.max(5, Math.floor(periodF * 0.28));
  if (maxLegWin % 2 === 0) maxLegWin -= 1;
  maxLegWin = Math.max(5, maxLegWin);
  const legWin = upperWin > 0 ? Math.min(upperWin, maxLegWin) : 0;

  const smoothPairs = (pairs, wLen) => {
    if (wLen < 5 || pairs.length < 5) return pairs.map(([x, y]) => [x, y]);
    const xs = Float64Array.from(pairs, (p) => p[0]);
    const ys = Float64Array.from(pairs, (p) => p[1]);
    const sx = savgolQuadratic1D(xs, wLen);
    const sy = savgolQuadratic1D(ys, wLen);
    return Array.from({ length: pairs.length }, (_, i) => [sx[i], sy[i]]);
  };

  for (const j of [...UPPER_ANCHOR_JOINTS, ...ARM_JOINTS]) {
    tracks[j] = smoothPairs(tracks[j], upperWin);
  }
  tracks.knee = smoothPairs(tracks.knee, legWin);
  tracks.ankle = smoothPairs(tracks.ankle, legWin);

  // 7. Rigid Ankle-Anchored Foot Stabilization + Multi-Signal Foot Reliability Detection
  const rawPitchDeg = new Float64Array(n).fill(NaN);
  const footValid = new Array(n).fill(false);
  const relHeelLong = [];
  const relHeelPerp = [];
  const rawHeelXY = new Array(n).fill(null);
  const rawToeXY = new Array(n).fill(null);
  const observedFootLens = [];

  for (let i = 0; i < n; i++) {
    const fp = frames[i];
    if (!fp.detected) continue;
    const useSide = legSwapStates[i] === 1 ? otherSide : side;
    const map = useSide === "left" ? fp.left : fp.right;
    const hJ = map?.heel;
    const tJ = map?.toe;
    const aJ = map?.ankle;
    if (!hJ || !tJ || !aJ) continue;

    rawHeelXY[i] = [hJ.x, hJ.y];
    rawToeXY[i] = [tJ.x, tJ.y];

    const dx = (tJ.x - hJ.x) * width;
    const dy = (tJ.y - hJ.y) * height;
    const fLen = Math.hypot(dx, dy);
    const ahLen = distPx([aJ.x, aJ.y], [hJ.x, hJ.y]);
    const aStabDist = distPx(tracks.ankle[i], [aJ.x, aJ.y]);

    const fwdComp = dx * fwdSign;
    const pitch = (Math.atan2(dy, fwdComp) * 180) / Math.PI;
    rawPitchDeg[i] = pitch;
    if (fwdComp > 0) observedFootLens.push(fLen);

    // Tighter anatomical + blur validity gates (catches stretched/dropped dark shoes!)
    const lenRatioOk = Math.abs(fLen - medFoot) / Math.max(1, medFoot) <= 0.22;
    const lenAnatOk = fLen >= medTibia * 0.36 && fLen <= medTibia * 0.80;
    const ahOk = Math.abs(ahLen - medAH) / Math.max(1, medAH) <= 0.32 && ahLen <= medTibia * 0.38;
    const anchorOk = aStabDist <= medTibia * 0.20;
    const dirOk = fwdComp > medFoot * 0.42;
    const pitchOk = pitch >= -30 && pitch <= 65;
    const inBounds = hJ.y <= 0.975 && tJ.y <= 0.975 && tJ.x >= 0.015 && tJ.x <= 0.985;
    const visOk = (hJ.visibility ?? 1) >= 0.45 && (tJ.visibility ?? 1) >= 0.45;

    if (lenRatioOk && lenAnatOk && ahOk && anchorOk && dirOk && pitchOk && inBounds && visOk) {
      footValid[i] = true;
      const ux = dx / Math.max(1e-6, fLen);
      const uy = dy / Math.max(1e-6, fLen);
      const px = -uy * fwdSign;
      const py = ux * fwdSign;
      const ahx = (hJ.x - aJ.x) * width;
      const ahy = (hJ.y - aJ.y) * height;
      relHeelLong.push(ahx * ux + ahy * uy);
      relHeelPerp.push(ahx * px + ahy * py);
    }
  }

  // Reject isolated foot-pitch spikes (> 14 deg jump vs local 5-frame median)
  const validFootCount = footValid.filter(Boolean).length;
  if (validFootCount >= 3) {
    const p0 = interpolateMissing(rawPitchDeg, footValid);
    for (let i = 1; i < n - 1; i++) {
      if (!footValid[i]) continue;
      const lo = Math.max(0, i - 2);
      const hi = Math.min(n, i + 3);
      const wVals = [];
      for (let k = lo; k < hi; k++) wVals.push(p0[k]);
      if (Math.abs(p0[i] - median(wVals)) > 14) {
        footValid[i] = false;
      }
    }
  }

  // Clamp learned ankle->heel local vector to realistic shoe geometry (prevents heel floating below sole)
  const rawHeelLong = relHeelLong.length ? median(relHeelLong) : -medFoot * 0.22;
  const rawHeelPerp = relHeelPerp.length ? median(relHeelPerp) : medFoot * 0.24;
  const medHeelLong = Math.max(-medFoot * 0.34, Math.min(medFoot * 0.05, rawHeelLong));
  const medHeelPerp = Math.max(medFoot * 0.12, Math.min(medFoot * 0.36, rawHeelPerp));

  // Smooth foot pitch ONCE (with cadence-aware legWin — no double smoothing!)
  let pitchSeries;
  if (footValid.some(Boolean)) {
    pitchSeries = interpolateMissing(rawPitchDeg, footValid);
    if (legWin >= 5 && n >= 5) pitchSeries = savgolQuadratic1D(pitchSeries, legWin);
  } else {
    pitchSeries = new Float64Array(n).fill(4.0);
  }

  // Reconstruct heel & toe directly from stabilized ankle + smooth pitch (NO second spatial SavGol pass!)
  const heelPairs = new Array(n);
  const toePairs = new Array(n);
  const rawJitterPcts = [];

  for (let i = 0; i < n; i++) {
    const aPx = [tracks.ankle[i][0] * width, tracks.ankle[i][1] * height];
    const rad = (pitchSeries[i] * Math.PI) / 180;
    const ux = Math.cos(rad) * fwdSign;
    const uy = Math.sin(rad);
    const px = -uy * fwdSign;
    const py = ux * fwdSign;

    const rigidHeelX = (aPx[0] + ux * medHeelLong + px * medHeelPerp) / width;
    const rigidHeelY = (aPx[1] + uy * medHeelLong + py * medHeelPerp) / height;
    const rigidToeX = rigidHeelX + (ux * medFoot) / width;
    const rigidToeY = rigidHeelY + (uy * medFoot) / height;

    // Measure raw-vs-rigid foot residual (directly detects motion blur / crank-pull drift!)
    if (rawHeelXY[i] && rawToeXY[i]) {
      const hErr = distPx(rawHeelXY[i], [rigidHeelX, rigidHeelY]);
      const tErr = distPx(rawToeXY[i], [rigidToeX, rigidToeY]);
      const maxErrPct = (Math.max(hErr, tErr) / Math.max(1, medTibia)) * 100;
      rawJitterPcts.push(maxErrPct);
      if (maxErrPct > 15.0) {
        footValid[i] = false;
      }
    }

    if (footValid[i] && rawHeelXY[i] && rawToeXY[i]) {
      // Clean frame: keep light 65% rigid / 35% raw blend so pins stay tight on the shoe with minimal lag
      heelPairs[i] = [0.65 * rigidHeelX + 0.35 * rawHeelXY[i][0], 0.65 * rigidHeelY + 0.35 * rawHeelXY[i][1]];
      toePairs[i] = [0.65 * rigidToeX + 0.35 * rawToeXY[i][0], 0.65 * rigidToeY + 0.35 * rawToeXY[i][1]];
    } else {
      heelPairs[i] = [rigidHeelX, rigidHeelY];
      toePairs[i] = [rigidToeX, rigidToeY];
    }
  }

  for (let i = 0; i < n; i++) {
    if (!footValid[i]) {
      lowConf.heel.push(i);
      lowConf.toe.push(i);
    }
  }

  tracks.heel = heelPairs;
  tracks.toe = toePairs;

  // 8. Multi-signal Foot & Frame-Crop Reliability Summary (honest warnings whenever pins are uncertain!)
  const footLowRatio = n > 0 ? Math.round((lowConf.toe.length / n) * 1000) / 1000 : 0;
  const legLowSet = new Set([...lowConf.knee, ...lowConf.ankle]);
  const legLowRatio = n > 0 ? Math.round((legLowSet.size / n) * 1000) / 1000 : 0;
  const footLenCv = observedFootLens.length >= 5
    ? Math.round((stdDev(observedFootLens) / Math.max(1, median(observedFootLens))) * 1000) / 1000
    : 0;
  const footJitterPct = rawJitterPcts.length
    ? Math.round(median(rawJitterPcts) * 10) / 10
    : 0;
  const croppedFeetRatio = n > 0 ? Math.round((croppedFeetFrames / n) * 1000) / 1000 : 0;
  const croppedUpperRatio = n > 0 ? Math.round((croppedUpperFrames / n) * 1000) / 1000 : 0;

  const croppedFeetWarning = croppedFeetRatio >= 0.15;
  const croppedUpperWarning = croppedUpperRatio >= 0.15;

  const footReasons = [];
  if (croppedFeetWarning) footReasons.push("feet near/outside frame edge");
  if (footLowRatio >= 0.18) footReasons.push(`${Math.round(footLowRatio * 100)}% low-confidence foot frames`);
  if (footLenCv >= 0.13) footReasons.push(`unstable shoe length (${Math.round(footLenCv * 100)}% variation)`);
  if (footJitterPct >= 8.5) footReasons.push(`high shoe jitter/blur (${footJitterPct}% of shin length)`);
  if (footRatioDistorted) footReasons.push("shoe proportions distorted by crank/blur");

  const footWarning =
    croppedFeetWarning ||
    footLowRatio >= 0.18 ||
    footLenCv >= 0.13 ||
    footJitterPct >= 8.5 ||
    footRatioDistorted;

  const footConfidence = footWarning
    ? "low"
    : (footLowRatio >= 0.08 || footLenCv >= 0.09 || footJitterPct >= 5.5)
      ? "medium"
      : "high";

  return {
    tracks,
    trackingQuality: {
      low_conf_frames: lowConf,
      foot_low_conf_ratio: footLowRatio,
      leg_low_conf_ratio: legLowRatio,
      foot_confidence: footConfidence,
      foot_reasons: footReasons,
      foot_len_cv: footLenCv,
      foot_jitter_pct: footJitterPct,
      cropped_feet_ratio: croppedFeetRatio,
      cropped_upper_ratio: croppedUpperRatio,
      cropped_feet_warning: croppedFeetWarning,
      cropped_upper_warning: croppedUpperWarning,
      swap_repairs: swapRepairs,
      arm_swap_repairs: armSwapRepairs,
      ik_recoveries: ikRecoveries,
      crank_circle: crankCircle,
      foot_warning: footWarning,
      leg_warning: legLowRatio >= 0.15,
    },
  };
}

export function buildProcessedTracks(
  frames,
  side,
  smoothing,
  fps,
  globalOffsets = {},
  keyframes = {},
  { width = 1280, height = 720 } = {}
) {
  const { tracks: baseTracks, trackingQuality } = trackAndStabilizeAll(
    frames,
    side,
    width,
    height,
    smoothing,
    fps
  );
  const correctedTracks = applyUserCorrections(baseTracks, globalOffsets, keyframes);
  return { baseTracks, correctedTracks, trackingQuality };
}
