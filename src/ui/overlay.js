import {
  classifyZone,
  computeBackRoundnessPct,
  computeFrameAngles,
  computePedalSpindle,
  leveledBasis,
} from "../engine/geometry.js";

const NEON_GREEN = "rgba(74, 238, 74, 0.96)";
const NEON_GREEN_SOFT = "rgba(74, 238, 74, 0.65)";
const CYAN = "rgba(56, 189, 248, 0.92)";
const CYAN_SOFT = "rgba(56, 189, 248, 0.45)";
const WHITE_TEXT = "#ffffff";
const ZONE_HEX = {
  green: "#4aee4a",
  amber: "#fbbf24",
  red: "#f87171",
  neutral: NEON_GREEN,
};

const SEGMENTS = [
  ["wrist", "elbow"],
  ["elbow", "shoulder"],
  ["shoulder", "hip"],
  ["hip", "knee"],
  ["knee", "ankle"],
  ["ankle", "heel"],
  ["heel", "toe"],
];

function shortestArc(a1, a2) {
  let diff = ((a2 - a1 + Math.PI) % (2 * Math.PI)) - Math.PI;
  if (diff < -Math.PI) diff += 2 * Math.PI;
  return [a1, diff];
}

function drawDashedArc(ctx, cx, cy, r, a1, a2, color, lineWidth, dash, gap) {
  const [start, sweep] = shortestArc(a1, a2);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([dash, gap]);
  ctx.beginPath();
  ctx.arc(cx, cy, r, start, start + sweep, sweep < 0);
  ctx.stroke();
  ctx.restore();
  return start + 0.5 * sweep;
}

function drawDashedLine(ctx, p1, p2, color, lineWidth, dash, gap) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([dash, gap]);
  ctx.beginPath();
  ctx.moveTo(p1[0], p1[1]);
  ctx.lineTo(p2[0], p2[1]);
  ctx.stroke();
  ctx.restore();
}

function drawLabel(ctx, x, y, text, fontSize, color = WHITE_TEXT) {
  ctx.save();
  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
  ctx.shadowBlur = 4;
  ctx.lineWidth = Math.max(2, fontSize * 0.14);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function hitTestJoint(jointsNorm, canvasX, canvasY, width, height, { isTouch = false } = {}) {
  const baseThresh = Math.max(16, Math.min(width, height) * 0.036);
  const thresh = isTouch ? Math.max(30, baseThresh * 1.65) : baseThresh;
  let best = null;
  let bestDist = thresh;
  for (const [joint, pt] of Object.entries(jointsNorm)) {
    const dx = pt[0] * width - canvasX;
    const dy = pt[1] * height - canvasY;
    const d = Math.hypot(dx, dy);
    if (d < bestDist) {
      bestDist = d;
      best = joint;
    }
  }
  return best;
}

export function drawOverlay(ctx, opts) {
  const {
    width,
    height,
    jointsNorm,
    side,
    horizon,
    display,
    presetRanges,
    phaseBadge,
    timestampSec,
    hoveredJoint,
    draggingJoint,
    pinnedJointsOnFrame,
    lowConfJointsOnFrame,
    horizonDraft,
    editMode,
    ankleOrbit,
    backContour,
    touchAnchor,
  } = opts;

  ctx.clearRect(0, 0, width, height);
  if (!jointsNorm || Object.keys(jointsNorm).length === 0) return null;

  const scale = Math.min(width, height) / 720;
  const lineW = Math.max(2, 2.4 * scale);
  const arcW = Math.max(1.8, 2.0 * scale);
  const jointR = Math.max(5.5, 8.5 * scale);
  const fontSize = Math.max(13, Math.round(23 * scale));
  const smallFontSize = Math.max(11, Math.round(16 * scale));
  const dash = Math.max(4, 5.5 * scale);
  const gap = Math.max(3.5, 4.5 * scale);

  const horizonDeg = horizon?.angle_deg || 0;
  const angles = computeFrameAngles(jointsNorm, width, height, side, horizonDeg);
  const px = {};
  for (const [k, pt] of Object.entries(jointsNorm)) {
    px[k] = [pt[0] * width, pt[1] * height];
  }

  const metricColor = (presetKey, val) => {
    if (!display.color_by_fit_zone || !presetRanges || !presetRanges[presetKey]) {
      return NEON_GREEN;
    }
    return ZONE_HEX[classifyZone(val, presetRanges[presetKey])] || NEON_GREEN;
  };

  // 0. Optional Ankle Orbit Trail (drawn softly beneath the skeleton)
  if (display.show_orbit && Array.isArray(ankleOrbit) && ankleOrbit.length >= 3) {
    ctx.save();
    ctx.strokeStyle = CYAN_SOFT;
    ctx.lineWidth = Math.max(1.8, 2.2 * scale);
    ctx.lineJoin = "round";
    ctx.beginPath();
    ankleOrbit.forEach(([ox, oy], idx) => {
      const x = ox * width;
      const y = oy * height;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  // 0b. Optional Dorsal Back Contour (from MediaPipe person segmentation mask)
  if (display.show_back_contour && Array.isArray(backContour) && backContour.length >= 5) {
    const archPct = computeBackRoundnessPct(backContour, width, height);
    const bZone = presetRanges?.back_roundness ? classifyZone(archPct, presetRanges.back_roundness) : "neutral";
    const spineCol = ZONE_HEX[bZone] || NEON_GREEN;

    ctx.save();
    ctx.strokeStyle = spineCol;
    ctx.lineWidth = Math.max(2.6, 3.2 * scale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    backContour.forEach(([bx, by], idx) => {
      const x = bx * width;
      const y = by * height;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Subtle dots at lumbar/thoracic endpoints
    for (const endPt of [backContour[0], backContour[backContour.length - 1]]) {
      ctx.fillStyle = spineCol;
      ctx.beginPath();
      ctx.arc(endPt[0] * width, endPt[1] * height, Math.max(3, 3.8 * scale), 0, 2 * Math.PI);
      ctx.fill();
    }

    if (archPct !== null) {
      const midPt = backContour[Math.floor(backContour.length / 2)];
      const tag =
        bZone === "green"
          ? `Back ${archPct.toFixed(1)}% · Neutral`
          : bZone === "amber"
            ? `Back ${archPct.toFixed(1)}% · Mild Round`
            : `Back ${archPct.toFixed(1)}% · Rounded`;
      drawLabel(
        ctx,
        midPt[0] * width,
        Math.max(18 * scale, midPt[1] * height - 18 * scale),
        tag,
        Math.max(11, Math.round(14 * scale)),
        spineCol
      );
    }
    ctx.restore();
  }

  // 1. Skeleton lines
  ctx.save();
  ctx.strokeStyle = NEON_GREEN;
  ctx.lineWidth = lineW;
  ctx.lineCap = "round";
  for (const [a, b] of SEGMENTS) {
    if (px[a] && px[b]) {
      ctx.beginPath();
      ctx.moveTo(px[a][0], px[a][1]);
      ctx.lineTo(px[b][0], px[b][1]);
      ctx.stroke();
    }
  }
  ctx.restore();

  const { uFwd, uUp } = leveledBasis(side, horizonDeg);
  const uDown = [-uUp[0], -uUp[1]];
  const fwdAngle = Math.atan2(uFwd[1], uFwd[0]);

  const torsoLen = px.shoulder && px.hip
    ? Math.hypot(px.shoulder[0] - px.hip[0], px.shoulder[1] - px.hip[1])
    : 140 * scale;
  const femurLen = px.knee && px.hip
    ? Math.hypot(px.knee[0] - px.hip[0], px.knee[1] - px.hip[1])
    : 140 * scale;

  // 2. Shoulder angle
  if (display.show_shoulder && angles.shoulder !== null && px.elbow && px.shoulder && px.hip) {
    const c = px.shoulder;
    const aEl = Math.atan2(px.elbow[1] - c[1], px.elbow[0] - c[0]);
    const aHp = Math.atan2(px.hip[1] - c[1], px.hip[0] - c[0]);
    const r = Math.max(24 * scale, torsoLen * 0.42);
    const col = metricColor("shoulder", angles.shoulder);
    const mid = drawDashedArc(ctx, c[0], c[1], r, aEl, aHp, col, arcW, dash, gap);
    const lr = r * 0.68;
    drawLabel(
      ctx,
      c[0] + lr * Math.cos(mid),
      c[1] + lr * Math.sin(mid),
      `${angles.shoulder.toFixed(1)}°`,
      fontSize,
      display.color_by_fit_zone ? col : WHITE_TEXT
    );
  }

  // 3. Torso angle
  if (display.show_torso && angles.torso !== null && px.hip && px.shoulder) {
    const c = px.hip;
    const hLen = Math.max(65 * scale, torsoLen * 0.72);
    drawDashedLine(
      ctx,
      c,
      [c[0] + uFwd[0] * hLen, c[1] + uFwd[1] * hLen],
      NEON_GREEN_SOFT,
      Math.max(1, arcW - 0.6),
      dash * 0.8,
      gap * 0.8
    );
    const aSh = Math.atan2(px.shoulder[1] - c[1], px.shoulder[0] - c[0]);
    const r = Math.max(28 * scale, torsoLen * 0.48);
    const col = metricColor("torso", angles.torso);
    const mid = drawDashedArc(ctx, c[0], c[1], r, fwdAngle, aSh, col, arcW, dash, gap);
    const lr = r * 0.72;
    drawLabel(
      ctx,
      c[0] + lr * Math.cos(mid),
      c[1] + lr * Math.sin(mid),
      `${angles.torso.toFixed(1)}°`,
      fontSize,
      display.color_by_fit_zone ? col : WHITE_TEXT
    );
  }

  // 4. Hip angle
  if (display.show_hip && angles.hip !== null && px.shoulder && px.hip && px.knee) {
    const c = px.hip;
    const aSh = Math.atan2(px.shoulder[1] - c[1], px.shoulder[0] - c[0]);
    const aKn = Math.atan2(px.knee[1] - c[1], px.knee[0] - c[0]);
    const r = Math.max(42 * scale, Math.min(torsoLen, femurLen) * 0.62);
    const col = phaseBadge === "TDC" ? metricColor("tdc_hip", angles.hip) : NEON_GREEN;
    const mid = drawDashedArc(ctx, c[0], c[1], r, aSh, aKn, col, arcW, dash, gap);
    drawLabel(
      ctx,
      c[0] + r * 0.68 * Math.cos(mid),
      c[1] + r * 0.68 * Math.sin(mid) + 12 * scale,
      `${angles.hip.toFixed(1)}°`,
      fontSize,
      display.color_by_fit_zone && phaseBadge === "TDC" ? col : WHITE_TEXT
    );
  }

  // 5. Knee angle
  if (display.show_knee && angles.knee !== null && px.hip && px.knee && px.ankle) {
    const c = px.knee;
    const aHp = Math.atan2(px.hip[1] - c[1], px.hip[0] - c[0]);
    const aAn = Math.atan2(px.ankle[1] - c[1], px.ankle[0] - c[0]);
    const r = Math.max(36 * scale, femurLen * 0.54);
    const col = metricColor("bdc_knee", angles.knee);
    const mid = drawDashedArc(ctx, c[0], c[1], r, aHp, aAn, col, arcW, dash, gap);
    const val = display.knee_convention === "flexion" ? angles.knee_flexion : angles.knee;
    const lr = r * 0.64;
    drawLabel(
      ctx,
      c[0] + lr * Math.cos(mid),
      c[1] + lr * Math.sin(mid),
      `${val.toFixed(1)}°`,
      fontSize,
      display.color_by_fit_zone ? col : WHITE_TEXT
    );
  }

  // 6. Foot pitch
  if (display.show_foot && angles.foot !== null && px.heel && px.toe) {
    const c = px.heel;
    const fLen = Math.hypot(px.toe[0] - c[0], px.toe[1] - c[1]);
    const hLen = Math.max(36 * scale, fLen * 1.15);
    drawDashedLine(
      ctx,
      c,
      [c[0] + uFwd[0] * hLen, c[1] + uFwd[1] * hLen],
      NEON_GREEN_SOFT,
      Math.max(1, arcW - 0.6),
      dash * 0.7,
      gap * 0.7
    );
    const col = metricColor("bdc_foot", angles.foot);
    const midX = 0.5 * (px.heel[0] + px.toe[0]);
    let midY = Math.max(px.heel[1], px.toe[1]) + 14 * scale;
    if (midY > height - 18 * scale) midY = Math.min(px.heel[1], px.toe[1]) - 14 * scale;
    drawLabel(
      ctx,
      midX,
      midY,
      `${angles.foot.toFixed(1)}°`,
      smallFontSize,
      display.color_by_fit_zone ? col : WHITE_TEXT
    );
  }

  // 7. Elbow angle (optional)
  if (display.show_elbow && angles.elbow !== null && px.shoulder && px.elbow && px.wrist) {
    const c = px.elbow;
    const aSh = Math.atan2(px.shoulder[1] - c[1], px.shoulder[0] - c[0]);
    const aWr = Math.atan2(px.wrist[1] - c[1], px.wrist[0] - c[0]);
    const r = Math.max(22 * scale, torsoLen * 0.24);
    const col = metricColor("elbow", angles.elbow);
    const mid = drawDashedArc(ctx, c[0], c[1], r, aSh, aWr, col, arcW, dash, gap);
    const lr = r + 22 * scale;
    drawLabel(
      ctx,
      c[0] + lr * Math.cos(mid),
      c[1] + lr * Math.sin(mid),
      `${angles.elbow.toFixed(1)}°`,
      smallFontSize,
      display.color_by_fit_zone ? col : WHITE_TEXT
    );
  }

  // 8. Ankle angle (optional)
  if (display.show_ankle && angles.ankle !== null && px.knee && px.ankle && px.toe) {
    const c = px.ankle;
    const aKn = Math.atan2(px.knee[1] - c[1], px.knee[0] - c[0]);
    const aTo = Math.atan2(px.toe[1] - c[1], px.toe[0] - c[0]);
    const r = Math.max(20 * scale, femurLen * 0.22);
    const mid = drawDashedArc(ctx, c[0], c[1], r, aKn, aTo, NEON_GREEN, arcW, dash, gap);
    const lr = r + 22 * scale;
    drawLabel(
      ctx,
      c[0] + lr * Math.cos(mid),
      c[1] + lr * Math.sin(mid),
      `${angles.ankle.toFixed(1)}°`,
      smallFontSize,
      WHITE_TEXT
    );
  }

  // 8b. Optional 3 o'clock KOPS Plumb Line (knee -> 0.72 ball-of-foot spindle along leveled vertical)
  if (display.show_kops && px.knee && px.toe) {
    const kn = px.knee;
    const spNorm = computePedalSpindle(jointsNorm.heel, jointsNorm.toe);
    const sp = [spNorm[0] * width, spNorm[1] * height];
    const dx = sp[0] - kn[0];
    const dy = sp[1] - kn[1];
    const dropDist = Math.max(40 * scale, dx * uDown[0] + dy * uDown[1] + 18 * scale);
    const plumbEnd = [kn[0] + uDown[0] * dropDist, kn[1] + uDown[1] * dropDist];

    const kneeFwdOffsetPx = (kn[0] - sp[0]) * uFwd[0] + (kn[1] - sp[1]) * uFwd[1];
    const kopsPct = femurLen > 5 ? (kneeFwdOffsetPx / femurLen) * 100 : 0;
    const kopsCol = display.color_by_fit_zone ? metricColor("kops_offset", kopsPct) : CYAN;

    drawDashedLine(ctx, kn, plumbEnd, kopsCol, Math.max(1.8, 2.1 * scale), dash * 1.1, gap * 0.9);

    // Intersection marker at spindle vertical height + diamond on 0.72 ball-of-foot spindle
    const spDrop = Math.max(0, dx * uDown[0] + dy * uDown[1]);
    const plumbAtSp = [kn[0] + uDown[0] * spDrop, kn[1] + uDown[1] * spDrop];
    ctx.save();
    ctx.strokeStyle = kopsCol;
    ctx.lineWidth = Math.max(1.5, 1.8 * scale);
    ctx.beginPath();
    ctx.moveTo(plumbAtSp[0], plumbAtSp[1]);
    ctx.lineTo(sp[0], sp[1]);
    ctx.stroke();

    ctx.fillStyle = kopsCol;
    ctx.translate(sp[0], sp[1]);
    ctx.rotate(Math.PI / 4);
    const dSz = Math.max(3.5, 4.5 * scale);
    ctx.fillRect(-dSz, -dSz, dSz * 2, dSz * 2);
    ctx.restore();

    const tag =
      Math.abs(kopsPct) <= 2.5
        ? "KOPS Aligned"
        : kopsPct > 0
          ? `KOPS +${kopsPct.toFixed(1)}% Ahead`
          : `KOPS ${kopsPct.toFixed(1)}% Behind`;
    const lblX = Math.max(70 * scale, Math.min(width - 70 * scale, plumbEnd[0]));
    const lblY = Math.min(height - 16 * scale, plumbEnd[1] + 12 * scale);
    drawLabel(ctx, lblX, lblY, tag, Math.max(11, Math.round(14 * scale)), kopsCol);
  }

  // 9. Joint markers
  for (const [joint, [jx, jy]] of Object.entries(px)) {
    const isDragging = joint === draggingJoint;
    const isActive = isDragging || joint === hoveredJoint;
    const isPinned = pinnedJointsOnFrame?.has(joint);
    const isLowConf = !isPinned && lowConfJointsOnFrame?.has(joint);

    ctx.save();
    if (isActive) {
      ctx.beginPath();
      ctx.arc(jx, jy, jointR * 1.65, 0, 2 * Math.PI);
      ctx.fillStyle = "rgba(74, 238, 74, 0.24)";
      ctx.fill();
    }

    // Subtle amber dashed warning halo on auto-stabilized low-confidence joints (preview only)
    if (isLowConf) {
      ctx.beginPath();
      ctx.setLineDash([3, 3]);
      ctx.arc(jx, jy, jointR * 1.55, 0, 2 * Math.PI);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.92)";
      ctx.lineWidth = Math.max(1.6, 1.8 * scale);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.beginPath();
    ctx.arc(jx, jy, jointR, 0, 2 * Math.PI);
    ctx.strokeStyle = isPinned ? "#38bdf8" : (isLowConf ? "#fbbf24" : NEON_GREEN);
    ctx.lineWidth = isActive ? Math.max(2.6, 3 * scale) : Math.max(1.8, 2 * scale);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(jx, jy, Math.max(1.8, 2.2 * scale), 0, 2 * Math.PI);
    ctx.fillStyle = isPinned ? "#38bdf8" : (isLowConf ? "#fbbf24" : NEON_GREEN);
    ctx.fill();

    // Touch-lift magnified reticle & fingertip tether so thumb never occludes joint placement
    if (isDragging && touchAnchor) {
      const tx = touchAnchor.x * width;
      const ty = touchAnchor.y * height;
      ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(jx, jy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Finger anchor ring
      ctx.beginPath();
      ctx.arc(tx, ty, 8, 0, 2 * Math.PI);
      ctx.fillStyle = "rgba(56, 189, 248, 0.28)";
      ctx.fill();
      ctx.stroke();

      // Precision crosshair around placed joint
      const cr = jointR * 2.1;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(jx - cr, jy);
      ctx.lineTo(jx - jointR * 1.2, jy);
      ctx.moveTo(jx + jointR * 1.2, jy);
      ctx.lineTo(jx + cr, jy);
      ctx.moveTo(jx, jy - cr);
      ctx.lineTo(jx, jy - jointR * 1.2);
      ctx.moveTo(jx, jy + jointR * 1.2);
      ctx.lineTo(jx, jy + cr);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 10. Horizon leveling guide
  const hp1 = horizonDraft?.p1 || (editMode === "horizon" ? horizon?.p1 : null);
  const hp2 = horizonDraft?.p2 || (editMode === "horizon" ? horizon?.p2 : null);
  if (hp1) {
    const p1 = [hp1.x * width, hp1.y * height];
    ctx.save();
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(p1[0], p1[1], 6, 0, 2 * Math.PI);
    ctx.fill();
    if (hp2) {
      const p2 = [hp2.x * width, hp2.y * height];
      drawDashedLine(ctx, p1, p2, "#38bdf8", 2.2, 7, 5);
      ctx.beginPath();
      ctx.arc(p2[0], p2[1], 6, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }

  // 11. Optional corner HUD
  if (display.show_hud) {
    const pad = Math.round(14 * scale);
    const boxW = Math.round(230 * scale);
    const lines = [];
    if (timestampSec !== undefined && timestampSec !== null) {
      let t = `t = ${timestampSec.toFixed(2)}s`;
      if (phaseBadge) t += `  [${phaseBadge}]`;
      lines.push(t);
    }
    const kLbl = display.knee_convention === "flexion" ? "Knee Flex" : "Knee";
    const kVal = display.knee_convention === "flexion" ? angles.knee_flexion : angles.knee;
    if (kVal !== null) lines.push(`${kLbl}: ${kVal.toFixed(1)}°`);
    if (angles.hip !== null && angles.torso !== null) {
      lines.push(`Hip: ${angles.hip.toFixed(1)}°   Torso: ${angles.torso.toFixed(1)}°`);
    }
    if (angles.shoulder !== null && angles.foot !== null) {
      lines.push(`Shoulder: ${angles.shoulder.toFixed(1)}°   Foot: ${angles.foot.toFixed(1)}°`);
    }
    const lineH = Math.round(21 * scale);
    const boxH = pad + lines.length * lineH + Math.round(6 * scale);
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.76)";
    ctx.strokeStyle = "rgba(74, 238, 74, 0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(pad, pad, boxW, boxH, Math.round(9 * scale));
    } else {
      ctx.rect(pad, pad, boxW, boxH);
    }
    ctx.fill();
    ctx.stroke();

    ctx.font = `600 ${smallFontSize}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    lines.forEach((txt, idx) => {
      ctx.fillStyle = idx === 0 && phaseBadge ? "#4aee4a" : "#ffffff";
      ctx.fillText(txt, pad + Math.round(11 * scale), pad + Math.round(9 * scale) + idx * lineH);
    });
    ctx.restore();
  }

  return angles;
}
