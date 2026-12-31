import {
  classifyZone,
  computeBackRoundnessPct,
  computeFrameAngles,
  computePedalSpindle,
  leveledBasis,
} from "./geometry.js";

export const FLEXIBILITY_OPTIONS = [
  { id: "low", label: "Low", hint: "More upright & open hip clearance" },
  { id: "average", label: "Average", hint: "Standard dynamic reference targets" },
  { id: "high", label: "High", hint: "Permits lower, more aero posture" },
];

export const PAIN_OPTIONS = [
  { id: "front_knee", label: "Front Knee" },
  { id: "back_knee", label: "Back of Knee" },
  { id: "lower_back_neck", label: "Lower Back / Neck" },
  { id: "hand_numbness", label: "Hand Numbness" },
  { id: "saddle_hip_rock", label: "Saddle / Hip Rock" },
];

export const MEDICAL_DISCLAIMER =
  "2D video guidance is for general fit refinement and is not medical advice. For persistent, sharp, or asymmetrical pain, consult a physical therapist or professional bike fitter.";

export const FIT_PRESETS = {
  road_endurance: {
    label: "Road Endurance",
    description: "Balanced comfort & efficiency for long rides",
    ranges: {
      bdc_knee: [133.0, 138.0, 148.0, 153.0],
      tdc_hip: [43.0, 48.0, 62.0, 68.0],
      torso: [37.0, 42.0, 52.0, 58.0],
      shoulder: [68.0, 75.0, 90.0, 96.0],
      elbow: [142.0, 150.0, 170.0, 176.0],
      bdc_foot: [-6.0, 0.0, 15.0, 22.0],
      hip_bounce: [0.0, 0.0, 3.0, 5.5],
      kops_offset: [-12.0, -6.0, 6.0, 12.0],
      back_roundness: [-3.0, 0.0, 8.0, 13.0],
    },
  },
  road_race: {
    label: "Road Race",
    description: "Lower, more aerodynamic racing position",
    ranges: {
      bdc_knee: [135.0, 140.0, 150.0, 154.0],
      tdc_hip: [38.0, 43.0, 55.0, 62.0],
      torso: [27.0, 32.0, 44.0, 50.0],
      shoulder: [73.0, 80.0, 95.0, 102.0],
      elbow: [138.0, 145.0, 168.0, 175.0],
      bdc_foot: [-5.0, 0.0, 18.0, 24.0],
      hip_bounce: [0.0, 0.0, 3.0, 5.5],
      kops_offset: [-12.0, -6.0, 6.0, 12.0],
      back_roundness: [-3.0, 0.0, 9.0, 14.0],
    },
  },
  gravel: {
    label: "Gravel / All-Road",
    description: "Upright control and joint compliance for rough terrain",
    ranges: {
      bdc_knee: [131.0, 136.0, 146.0, 151.0],
      tdc_hip: [45.0, 50.0, 65.0, 72.0],
      torso: [40.0, 45.0, 56.0, 62.0],
      shoulder: [66.0, 72.0, 88.0, 95.0],
      elbow: [138.0, 145.0, 168.0, 175.0],
      bdc_foot: [-8.0, -2.0, 14.0, 20.0],
      hip_bounce: [0.0, 0.0, 3.0, 5.5],
      kops_offset: [-12.0, -6.0, 6.0, 12.0],
      back_roundness: [-3.0, 0.0, 8.0, 13.0],
    },
  },
  tt_tri: {
    label: "TT / Triathlon",
    description: "Aero extensions with flat back and open hip angle",
    ranges: {
      bdc_knee: [135.0, 140.0, 150.0, 154.0],
      tdc_hip: [35.0, 40.0, 52.0, 58.0],
      torso: [8.0, 12.0, 28.0, 34.0],
      shoulder: [76.0, 82.0, 98.0, 104.0],
      elbow: [78.0, 85.0, 105.0, 114.0],
      bdc_foot: [-4.0, 0.0, 20.0, 26.0],
      hip_bounce: [0.0, 0.0, 3.0, 5.5],
      kops_offset: [-8.0, -2.0, 10.0, 16.0],
      back_roundness: [-3.0, 0.0, 11.0, 16.0],
    },
  },
};

const HIGH_VARIANCE_STD_DEG = 5.0;

export function getEffectivePresetRanges(preset = "road_endurance", flexibility = "average") {
  const base = (FIT_PRESETS[preset] || FIT_PRESETS.road_endurance).ranges;
  const ranges = {};
  for (const [k, bounds] of Object.entries(base)) {
    ranges[k] = [...bounds];
  }

  const shiftAll = (key, delta, minFloor = -90) => {
    ranges[key] = ranges[key].map((v) => Math.max(minFloor, Math.round((v + delta) * 10) / 10));
  };

  if (flexibility === "low") {
    shiftAll("torso", 4.0, 5);
    shiftAll("tdc_hip", 3.0, 25);
    shiftAll("shoulder", -3.0, 45);
    ranges.bdc_knee = [
      ranges.bdc_knee[0],
      ranges.bdc_knee[1],
      ranges.bdc_knee[2] - 2.0,
      ranges.bdc_knee[3] - 2.0,
    ];
  } else if (flexibility === "high") {
    shiftAll("torso", -3.0, 5);
    shiftAll("tdc_hip", -2.0, 25);
    shiftAll("shoulder", 2.0, 45);
    ranges.bdc_knee = [
      ranges.bdc_knee[0],
      ranges.bdc_knee[1],
      ranges.bdc_knee[2] + 1.0,
      ranges.bdc_knee[3] + 1.0,
    ];
  }

  return ranges;
}

function median(vals) {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function summaryStats(vals, { checkVariance = false, strokeCount = 1 } = {}) {
  if (!vals.length) return { mean: null, std: null, min: null, max: null, high_variance: false };
  let sum = 0, mn = Infinity, mx = -Infinity;
  for (const v of vals) {
    sum += v;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  const mean = sum / vals.length;
  let sq = 0;
  for (const v of vals) sq += (v - mean) * (v - mean);
  const std = Math.sqrt(sq / vals.length);
  const r1 = (x) => Math.round(x * 10) / 10;
  const rStd = r1(std);
  return {
    mean: r1(mean),
    std: rStd,
    min: r1(mn),
    max: r1(mx),
    high_variance: Boolean(checkVariance && strokeCount >= 2 && rStd > HIGH_VARIANCE_STD_DEG),
  };
}

/**
 * Pure-JS equivalent of scipy.signal.find_peaks(arr, distance, prominence).
 */
export function findPeaks(arr, { distance = 1, prominence = 0 } = {}) {
  const n = arr.length;
  if (n < 3) return [];

  const candidates = [];
  let i = 1;
  while (i < n - 1) {
    if (arr[i - 1] < arr[i]) {
      let ahead = i + 1;
      while (ahead < n - 1 && arr[ahead] === arr[i]) ahead++;
      if (arr[ahead] < arr[i]) {
        candidates.push(Math.floor((i + ahead - 1) / 2));
      }
      i = ahead;
    } else {
      i++;
    }
  }

  const promFiltered = [];
  for (const p of candidates) {
    const val = arr[p];
    let leftMin = val;
    for (let l = p - 1; l >= 0; l--) {
      if (arr[l] < leftMin) leftMin = arr[l];
      if (arr[l] > val) break;
    }
    let rightMin = val;
    for (let r = p + 1; r < n; r++) {
      if (arr[r] < rightMin) rightMin = arr[r];
      if (arr[r] > val) break;
    }
    if (val - Math.max(leftMin, rightMin) >= prominence) {
      promFiltered.push(p);
    }
  }

  if (distance <= 1 || promFiltered.length <= 1) return promFiltered;
  const byHeight = [...promFiltered].sort((a, b) => arr[b] - arr[a]);
  const kept = [];
  for (const p of byHeight) {
    if (kept.every((k) => Math.abs(k - p) >= distance)) {
      kept.push(p);
    }
  }
  return kept.sort((a, b) => a - b);
}

const PAIN_LABEL_MAP = Object.fromEntries(PAIN_OPTIONS.map((p) => [p.id, p.label]));

function severityRank(status) {
  if (status === "red") return 2;
  if (status === "amber") return 1;
  return 0;
}

function generateRankedCues(metrics, ranges, riderProfile = {}) {
  const painSet = new Set(riderProfile?.pain_areas || []);
  const cues = [];

  const matchedPainLabels = (relevantIds) =>
    relevantIds.filter((id) => painSet.has(id)).map((id) => PAIN_LABEL_MAP[id]);

  // Priority 1: Saddle Height (combines BDC Knee + Hip Bounce)
  {
    const knee = metrics.bdc_knee;
    const bounce = metrics.hip_bounce;
    const [, gLo, gHi] = ranges.bdc_knee;
    const kneeZone = classifyZone(knee, ranges.bdc_knee);
    const bounceZone = classifyZone(bounce, ranges.hip_bounce);

    let status = kneeZone;
    if (severityRank(bounceZone) > severityRank(status)) status = bounceZone;

    let message = "Saddle height puts your BDC knee extension and pelvic stability right in the sweet spot.";
    const painTriggerIds = [];

    if (bounce !== null && bounce > 5.5) {
      painTriggerIds.push("saddle_hip_rock", "back_knee");
      if (knee !== null && knee < gLo) {
        message = `Noticeable hip rocking (${bounce.toFixed(1)}% bounce) even with a tighter BDC knee (${knee.toFixed(1)}°) — check pelvic stability and avoid raising saddle aggressively.`;
      } else {
        message = `Hip rocking detected (${bounce.toFixed(1)}% vertical bounce) with ${knee != null ? knee.toFixed(1) + "°" : "--"} BDC knee — strongly suggests saddle is too high; try lowering 5–10 mm.`;
      }
    } else if (knee !== null && knee > gHi) {
      painTriggerIds.push("back_knee", "saddle_hip_rock");
      message =
        bounce !== null && bounce > 3.0
          ? `Leg is over-extended at BDC (${knee.toFixed(1)}°) with mild hip bounce (${bounce.toFixed(1)}%) — lower saddle 5–10 mm to reduce hamstring strain and hip rocking.`
          : `Leg is very extended at BDC (${knee.toFixed(1)}°) — consider lowering saddle 5–10 mm to protect hamstrings and prevent hip rocking.`;
    } else if (knee !== null && knee < gLo) {
      painTriggerIds.push("front_knee");
      message = `Knee angle at BDC (${knee.toFixed(1)}°) is tighter than target (${gLo.toFixed(0)}–${gHi.toFixed(0)}°) — consider raising saddle 5–10 mm (watch hip stability as you go up).`;
    } else if (bounce !== null && bounce > 3.0) {
      painTriggerIds.push("saddle_hip_rock");
      message = `BDC knee (${knee != null ? knee.toFixed(1) + "°" : "--"}) is in range, but mild hip bounce (${bounce.toFixed(1)}%) is present — test lowering saddle 3–5 mm or check core engagement.`;
    } else {
      // Even when green, surface helpful context if user reported knee or saddle pain
      if (painSet.has("front_knee")) {
        painTriggerIds.push("front_knee");
        message = "BDC knee is within standard range, but with front-knee pain consider testing +3–5 mm saddle height or shifting saddle slightly back.";
      } else if (painSet.has("back_knee") || painSet.has("saddle_hip_rock")) {
        painTriggerIds.push("back_knee", "saddle_hip_rock");
        message = "BDC knee is within range, but with back-of-knee/saddle discomfort try lowering saddle 3–5 mm to ease tension.";
      }
    }

    const pLabels = matchedPainLabels(painTriggerIds);
    cues.push({
      id: "saddle_height",
      priority: 1,
      stepLabel: "#1 Saddle Height",
      metric: "Saddle Height (BDC Knee & Hip Stability)",
      status,
      painMatch: pLabels.length > 0,
      painLabels: pLabels,
      message,
    });
  }

  // Priority 2: Saddle Fore/Aft (3 o'clock KOPS)
  if (metrics.kops_offset !== null && metrics.kops_offset !== undefined) {
    const val = metrics.kops_offset;
    const [, gLo, gHi] = ranges.kops_offset;
    const status = classifyZone(val, ranges.kops_offset);
    let message = "Knee tracks cleanly over the ball of the foot at 3 o'clock (balanced fore/aft weight distribution).";
    const triggerIds = [];

    if (val > gHi) {
      triggerIds.push("front_knee", "hand_numbness");
      message = `Knee sits ahead of the ball of the foot at 3 o'clock (+${val.toFixed(1)}%) — consider sliding saddle 5–10 mm back to reduce front-knee load and weight on hands.`;
    } else if (val < gLo) {
      triggerIds.push("lower_back_neck");
      message = `Knee sits behind the ball of the foot at 3 o'clock (${val.toFixed(1)}%) — consider sliding saddle 5–10 mm forward if reach feels stretched or hip angle feels closed.`;
    } else if (painSet.has("front_knee")) {
      triggerIds.push("front_knee");
      message = "3 o'clock KOPS is balanced; if front-knee pressure persists, a subtle 3–5 mm rearward saddle shift can unload the patella.";
    }

    const pLabels = matchedPainLabels(triggerIds);
    cues.push({
      id: "saddle_fore_aft",
      priority: 2,
      stepLabel: "#2 Saddle Fore/Aft",
      metric: "Saddle Fore/Aft (3 o'clock KOPS)",
      status,
      painMatch: pLabels.length > 0,
      painLabels: pLabels,
      message,
    });
  }

  // Priority 3: Cockpit Reach & Drop (Torso, TDC Hip, Shoulder, Elbow)
  {
    const addCockpitCue = (id, metric, val, key, lowMsg, highMsg, okMsg, lowPains, highPains) => {
      if (val === null || val === undefined) return;
      const [, gLo, gHi] = ranges[key];
      const status = classifyZone(val, ranges[key]);
      let message = okMsg;
      let triggerIds = [];
      if (val < gLo) {
        message = lowMsg;
        triggerIds = lowPains;
      } else if (val > gHi) {
        message = highMsg;
        triggerIds = highPains;
      } else {
        const union = [...new Set([...lowPains, ...highPains])];
        if (union.some((p) => painSet.has(p))) triggerIds = union;
      }
      const pLabels = matchedPainLabels(triggerIds);
      cues.push({
        id,
        priority: 3,
        stepLabel: "#3 Cockpit & Posture",
        metric,
        status,
        painMatch: pLabels.length > 0,
        painLabels: pLabels,
        message,
      });
    };

    addCockpitCue(
      "tdc_hip",
      "Closed Hip Angle (TDC)",
      metrics.tdc_hip,
      "tdc_hip",
      "Hip angle is tight at the top of the stroke — consider raising handlebars, moving saddle slightly forward, or using shorter cranks.",
      "Hip angle is very open at TDC — comfortable, with room for a slightly lower front end if desired.",
      "Healthy hip clearance at the top of the pedal stroke.",
      ["lower_back_neck", "front_knee"],
      []
    );
    addCockpitCue(
      "torso",
      "Torso Angle (Bar Drop)",
      metrics.torso,
      "torso",
      "Torso is more aggressive/low than your flexibility-adjusted target — add stem spacers or shorten reach if neck/lower back fatigues.",
      "Torso is more upright than target — comfortable, or lower stem slightly for better aerodynamics.",
      "Torso pitch matches your riding style and flexibility well.",
      ["lower_back_neck", "hand_numbness"],
      []
    );
    addCockpitCue(
      "shoulder",
      "Reach (Shoulder Angle)",
      metrics.shoulder,
      "shoulder",
      "Shoulder angle is compact — reach may feel cramped; consider a slightly longer stem after saddle position is set.",
      "Shoulder angle is stretched out — consider a 10–20 mm shorter stem or higher bars to take pressure off hands and neck.",
      "Cockpit reach keeps your shoulder angle well-supported.",
      [],
      ["hand_numbness", "lower_back_neck"]
    );
    addCockpitCue(
      "elbow",
      "Elbow Bend",
      metrics.elbow,
      "elbow",
      "Elbows are quite bent — check if cockpit reach is short or bars are low.",
      "Arms are nearly locked straight — soften elbows slightly or shorten reach to absorb vibration and relieve hand numbness.",
      "Relaxed elbow bend for shock absorption and control.",
      [],
      ["hand_numbness", "lower_back_neck"]
    );
    addCockpitCue(
      "back_roundness",
      "Back Posture (Spine Contour)",
      metrics.back_roundness,
      "back_roundness",
      "Noticeable lower-back sway/hollowing — engage core gently and check saddle tilt.",
      "Noticeable back rounding across the stroke — often linked to long reach, low bars, or tight hamstrings; consider shorter reach, higher bars, or gentle forward pelvic rotation.",
      "Neutral, well-supported spine contour across the pedal stroke.",
      ["lower_back_neck"],
      ["lower_back_neck", "hand_numbness"]
    );
  }

  // Priority 4: Foot Pitch & Pedaling
  if (metrics.bdc_foot !== null && metrics.bdc_foot !== undefined) {
    const val = metrics.bdc_foot;
    const [, gLo, gHi] = ranges.bdc_foot;
    const status = classifyZone(val, ranges.bdc_foot);
    let message = "Foot pitch is controlled and stable at the bottom of the stroke.";
    const triggerIds = [];
    if (val < gLo) {
      triggerIds.push("back_knee");
      message = "Heel is dropping below the pedal spindle at BDC — check cleat fore/aft position or slightly lower saddle.";
    } else if (val > gHi) {
      triggerIds.push("back_knee", "saddle_hip_rock");
      message = "Noticeable toe-pointing at BDC — often a sign the saddle is slightly too high or cleats are far forward.";
    }
    const pLabels = matchedPainLabels(triggerIds);
    cues.push({
      id: "bdc_foot",
      priority: 4,
      stepLabel: "#4 Foot & Cleat",
      metric: "Foot Pitch (BDC)",
      status,
      painMatch: pLabels.length > 0,
      painLabels: pLabels,
      message,
    });
  }

  // Sort: pain-matched issues first, then non-green issues by priority (1 -> 4) & severity, then green confirmations by priority
  cues.sort((a, b) => {
    const aAction = a.status !== "green" ? 1 : 0;
    const bAction = b.status !== "green" ? 1 : 0;
    const aPainBoost = a.painMatch && aAction ? 2 : (a.painMatch ? 1 : 0);
    const bPainBoost = b.painMatch && bAction ? 2 : (b.painMatch ? 1 : 0);
    if (aPainBoost !== bPainBoost) return bPainBoost - aPainBoost;
    if (aAction !== bAction) return bAction - aAction;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return severityRank(b.status) - severityRank(a.status);
  });

  return cues;
}

export function computeSessionAnalytics({
  correctedTracks,
  width,
  height,
  fps,
  side,
  horizonDeg = 0,
  trimStart = 0,
  trimEnd = 0,
  preset = "road_endurance",
  riderProfile = { flexibility: "average", pain_areas: [] },
  backContours = null,
}) {
  const flexibility = riderProfile?.flexibility || "average";
  const painAreas = Array.isArray(riderProfile?.pain_areas) ? riderProfile.pain_areas : [];
  const presetRanges = getEffectivePresetRanges(preset, flexibility);

  const firstTrack = Object.values(correctedTracks || {})[0];
  const n = firstTrack ? firstTrack.length : 0;

  if (n === 0) {
    return {
      frames: [],
      bdc_frames: [],
      tdc_frames: [],
      three_oclock_frames: [],
      best_bdc_frame: 0,
      best_tdc_frame: 0,
      best_three_oclock_frame: 0,
      ankle_orbit: [],
      cadence_rpm: null,
      stroke_count: 0,
      summary: {},
      zones: {},
      cues: [],
      high_variance_metrics: [],
      show_medical_disclaimer: painAreas.length > 0,
      medical_disclaimer: MEDICAL_DISCLAIMER,
      preset,
      flexibility,
      preset_ranges: presetRanges,
    };
  }

  const t0 = Math.max(0, Math.min(n - 1, trimStart));
  const t1 = Math.max(t0, Math.min(n - 1, trimEnd > 0 ? trimEnd : n - 1));
  const { uFwd, uUp } = leveledBasis(side, horizonDeg);

  // Compute median femur length in pixel space for camera-distance-invariant normalization
  const femurLengths = [];
  const hipArr = correctedTracks.hip;
  const kneeArr = correctedTracks.knee;
  const ankleArr = correctedTracks.ankle;
  const heelArr = correctedTracks.heel;
  const toeArr = correctedTracks.toe;
  if (hipArr && kneeArr) {
    for (let i = t0; i <= t1; i++) {
      const fl = Math.hypot((kneeArr[i][0] - hipArr[i][0]) * width, (kneeArr[i][1] - hipArr[i][1]) * height);
      if (fl > 5) femurLengths.push(fl);
    }
  }
  const medianFemurPx = femurLengths.length ? median(femurLengths) : Math.max(100, height * 0.25);

  const frameAngles = new Array(n);
  const jointKeys = Object.keys(correctedTracks);
  for (let i = 0; i < n; i++) {
    const jointsI = {};
    for (const j of jointKeys) jointsI[j] = correctedTracks[j][i];
    const ang = computeFrameAngles(jointsI, width, height, side, horizonDeg);
    ang.frame = i;
    ang.timestamp = fps > 0 ? Math.round((i / fps) * 1000) / 1000 : 0;

    // Per-frame KOPS horizontal offset using 0.72 ball-of-foot pedal spindle (% of femur length)
    if (kneeArr && toeArr) {
      const spindle = computePedalSpindle(heelArr ? heelArr[i] : null, toeArr[i]);
      const dx = (kneeArr[i][0] - spindle[0]) * width;
      const dy = (kneeArr[i][1] - spindle[1]) * height;
      const fwdPx = dx * uFwd[0] + dy * uFwd[1];
      ang.kops_offset = Math.round((fwdPx / medianFemurPx) * 1000) / 10;
    } else {
      ang.kops_offset = null;
    }

    // Per-frame dorsal spine arch % from MediaPipe segmentation back contour (when present)
    const contour = Array.isArray(backContours) ? backContours[i] : null;
    ang.back_roundness = contour ? computeBackRoundnessPct(contour, width, height) : null;
    frameAngles[i] = ang;
  }

  // BDC / TDC peak detection inside trimmed window
  const segLen = t1 - t0 + 1;
  const kneeSeg = new Float64Array(segLen);
  const validIdx = [];
  for (let k = 0; k < segLen; k++) {
    const val = frameAngles[t0 + k].knee;
    if (val !== null && val !== undefined) {
      kneeSeg[k] = val;
      validIdx.push(k);
    } else {
      kneeSeg[k] = NaN;
    }
  }

  let bdcFrames = [];
  let tdcFrames = [];

  if (segLen >= 5 && validIdx.length >= 5) {
    const filled = new Float64Array(segLen);
    let vi = 0;
    for (let k = 0; k < segLen; k++) {
      if (!Number.isNaN(kneeSeg[k])) {
        filled[k] = kneeSeg[k];
      } else if (k <= validIdx[0]) {
        filled[k] = kneeSeg[validIdx[0]];
      } else if (k >= validIdx[validIdx.length - 1]) {
        filled[k] = kneeSeg[validIdx[validIdx.length - 1]];
      } else {
        while (vi + 1 < validIdx.length && validIdx[vi + 1] < k) vi++;
        const a = validIdx[vi], b = validIdx[vi + 1];
        const t = (k - a) / (b - a);
        filled[k] = kneeSeg[a] * (1 - t) + kneeSeg[b] * t;
      }
    }

    let mn = Infinity, mx = -Infinity;
    for (let k = 0; k < segLen; k++) {
      if (filled[k] < mn) mn = filled[k];
      if (filled[k] > mx) mx = filled[k];
    }
    const minDist = Math.max(3, Math.round(0.38 * fps));
    const prom = Math.max(8.0, (mx - mn) * 0.22);

    const negFilled = new Float64Array(segLen);
    for (let k = 0; k < segLen; k++) negFilled[k] = -filled[k];

    bdcFrames = findPeaks(filled, { distance: minDist, prominence: prom }).map((p) => t0 + p);
    tdcFrames = findPeaks(negFilled, { distance: minDist, prominence: prom }).map((p) => t0 + p);

    if (!bdcFrames.length) {
      let bestK = 0;
      for (let k = 1; k < segLen; k++) if (filled[k] > filled[bestK]) bestK = k;
      bdcFrames = [t0 + bestK];
    }
    if (!tdcFrames.length) {
      let bestK = 0;
      for (let k = 1; k < segLen; k++) if (filled[k] < filled[bestK]) bestK = k;
      tdcFrames = [t0 + bestK];
    }
  } else {
    bdcFrames = [t0];
    tdcFrames = [t0];
  }

  // 3 o'clock detection: max forward ankle projection on each downstroke (between TDC and next BDC)
  const threeOclockFrames = [];
  const ankleFwdAt = (i) => {
    const pt = ankleArr ? ankleArr[i] : (toeArr ? toeArr[i] : null);
    if (!pt) return -Infinity;
    return pt[0] * width * uFwd[0] + pt[1] * height * uFwd[1];
  };

  if (ankleArr || toeArr) {
    const maxDownstrokeGap = Math.max(6, Math.round(fps * 1.5));
    for (const tf of tdcFrames) {
      const nextBdc = bdcFrames.find((bf) => bf > tf && bf - tf <= maxDownstrokeGap);
      if (nextBdc != null && nextBdc - tf >= 2) {
        let bestF = tf;
        let bestProj = -Infinity;
        for (let f = tf; f <= nextBdc; f++) {
          const p = ankleFwdAt(f);
          if (p > bestProj) {
            bestProj = p;
            bestF = f;
          }
        }
        threeOclockFrames.push(bestF);
      }
    }
    // Fallback if no TDC -> BDC pair found in a very short clip
    if (!threeOclockFrames.length) {
      let bestF = t0;
      let bestProj = -Infinity;
      for (let f = t0; f <= t1; f++) {
        const p = ankleFwdAt(f);
        if (p > bestProj) {
          bestProj = p;
          bestF = f;
        }
      }
      threeOclockFrames.push(bestF);
    }
  } else {
    threeOclockFrames.push(t0);
  }

  // Cadence estimation from median BDC-to-BDC period
  let cadenceRpm = null;
  if (bdcFrames.length >= 2 && fps > 0) {
    const diffs = [];
    for (let i = 1; i < bdcFrames.length; i++) diffs.push(bdcFrames[i] - bdcFrames[i - 1]);
    const medF = median(diffs);
    if (medF > 0) cadenceRpm = Math.round(((60.0 * fps) / medF) * 10) / 10;
  }

  // Hip vertical bounce (% of femur length per pedal revolution)
  const hipBounceVals = [];
  if (hipArr) {
    const hipUpAt = (i) => hipArr[i][0] * width * uUp[0] + hipArr[i][1] * height * uUp[1];
    const measureWindow = (a, b) => {
      let mn = Infinity, mx = -Infinity;
      for (let f = a; f <= b; f++) {
        const v = hipUpAt(f);
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (Number.isFinite(mn) && Number.isFinite(mx)) {
        hipBounceVals.push(((mx - mn) / medianFemurPx) * 100.0);
      }
    };
    if (bdcFrames.length >= 2) {
      for (let k = 0; k < bdcFrames.length - 1; k++) {
        measureWindow(bdcFrames[k], bdcFrames[k + 1]);
      }
    } else {
      measureWindow(t0, t1);
    }
  }

  // Representative ankle orbit trail (1 clean full revolution near the middle of the clip)
  const ankleOrbit = [];
  if (ankleArr) {
    let orbStart = t0;
    let orbEnd = t1;
    if (bdcFrames.length >= 2) {
      const midIdx = Math.floor((bdcFrames.length - 1) / 2);
      orbStart = bdcFrames[midIdx];
      orbEnd = bdcFrames[midIdx + 1];
    }
    for (let f = orbStart; f <= orbEnd; f++) {
      ankleOrbit.push([ankleArr[f][0], ankleArr[f][1]]);
    }
  }

  const collect = (indices, key) => {
    const out = [];
    for (const idx of indices) {
      const v = frameAngles[idx]?.[key];
      if (v !== null && v !== undefined) out.push(v);
    }
    return out;
  };
  const trimIndices = [];
  for (let i = t0; i <= t1; i++) trimIndices.push(i);

  const strokeCount = bdcFrames.length;
  const bdcKneeVals = collect(bdcFrames, "knee");
  const tdcHipVals = collect(tdcFrames, "hip");
  const kopsVals = collect(threeOclockFrames, "kops_offset");

  const summary = {
    bdc_knee: summaryStats(bdcKneeVals, { checkVariance: true, strokeCount }),
    bdc_knee_flexion: summaryStats(collect(bdcFrames, "knee_flexion"), { checkVariance: true, strokeCount }),
    tdc_knee: summaryStats(collect(tdcFrames, "knee"), { checkVariance: true, strokeCount }),
    bdc_hip: summaryStats(collect(bdcFrames, "hip"), { checkVariance: true, strokeCount }),
    tdc_hip: summaryStats(tdcHipVals, { checkVariance: true, strokeCount }),
    bdc_foot: summaryStats(collect(bdcFrames, "foot"), { checkVariance: true, strokeCount }),
    bdc_ankle: summaryStats(collect(bdcFrames, "ankle"), { checkVariance: true, strokeCount }),
    torso: summaryStats(collect(trimIndices, "torso"), { checkVariance: true, strokeCount }),
    shoulder: summaryStats(collect(trimIndices, "shoulder"), { checkVariance: true, strokeCount }),
    elbow: summaryStats(collect(trimIndices, "elbow"), { checkVariance: true, strokeCount }),
    hip_bounce: summaryStats(hipBounceVals, { checkVariance: false, strokeCount }),
    kops_offset: summaryStats(kopsVals, { checkVariance: false, strokeCount }),
    back_roundness: summaryStats(collect(trimIndices, "back_roundness"), { checkVariance: false, strokeCount }),
  };

  const highVarianceMetrics = Object.entries(summary)
    .filter(([, st]) => st.high_variance)
    .map(([k]) => k);

  let bestBdcFrame = bdcFrames[0];
  if (bdcKneeVals.length) {
    const med = median(bdcKneeVals);
    bestBdcFrame = bdcFrames.reduce((best, f) =>
      Math.abs((frameAngles[f].knee ?? med) - med) < Math.abs((frameAngles[best].knee ?? med) - med) ? f : best
    , bdcFrames[0]);
  }

  let bestTdcFrame = tdcFrames[0];
  if (tdcHipVals.length) {
    const med = median(tdcHipVals);
    bestTdcFrame = tdcFrames.reduce((best, f) =>
      Math.abs((frameAngles[f].hip ?? med) - med) < Math.abs((frameAngles[best].hip ?? med) - med) ? f : best
    , tdcFrames[0]);
  }

  let bestThreeOclockFrame = threeOclockFrames[0];
  if (kopsVals.length) {
    const med = median(kopsVals);
    bestThreeOclockFrame = threeOclockFrames.reduce((best, f) =>
      Math.abs((frameAngles[f].kops_offset ?? med) - med) < Math.abs((frameAngles[best].kops_offset ?? med) - med) ? f : best
    , threeOclockFrames[0]);
  }

  const headline = {
    bdc_knee: summary.bdc_knee.mean,
    tdc_hip: summary.tdc_hip.mean,
    torso: summary.torso.mean,
    shoulder: summary.shoulder.mean,
    elbow: summary.elbow.mean,
    bdc_foot: summary.bdc_foot.mean,
    hip_bounce: summary.hip_bounce.mean,
    kops_offset: summary.kops_offset.mean,
    back_roundness: summary.back_roundness.mean,
  };

  const zones = {};
  for (const [k, bounds] of Object.entries(presetRanges)) {
    zones[k] = classifyZone(headline[k], bounds);
  }
  const cues = generateRankedCues(headline, presetRanges, { flexibility, pain_areas: painAreas });

  return {
    frames: frameAngles,
    bdc_frames: bdcFrames,
    tdc_frames: tdcFrames,
    three_oclock_frames: threeOclockFrames,
    best_bdc_frame: bestBdcFrame,
    best_tdc_frame: bestTdcFrame,
    best_three_oclock_frame: bestThreeOclockFrame,
    ankle_orbit: ankleOrbit,
    cadence_rpm: cadenceRpm,
    stroke_count: strokeCount,
    summary,
    zones,
    cues,
    high_variance_metrics: highVarianceMetrics,
    show_medical_disclaimer: painAreas.length > 0,
    medical_disclaimer: MEDICAL_DISCLAIMER,
    preset,
    flexibility,
    preset_ranges: presetRanges,
  };
}

export function compareSessionAnalytics(beforeObj, afterObj) {
  const metrics = [
    ["bdc_knee", "BDC Knee (Ext)", "°"],
    ["bdc_knee_flexion", "BDC Knee (Flex)", "°"],
    ["tdc_hip", "TDC Hip (Closed)", "°"],
    ["bdc_hip", "BDC Hip (Open)", "°"],
    ["torso", "Torso Angle", "°"],
    ["shoulder", "Shoulder Angle", "°"],
    ["elbow", "Elbow Angle", "°"],
    ["bdc_foot", "BDC Foot Pitch", "°"],
    ["bdc_ankle", "BDC Ankle Angle", "°"],
    ["hip_bounce", "Hip Bounce", "%"],
    ["kops_offset", "3 o'clock KOPS", "%"],
    ["back_roundness", "Back Arch", "%"],
  ];
  const sa = beforeObj.analytics.summary;
  const sb = afterObj.analytics.summary;
  const rows = metrics.map(([key, label, unit]) => {
    const va = sa[key]?.mean ?? null;
    const vb = sb[key]?.mean ?? null;
    const delta = va !== null && vb !== null ? Math.round((vb - va) * 10) / 10 : null;
    return { key, label, unit, before: va, after: vb, delta };
  });
  return {
    before: {
      session_id: beforeObj.state.session_id,
      name: beforeObj.state.name,
      cadence_rpm: beforeObj.analytics.cadence_rpm,
    },
    after: {
      session_id: afterObj.state.session_id,
      name: afterObj.state.name,
      cadence_rpm: afterObj.analytics.cadence_rpm,
    },
    rows,
  };
}
