export const JOINT_NAMES = [
  "wrist",
  "elbow",
  "shoulder",
  "hip",
  "knee",
  "ankle",
  "heel",
  "toe",
];

export const JOINT_LABELS = {
  wrist: "Wrist",
  elbow: "Elbow",
  shoulder: "Shoulder",
  hip: "Hip (Trochanter)",
  knee: "Knee",
  ankle: "Ankle",
  heel: "Heel",
  toe: "Toe (Ball of Foot)",
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function angleBetween(v1, v2) {
  const n1 = Math.hypot(v1[0], v1[1]);
  const n2 = Math.hypot(v2[0], v2[1]);
  if (n1 < 1e-6 || n2 < 1e-6) return null;
  const c = clamp((v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2), -1, 1);
  return (Math.acos(c) * 180) / Math.PI;
}

export function computeHorizonAngleDeg(p1, p2, width, height) {
  let x1 = p1.x * width, y1 = p1.y * height;
  let x2 = p2.x * width, y2 = p2.y * height;
  if (x2 < x1) {
    [x1, y1, x2, y2] = [x2, y2, x1, y1];
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

export function leveledBasis(side, horizonDeg) {
  const h = (horizonDeg * Math.PI) / 180;
  const ch = Math.cos(h);
  const sh = Math.sin(h);
  const uFwd = side === "left" ? [-ch, -sh] : [ch, sh];
  const uUp = [sh, -ch];
  return { uFwd, uUp };
}

export function computeFrameAngles(jointsNorm, width, height, side, horizonDeg = 0) {
  const px = {};
  for (const [k, pt] of Object.entries(jointsNorm)) {
    px[k] = [pt[0] * width, pt[1] * height];
  }
  const vec = (a, b) => (px[a] && px[b] ? [px[b][0] - px[a][0], px[b][1] - px[a][1]] : null);
  const { uFwd, uUp } = leveledBasis(side, horizonDeg);
  const uDown = [-uUp[0], -uUp[1]];

  const vShEl = vec("shoulder", "elbow");
  const vShHp = vec("shoulder", "hip");
  const shoulder = vShEl && vShHp ? angleBetween(vShEl, vShHp) : null;

  const vHpSh = vec("hip", "shoulder");
  let torso = null;
  if (vHpSh && Math.hypot(vHpSh[0], vHpSh[1]) > 1e-6) {
    const fwd = vHpSh[0] * uFwd[0] + vHpSh[1] * uFwd[1];
    const up = vHpSh[0] * uUp[0] + vHpSh[1] * uUp[1];
    torso = (Math.atan2(up, fwd) * 180) / Math.PI;
  }

  const vHpKn = vec("hip", "knee");
  const hip = vHpSh && vHpKn ? angleBetween(vHpSh, vHpKn) : null;

  const vKnHp = vec("knee", "hip");
  const vKnAn = vec("knee", "ankle");
  const knee = vKnHp && vKnAn ? angleBetween(vKnHp, vKnAn) : null;
  const knee_flexion = knee !== null ? 180 - knee : null;

  const vHlTo = vec("heel", "toe");
  let foot = null;
  if (vHlTo && Math.hypot(vHlTo[0], vHlTo[1]) > 1e-6) {
    const fwd = vHlTo[0] * uFwd[0] + vHlTo[1] * uFwd[1];
    const dn = vHlTo[0] * uDown[0] + vHlTo[1] * uDown[1];
    foot = (Math.atan2(dn, fwd) * 180) / Math.PI;
  }

  const vElSh = vec("elbow", "shoulder");
  const vElWr = vec("elbow", "wrist");
  const elbow = vElSh && vElWr ? angleBetween(vElSh, vElWr) : null;

  const vAnKn = vec("ankle", "knee");
  const vAnTo = vec("ankle", "toe");
  const ankle = vAnKn && vAnTo ? angleBetween(vAnKn, vAnTo) : null;

  return { shoulder, torso, hip, knee, knee_flexion, foot, elbow, ankle };
}

export function classifyZone(value, bounds) {
  if (value === null || value === undefined || !bounds) return "neutral";
  const [aLo, gLo, gHi, aHi] = bounds;
  if (value >= gLo && value <= gHi) return "green";
  if (value >= aLo && value <= aHi) return "amber";
  return "red";
}

/**
 * Exact client-side mirror of backend/smoothing.py apply_user_corrections()
 * so dragging a joint dot updates the preview at 60 FPS instantly.
 */
export function applyUserCorrections(baseTracks, globalOffsets, keyframes) {
  const out = {};
  for (const [joint, coords] of Object.entries(baseTracks)) {
    const n = coords.length;
    const arr = coords.map(([x, y]) => [x, y]);

    const off = globalOffsets?.[joint];
    if (off) {
      for (let i = 0; i < n; i++) {
        arr[i][0] += off.x;
        arr[i][1] += off.y;
      }
    }

    const pins = [...(keyframes?.[joint] || [])].sort((a, b) => a.frame - b.frame);
    if (pins.length > 0 && n > 0) {
      const pinFrames = pins.map((p) => clamp(p.frame, 0, n - 1));
      const pinRadii = pins.map((p) => Math.max(1, p.radius || 12));
      const pinDeltas = pins.map((p, idx) => [
        p.x - arr[pinFrames[idx]][0],
        p.y - arr[pinFrames[idx]][1],
      ]);

      const dx = new Float64Array(n);
      const dy = new Float64Array(n);

      // Before first pin
      const f0 = pinFrames[0], r0 = pinRadii[0], [dx0, dy0] = pinDeltas[0];
      for (let f = Math.max(0, f0 - r0); f < f0; f++) {
        const w = 0.5 * (1 + Math.cos((Math.PI * (f0 - f)) / r0));
        dx[f] = dx0 * w;
        dy[f] = dy0 * w;
      }

      // Between consecutive pins
      for (let i = 0; i < pins.length - 1; i++) {
        const fa = pinFrames[i], ra = pinRadii[i], [dxa, dya] = pinDeltas[i];
        const fb = pinFrames[i + 1], rb = pinRadii[i + 1], [dxb, dyb] = pinDeltas[i + 1];
        if (fa === fb) continue;
        const gap = fb - fa;
        if (gap <= ra + rb) {
          for (let f = fa; f < fb; f++) {
            const t = (f - fa) / gap;
            dx[f] = dxa * (1 - t) + dxb * t;
            dy[f] = dya * (1 - t) + dyb * t;
          }
        } else {
          for (let f = fa; f < Math.min(n, fa + ra + 1); f++) {
            const w = 0.5 * (1 + Math.cos((Math.PI * (f - fa)) / ra));
            dx[f] = dxa * w;
            dy[f] = dya * w;
          }
          for (let f = Math.max(0, fb - rb); f < fb; f++) {
            const w = 0.5 * (1 + Math.cos((Math.PI * (fb - f)) / rb));
            dx[f] = dxb * w;
            dy[f] = dyb * w;
          }
        }
      }

      // At & after last pin
      const fl = pinFrames[pinFrames.length - 1];
      const rl = pinRadii[pinRadii.length - 1];
      const [dxl, dyl] = pinDeltas[pinDeltas.length - 1];
      dx[fl] = dxl;
      dy[fl] = dyl;
      for (let f = fl + 1; f < Math.min(n, fl + rl + 1); f++) {
        const w = 0.5 * (1 + Math.cos((Math.PI * (f - fl)) / rl));
        dx[f] = dxl * w;
        dy[f] = dyl * w;
      }

      // Exact hit on pins
      for (let i = 0; i < pins.length; i++) {
        dx[pinFrames[i]] = pinDeltas[i][0];
        dy[pinFrames[i]] = pinDeltas[i][1];
      }

      for (let i = 0; i < n; i++) {
        arr[i][0] += dx[i];
        arr[i][1] += dy[i];
      }
    }

    out[joint] = arr;
  }
  return out;
}
