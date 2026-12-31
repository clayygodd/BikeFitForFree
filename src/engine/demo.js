const MP4_MUXER_URL = "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs";

/**
 * Exact 2-link analytical IK in pixel space so femur and tibia lengths stay constant
 * throughout the entire pedal revolution (realistic cycling kinematics).
 */
function solveKneeIK(hipPx, anklePx, femurPx, tibiaPx, bendForwardSign) {
  const dx = anklePx[0] - hipPx[0];
  const dy = anklePx[1] - hipPx[1];
  const d = Math.max(1e-3, Math.min(femurPx + tibiaPx - 1e-3, Math.hypot(dx, dy)));
  const a = (femurPx * femurPx - tibiaPx * tibiaPx + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, femurPx * femurPx - a * a));
  const mx = hipPx[0] + (a / d) * dx;
  const my = hipPx[1] + (a / d) * dy;

  // Two candidate perpendiculars; choose the one pointing forward (toward bendForwardSign in x)
  const p1 = [mx + (h / d) * dy, my - (h / d) * dx];
  const p2 = [mx - (h / d) * dy, my + (h / d) * dx];
  return (p1[0] - mx) * bendForwardSign >= (p2[0] - mx) * bendForwardSign ? p1 : p2;
}

/**
 * Generate a physically plausible 4-second, 90 RPM road-cycling pose track.
 * Pure JS (zero DOM dependency) so it is directly testable in Node and usable in browser.
 */
export function generateDemoPoses({
  fps = 30,
  durationSec = 4.0,
  rpm = 90,
  width = 960,
  height = 540,
  side = "left",
} = {}) {
  const frameCount = Math.max(10, Math.round(durationSec * fps));
  const sign = side === "left" ? -1 : 1; // forward direction in +x image coords

  // Realistic human/bike proportions in pixel space (960x540 -> scale ~ 238 px/m)
  const pxPerM = height * 0.44;
  const femurPx = 0.43 * pxPerM;
  const tibiaPx = 0.42 * pxPerM;
  const crankPx = 0.1725 * pxPerM;
  const torsoPx = 0.56 * pxPerM;
  const upperArmPx = 0.31 * pxPerM;
  const forearmPx = 0.29 * pxPerM;
  const footLenPx = 0.175 * pxPerM;

  // Hip anchor on saddle (tuned so BDC knee lands cleanly at ~143 deg & KOPS near 0%)
  const baseHip = [width * (side === "left" ? 0.585 : 0.415), height * 0.295];
  // Bottom bracket position below and forward of hip (~73 deg seat tube + setback)
  const bb = [baseHip[0] + sign * 0.19 * pxPerM, baseHip[1] + 0.705 * pxPerM];

  const poses = new Array(frameCount);
  const r5 = (v) => Math.round(v * 100000) / 100000;

  for (let i = 0; i < frameCount; i++) {
    const t = i / fps;
    // Pedal angle theta: 0 = 3 o'clock (forward), pi/2 = 6 o'clock (BDC), 3pi/2 = 12 o'clock (TDC)
    const theta = 2 * Math.PI * (rpm / 60) * t;

    // Subtle natural pelvic motion (~1.6% of femur length — healthy stable rider)
    const hipPx = [
      baseHip[0] + sign * 1.2 * Math.sin(theta),
      baseHip[1] + 0.008 * femurPx * Math.sin(2 * theta),
    ];

    // Torso ~41.5 deg above forward horizontal with tiny natural breathing sway
    const torsoRad = ((41.5 + 0.6 * Math.sin(theta)) * Math.PI) / 180;
    const shoulderPx = [
      hipPx[0] + sign * torsoPx * Math.cos(torsoRad),
      hipPx[1] - torsoPx * Math.sin(torsoRad),
    ];

    // Upper arm angled ~79 deg from torso -> relaxed slight elbow bend (~160 deg)
    const armDownRad = ((60.0) * Math.PI) / 180; // down-forward from shoulder
    const elbowPx = [
      shoulderPx[0] + sign * upperArmPx * Math.cos(armDownRad),
      shoulderPx[1] + upperArmPx * Math.sin(armDownRad),
    ];
    const forearmRad = ((42.0) * Math.PI) / 180;
    const wristPx = [
      elbowPx[0] + sign * forearmPx * Math.cos(forearmRad),
      elbowPx[1] + forearmPx * Math.sin(forearmRad),
    ];

    const buildLeg = (ang) => {
      // Pedal spindle moves in a circle around BB
      const spindlePx = [
        bb[0] + sign * crankPx * Math.cos(ang),
        bb[1] + crankPx * Math.sin(ang),
      ];
      // Dynamic ankling: ~4 deg toe-down at BDC, ~12 deg toe-down at TDC
      const footPitchDeg = 8.0 - 4.0 * Math.sin(ang);
      const fpRad = (footPitchDeg * Math.PI) / 180;

      // Ball of foot sits on pedal spindle; heel is rearward-up from toe
      const toePx = [spindlePx[0], spindlePx[1]];
      const heelPx = [
        toePx[0] - sign * footLenPx * Math.cos(fpRad),
        toePx[1] - footLenPx * Math.sin(fpRad),
      ];
      // Lateral malleolus sits slightly above & forward of the rear sole heel
      const anklePx = [
        heelPx[0] + sign * footLenPx * 0.22,
        heelPx[1] - footLenPx * 0.28,
      ];
      const kneePx = solveKneeIK(hipPx, anklePx, femurPx, tibiaPx, sign);
      return { kneePx, anklePx, heelPx, toePx };
    };

    const nearLeg = buildLeg(theta);
    const farLeg = buildLeg(theta + Math.PI);

    const toJoint = (pt, vis = 0.96) => ({
      x: r5(pt[0] / width),
      y: r5(pt[1] / height),
      z: 0,
      visibility: vis,
    });

    const nearMap = {
      wrist: toJoint(wristPx, 0.95),
      elbow: toJoint(elbowPx, 0.96),
      shoulder: toJoint(shoulderPx, 0.98),
      hip: toJoint(hipPx, 0.98),
      knee: toJoint(nearLeg.kneePx, 0.98),
      ankle: toJoint(nearLeg.anklePx, 0.96),
      heel: toJoint(nearLeg.heelPx, 0.94),
      toe: toJoint(nearLeg.toePx, 0.95),
    };

    const farMap = {
      wrist: { ...nearMap.wrist, z: 0.12 },
      elbow: { ...nearMap.elbow, z: 0.12 },
      shoulder: { ...nearMap.shoulder, z: 0.12 },
      hip: { ...nearMap.hip, z: 0.12 },
      knee: toJoint(farLeg.kneePx, 0.45),
      ankle: toJoint(farLeg.anklePx, 0.45),
      heel: toJoint(farLeg.heelPx, 0.4),
      toe: toJoint(farLeg.toePx, 0.4),
    };

    const nosePx = [shoulderPx[0] + sign * 0.17 * pxPerM, shoulderPx[1] - 0.13 * pxPerM];

    // Generate realistic 15-point neutral dorsal back contour (~5.5% smooth arch)
    const tDx = shoulderPx[0] - hipPx[0];
    const tDy = shoulderPx[1] - hipPx[1];
    const tLen = Math.hypot(tDx, tDy);
    let bNx = -tDy / Math.max(1, tLen);
    let bNy = tDx / Math.max(1, tLen);
    if (bNy > 0) {
      bNx = -bNx;
      bNy = -bNy;
    }
    const backContour = [];
    for (let k = 0; k < 15; k++) {
      const frac = 0.18 + (0.76 * k) / 14;
      const u = k / 14;
      // Offset ~18px outward from centerline + subtle natural ~5.5% thoracic arch
      const arch = 18 + 0.055 * (tLen * 0.76) * Math.sin(Math.PI * u);
      const bx = hipPx[0] + tDx * frac + bNx * arch;
      const by = hipPx[1] + tDy * frac + bNy * arch;
      backContour.push([r5(bx / width), r5(by / height)]);
    }

    poses[i] = {
      frame: i,
      timestamp: Math.round(t * 10000) / 10000,
      left: side === "left" ? nearMap : farMap,
      right: side === "left" ? farMap : nearMap,
      nose: toJoint(nosePx, 0.92),
      back_contour: backContour,
      detected: true,
    };
  }

  return {
    metadata: {
      filename: "demo_road_90rpm.mp4",
      width,
      height,
      fps,
      frame_count: frameCount,
      duration: Math.round((frameCount / fps) * 1000) / 1000,
    },
    poses,
  };
}

/**
 * Draw a crisp, dark-studio side-view road bike + cyclist silhouette behind the green overlay.
 */
export function drawDemoBackdropFrame(ctx, width, height, jointsNorm, side = "left") {
  const sign = side === "left" ? -1 : 1;
  const pxPerM = height * 0.44;

  // 1. Studio wall & floor backdrop (clean contrast for green/white overlay)
  const wallGrad = ctx.createLinearGradient(0, 0, 0, height);
  wallGrad.addColorStop(0, "#1d222c");
  wallGrad.addColorStop(0.84, "#181d26");
  wallGrad.addColorStop(0.845, "#10141c");
  wallGrad.addColorStop(1, "#0c0f15");
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle floor baseboard line (also great for testing the 2-point Horizon Leveling tool!)
  const floorY = Math.round(height * 0.845);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, floorY);
  ctx.lineTo(width, floorY);
  ctx.stroke();

  if (!jointsNorm || !jointsNorm.hip || !jointsNorm.wrist) return;

  const P = (j) => [jointsNorm[j][0] * width, jointsNorm[j][1] * height];
  const hip = P("hip");
  const shoulder = P("shoulder");
  const elbow = P("elbow");
  const wrist = P("wrist");
  const knee = P("knee");
  const ankle = P("ankle");
  const heel = P("heel");
  const toe = P("toe");

  // Derive bike key coordinates cleanly from rider anchors
  const saddle = [hip[0] - sign * 6, hip[1] + 22];
  const bb = [hip[0] + sign * 0.19 * pxPerM, hip[1] + 0.705 * pxPerM];
  const rearHub = [bb[0] - sign * 0.415 * pxPerM, bb[1] - 0.055 * pxPerM];
  const frontHub = [bb[0] + sign * 0.585 * pxPerM, bb[1] - 0.055 * pxPerM];
  const wheelR = 0.335 * pxPerM;
  const headTop = [wrist[0] - sign * 0.095 * pxPerM, wrist[1] + 0.045 * pxPerM];
  const headBot = [headTop[0] + sign * 0.03 * pxPerM, headTop[1] + 0.135 * pxPerM];
  const seatCluster = [
    bb[0] + (saddle[0] - bb[0]) * 0.78,
    bb[1] + (saddle[1] - bb[1]) * 0.78,
  ];

  // 2. Direct-drive indoor trainer rear unit
  ctx.save();
  ctx.fillStyle = "#0e1218";
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(rearHub[0] - sign * 28, floorY);
  ctx.lineTo(rearHub[0] + sign * 26, floorY);
  ctx.lineTo(rearHub[0] + sign * 10, rearHub[1] - 6);
  ctx.lineTo(rearHub[0] - sign * 12, rearHub[1] - 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Trainer flywheel
  ctx.beginPath();
  ctx.arc(rearHub[0] - sign * 34, rearHub[1] + 24, 24, 0, Math.PI * 2);
  ctx.fillStyle = "#151b26";
  ctx.fill();
  ctx.stroke();

  // 3. Front wheel (tire + rim + brake rotor)
  ctx.beginPath();
  ctx.arc(frontHub[0], frontHub[1], wheelR, 0, Math.PI * 2);
  ctx.strokeStyle = "#0b0e14";
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(frontHub[0], frontHub[1], 14, 0, Math.PI * 2);
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 4. Road bike carbon frame
  ctx.strokeStyle = "#475569";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const tube = (a, b, w) => {
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  };
  tube(bb, seatCluster, 9);
  tube(seatCluster, saddle, 6);
  tube(seatCluster, headTop, 8);
  tube(bb, headBot, 10);
  tube(headTop, headBot, 10);
  tube(headBot, frontHub, 7);
  tube(bb, rearHub, 6);
  tube(seatCluster, rearHub, 5);

  // Saddle & drop handlebars
  tube([saddle[0] - sign * 26, saddle[1]], [saddle[0] + sign * 24, saddle[1] + 2], 7);
  tube(headTop, [wrist[0] - sign * 6, wrist[1] + 10], 6);
  ctx.beginPath();
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 6;
  ctx.arc(wrist[0] - sign * 8, wrist[1] + 34, 24, sign < 0 ? Math.PI * 0.4 : -Math.PI * 0.5, sign < 0 ? Math.PI * 1.55 : Math.PI * 0.65);
  ctx.stroke();

  // Chainring & crank arm following toe/spindle
  ctx.beginPath();
  ctx.arc(bb[0], bb[1], 24, 0, Math.PI * 2);
  ctx.fillStyle = "#1e293b";
  ctx.fill();
  ctx.strokeStyle = "#64748b";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  tube(bb, toe, 5);

  // 5. Stylized cyclist silhouette (clean matte slate so neon green skeleton pops!)
  const limb = (a, b, w, col) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  };

  // Torso (jersey)
  limb(hip, shoulder, 38, "#293548");
  // Upper/lower arm
  limb(shoulder, elbow, 18, "#3b4c63");
  limb(elbow, wrist, 15, "#3b4c63");
  // Thigh (bib shorts) & calf
  limb(hip, knee, 28, "#141a24");
  limb(knee, ankle, 19, "#3b4c63");
  // Cycling shoe
  limb(heel, toe, 14, "#cbd5e1");
  // Helmet + head
  const headCenter = [shoulder[0] + sign * 30, shoulder[1] - 28];
  ctx.fillStyle = "#3b4c63";
  ctx.beginPath();
  ctx.arc(headCenter[0], headCenter[1], 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#e2e8f0";
  ctx.beginPath();
  ctx.arc(headCenter[0] - sign * 2, headCenter[1] - 6, 20, Math.PI * 1.05, Math.PI * 1.98);
  ctx.closePath();
  ctx.fill();

  // Subtle demo watermark bottom-right
  ctx.fillStyle = "rgba(148, 163, 184, 0.45)";
  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = "right";
  ctx.fillText("DEMO CYCLIST · 90 RPM", width - 16, height - 14);
  ctx.restore();
}

/**
 * Encode the programmatic demo poses into a real H.264 MP4 Blob in < 0.5s via WebCodecs.
 * Returns null gracefully on browsers without WebCodecs so canvas playback still works seamlessly.
 */
export async function createDemoVideoBlob(poses, { width = 960, height = 540, fps = 30, side = "left" } = {}) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }

  let codecCfg = null;
  for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.420028", "avc1.42E01F"]) {
    const cfg = { codec, width, height, bitrate: 2_500_000, framerate: fps, avc: { format: "avc" } };
    try {
      const sup = await VideoEncoder.isConfigSupported(cfg);
      if (sup.supported) {
        codecCfg = cfg;
        break;
      }
    } catch {
      // try next
    }
  }
  if (!codecCfg) return null;

  try {
    const { Muxer, ArrayBufferTarget } = await import(MP4_MUXER_URL);
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: "avc", width, height },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });

    let encErr = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (e) => {
        encErr = e;
      },
    });
    encoder.configure(codecCfg);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    const frameDurUs = Math.round(1_000_000 / fps);
    for (let i = 0; i < poses.length; i++) {
      if (encErr) throw encErr;
      const sideMap = side === "left" ? poses[i].left : poses[i].right;
      const joints = Object.fromEntries(Object.entries(sideMap).map(([k, v]) => [k, [v.x, v.y]]));
      drawDemoBackdropFrame(ctx, width, height, joints, side);

      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 8));
      }
      const vf = new VideoFrame(canvas, { timestamp: i * frameDurUs, duration: frameDurUs });
      encoder.encode(vf, { keyFrame: i % 30 === 0 });
      vf.close();
    }

    await encoder.flush();
    encoder.close();
    if (encErr) throw encErr;
    muxer.finalize();
    return new Blob([target.buffer], { type: "video/mp4" });
  } catch (err) {
    console.warn("Demo MP4 encoding unavailable, using canvas demo fallback:", err);
    return null;
  }
}
