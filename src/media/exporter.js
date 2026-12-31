import { drawDemoBackdropFrame } from "../engine/demo.js";
import { drawOverlay } from "../ui/overlay.js";
import { loadDetachedVideo, seekVideoElement } from "./pose_engine.js";

const MP4_MUXER_URL = "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs";

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function getJointsAt(tracks, fIdx) {
  const out = {};
  for (const [j, arr] of Object.entries(tracks || {})) {
    if (arr && arr.length > 0) {
      out[j] = arr[Math.max(0, Math.min(arr.length - 1, fIdx))];
    }
  }
  return out;
}

function makePhaseBadge(fIdx, bdcFrames, tdcFrames, threeFrames = []) {
  if (bdcFrames.some((b) => Math.abs(b - fIdx) <= 1)) return "BDC";
  if (tdcFrames.some((t) => Math.abs(t - fIdx) <= 1)) return "TDC";
  if (threeFrames.some((f) => Math.abs(f - fIdx) <= 1)) return "3:00";
  return null;
}

function sanitizeFilename(name) {
  return (String(name || "bikefit").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 42)) || "bikefit";
}

export async function pickSupportedAvcConfig(width, height, fps) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }
  const bitrate = Math.min(12_000_000, Math.max(2_500_000, Math.round(width * height * fps * 0.14)));
  const candidates = [
    "avc1.640028",
    "avc1.4d0028",
    "avc1.420028",
    "avc1.42E01F",
  ];
  for (const codec of candidates) {
    const cfg = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: "avc" },
    };
    try {
      const support = await VideoEncoder.isConfigSupported(cfg);
      if (support.supported) return cfg;
    } catch {
      // try next profile
    }
  }
  return null;
}

/**
 * Render a single annotated frame (from videoBlob or programmatic demo canvas) onto a new canvas.
 */
export async function renderAnnotatedFrameToCanvas({
  videoBlob,
  session,
  tracks,
  analytics,
  poses = null,
  frameIdx,
  colorByFitZone = false,
  showHud = false,
  forceShowKops = null,
}) {
  const fps = session.video.fps || 30;
  const nFrames = Object.values(tracks || {})[0]?.length || session.video.frame_count || 1;
  const safeIdx = Math.max(0, Math.min(nFrames - 1, frameIdx));

  const useDemoCanvas = !videoBlob && session.is_demo;
  let handle = null;
  let width = session.video.width || 960;
  let height = session.video.height || 540;

  if (!useDemoCanvas && videoBlob) {
    handle = await loadDetachedVideo(videoBlob);
    width = handle.width;
    height = handle.height;
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    if (handle) {
      await seekVideoElement(handle.video, safeIdx / fps);
      ctx.drawImage(handle.video, 0, 0, width, height);
    } else {
      drawDemoBackdropFrame(ctx, width, height, getJointsAt(tracks, safeIdx), session.side);
    }

    const ov = document.createElement("canvas");
    ov.width = width;
    ov.height = height;
    const ovCtx = ov.getContext("2d");

    const display = {
      ...session.display,
      color_by_fit_zone: colorByFitZone,
      show_hud: showHud,
      show_kops: forceShowKops !== null ? forceShowKops : Boolean(session.display?.show_kops),
    };

    drawOverlay(ovCtx, {
      width,
      height,
      jointsNorm: getJointsAt(tracks, safeIdx),
      side: session.side,
      horizon: session.horizon,
      display,
      presetRanges: analytics?.preset_ranges || null,
      phaseBadge: makePhaseBadge(
        safeIdx,
        analytics?.bdc_frames || [],
        analytics?.tdc_frames || [],
        analytics?.three_oclock_frames || []
      ),
      timestampSec: safeIdx / fps,
      hoveredJoint: null,
      draggingJoint: null,
      pinnedJointsOnFrame: null,
      horizonDraft: null,
      editMode: "view",
      ankleOrbit: analytics?.ankle_orbit || null,
      backContour: Array.isArray(poses) ? (poses[safeIdx]?.back_contour || null) : null,
    });
    ctx.drawImage(ov, 0, 0);
    return { canvas, frameIdx: safeIdx };
  } finally {
    if (handle) handle.release();
  }
}

/**
 * Render an annotated MP4 (WebCodecs H.264 + mp4-muxer, with MediaRecorder fallback).
 */
export async function exportAnnotatedVideoInBrowser({
  videoBlob,
  session,
  tracks,
  analytics,
  poses = null,
  speed = 0.5,
  colorByFitZone = false,
  showHud = false,
  useTrim = true,
  onProgress = null,
}) {
  const useDemoCanvas = !videoBlob && session.is_demo;
  const handle = !useDemoCanvas && videoBlob ? await loadDetachedVideo(videoBlob) : null;

  try {
    const width = handle ? handle.width : (session.video.width || 960);
    const height = handle ? handle.height : (session.video.height || 540);
    const fps = session.video.fps || 30;
    const nFrames = Object.values(tracks)[0]?.length || session.video.frame_count;
    const startF = useTrim ? Math.max(0, Math.min(nFrames - 1, session.trim_start)) : 0;
    const endF = useTrim ? Math.max(startF, Math.min(nFrames - 1, session.trim_end || nFrames - 1)) : nFrames - 1;
    const totalOut = Math.max(1, endF - startF + 1);

    const maxDim = 1920;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const outW = Math.max(2, Math.floor((width * scale) / 2) * 2);
    const outH = Math.max(2, Math.floor((height * scale) / 2) * 2);

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");

    const overlayCanvas = document.createElement("canvas");
    overlayCanvas.width = outW;
    overlayCanvas.height = outH;
    const overlayCtx = overlayCanvas.getContext("2d");

    const exportDisplay = {
      ...session.display,
      color_by_fit_zone: colorByFitZone,
      show_hud: showHud,
    };
    const bdcFrames = analytics?.bdc_frames || [];
    const tdcFrames = analytics?.tdc_frames || [];
    const threeFrames = analytics?.three_oclock_frames || [];
    const presetRanges = analytics?.preset_ranges || null;
    const ankleOrbit = analytics?.ankle_orbit || null;

    const drawComposedFrame = async (fIdx) => {
      const joints = getJointsAt(tracks, fIdx);
      if (handle) {
        await seekVideoElement(handle.video, fIdx / fps);
        ctx.drawImage(handle.video, 0, 0, outW, outH);
      } else {
        drawDemoBackdropFrame(ctx, outW, outH, joints, session.side);
      }
      drawOverlay(overlayCtx, {
        width: outW,
        height: outH,
        jointsNorm: joints,
        side: session.side,
        horizon: session.horizon,
        display: exportDisplay,
        presetRanges,
        phaseBadge: makePhaseBadge(fIdx, bdcFrames, tdcFrames, threeFrames),
        timestampSec: fIdx / fps,
        hoveredJoint: null,
        draggingJoint: null,
        pinnedJointsOnFrame: null,
        horizonDraft: null,
        editMode: "view",
        ankleOrbit,
        backContour: Array.isArray(poses) ? (poses[fIdx]?.back_contour || null) : null,
      });
      ctx.drawImage(overlayCanvas, 0, 0);
    };

    const effectiveFps = Math.max(4, fps * speed);
    const avcConfig = await pickSupportedAvcConfig(outW, outH, effectiveFps);
    const speedTag = String(speed).replace(".", "_");
    const baseName = sanitizeFilename(session.name);

    if (avcConfig) {
      if (onProgress) onProgress(0.02, "Initializing H.264 MP4 encoder...");
      const { Muxer, ArrayBufferTarget } = await import(MP4_MUXER_URL);
      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: { codec: "avc", width: outW, height: outH },
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
      });

      let encoderErr = null;
      const encoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (e) => {
          encoderErr = e;
        },
      });
      encoder.configure(avcConfig);

      const frameDurationUs = Math.round(1_000_000 / effectiveFps);
      for (let i = 0; i < totalOut; i++) {
        if (encoderErr) throw encoderErr;
        const fIdx = startF + i;
        await drawComposedFrame(fIdx);

        while (encoder.encodeQueueSize > 8) {
          await new Promise((r) => setTimeout(r, 12));
        }

        const vf = new VideoFrame(canvas, {
          timestamp: i * frameDurationUs,
          duration: frameDurationUs,
        });
        encoder.encode(vf, { keyFrame: i % 30 === 0 });
        vf.close();

        if (onProgress && (i % 4 === 0 || i === totalOut - 1)) {
          onProgress(0.03 + 0.92 * ((i + 1) / totalOut), `Encoding frame ${i + 1} / ${totalOut}...`);
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      if (onProgress) onProgress(0.97, "Finalizing MP4...");
      await encoder.flush();
      encoder.close();
      if (encoderErr) throw encoderErr;
      muxer.finalize();

      const blob = new Blob([target.buffer], { type: "video/mp4" });
      const filename = `${baseName}_bikefit_${speedTag}x.mp4`;
      triggerBlobDownload(blob, filename);
      if (onProgress) onProgress(1.0, "MP4 download ready!");
      return { filename, format: "mp4" };
    }

    // Fallback: MediaRecorder
    if (onProgress) onProgress(0.02, "Recording video via browser MediaRecorder...");
    const mimeCandidates = [
      "video/mp4;codecs=avc1",
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "video/webm";
    const ext = mimeType.includes("mp4") ? "mp4" : "webm";

    const stream = canvas.captureStream(effectiveFps);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 6_000_000,
    });
    const chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const stopped = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.start();

    const frameDelayMs = Math.max(16, Math.round(1000 / effectiveFps));
    for (let i = 0; i < totalOut; i++) {
      const fIdx = startF + i;
      const t0 = performance.now();
      await drawComposedFrame(fIdx);
      const elapsed = performance.now() - t0;
      const wait = Math.max(0, frameDelayMs - elapsed);
      await new Promise((r) => setTimeout(r, wait));
      if (onProgress && (i % 4 === 0 || i === totalOut - 1)) {
        onProgress(0.03 + 0.94 * ((i + 1) / totalOut), `Recording frame ${i + 1} / ${totalOut}...`);
      }
    }

    recorder.stop();
    await stopped;
    const blob = new Blob(chunks, { type: mimeType });
    const filename = `${baseName}_bikefit_${speedTag}x.${ext}`;
    triggerBlobDownload(blob, filename);
    if (onProgress) onProgress(1.0, "Video download ready!");
    return { filename, format: ext };
  } finally {
    if (handle) handle.release();
  }
}

export async function exportSnapshotPngInBrowser({
  videoBlob,
  session,
  tracks,
  analytics,
  poses = null,
  frameIdx,
  label = "frame",
  colorByFitZone = false,
  showHud = false,
}) {
  const { canvas, frameIdx: safeIdx } = await renderAnnotatedFrameToCanvas({
    videoBlob,
    session,
    tracks,
    analytics,
    poses,
    frameIdx,
    colorByFitZone,
    showHud,
  });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const filename = `${sanitizeFilename(session.name)}_${sanitizeFilename(label)}_f${safeIdx}.png`;
  triggerBlobDownload(blob, filename);
  return filename;
}

const POSE_LABELS = {
  bdc: "Best BDC (Bottom of Stroke)",
  tdc: "Best TDC (Top of Stroke)",
  three_oclock: "Best 3 o'clock (KOPS)",
};

/**
 * Compose a shareable Before / After side-by-side PNG image with header + key delta bar.
 */
export function buildSideBySideCompositeCanvas({
  beforeCanvas,
  afterCanvas,
  beforeName,
  afterName,
  poseKey = "bdc",
  comparisonRows = [],
}) {
  const targetH = 520;
  const pad = 22;
  const gap = 16;
  const headerH = 66;
  const footerH = 74;

  const scaleA = targetH / Math.max(1, beforeCanvas.height);
  const scaleB = targetH / Math.max(1, afterCanvas.height);
  const wA = Math.round(beforeCanvas.width * scaleA);
  const wB = Math.round(afterCanvas.width * scaleB);

  const totalW = Math.max(760, pad * 2 + wA + gap + wB);
  const totalH = headerH + targetH + footerH + pad;

  const out = document.createElement("canvas");
  out.width = totalW;
  out.height = totalH;
  const ctx = out.getContext("2d");

  // Dark studio backdrop
  ctx.fillStyle = "#0b0f16";
  ctx.fillRect(0, 0, totalW, totalH);

  // Header
  ctx.fillStyle = "#e6edf7";
  ctx.font = '700 20px "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = "middle";
  ctx.fillText("BikeFitForFree — Before / After Comparison", pad, 26);

  ctx.fillStyle = "#4aee4a";
  ctx.font = '600 14px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(POSE_LABELS[poseKey] || POSE_LABELS.bdc, pad, 50);

  // Center the two frames horizontally if totalW > content width
  const contentW = wA + gap + wB;
  const x0 = Math.round((totalW - contentW) / 2);
  const yImg = headerH;

  ctx.drawImage(beforeCanvas, x0, yImg, wA, targetH);
  ctx.drawImage(afterCanvas, x0 + wA + gap, yImg, wB, targetH);

  // Crisp subtle borders & badges on each panel
  const drawBadge = (x, y, label, accent) => {
    ctx.save();
    ctx.font = '700 13px "Segoe UI", system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(11, 15, 22, 0.82)";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, tw + 20, 26, 6);
    else ctx.rect(x, y, tw + 20, 26);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + 10, y + 13);
    ctx.restore();
  };

  ctx.strokeStyle = "#263145";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x0, yImg, wA, targetH);
  ctx.strokeRect(x0 + wA + gap, yImg, wB, targetH);

  drawBadge(x0 + 10, yImg + 10, `BEFORE · ${beforeName}`, "#8b9bb4");
  drawBadge(x0 + wA + gap + 10, yImg + 10, `AFTER · ${afterName}`, "#4aee4a");

  // Bottom key delta bar
  const highlightKeys = ["bdc_knee", "tdc_hip", "torso", "hip_bounce", "kops_offset"];
  const items = comparisonRows.filter((r) => highlightKeys.includes(r.key));
  const yFoot = yImg + targetH + 14;
  const colW = (totalW - pad * 2) / Math.max(1, items.length);

  items.forEach((item, idx) => {
    const cx = pad + idx * colW + 4;
    const cw = colW - 8;
    ctx.fillStyle = "#131924";
    ctx.strokeStyle = "#263145";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(cx, yFoot, cw, 56, 8);
    else ctx.rect(cx, yFoot, cw, 56);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#8b9bb4";
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(item.label, cx + 10, yFoot + 16);

    const valStr =
      item.before != null && item.after != null
        ? `${item.before.toFixed(1)} → ${item.after.toFixed(1)}${item.unit}`
        : "--";
    ctx.fillStyle = "#e6edf7";
    ctx.font = '700 13px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(valStr, cx + 10, yFoot + 36);

    if (item.delta != null) {
      const dStr = `${item.delta > 0 ? "+" : ""}${item.delta.toFixed(1)}${item.unit}`;
      ctx.fillStyle = item.delta > 0 ? "#4aee4a" : item.delta < 0 ? "#fbbf24" : "#8b9bb4";
      ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = "right";
      ctx.fillText(dStr, cx + cw - 10, yFoot + 36);
      ctx.textAlign = "left";
    }
  });

  return out;
}

export async function exportSideBySidePng(opts) {
  const composite = buildSideBySideCompositeCanvas(opts);
  const blob = await new Promise((resolve) => composite.toBlob(resolve, "image/png"));
  const filename = `bikefit_compare_${sanitizeFilename(opts.poseKey)}.png`;
  triggerBlobDownload(blob, filename);
  return filename;
}

export function exportCsvInBrowser(session, analytics) {
  const bdcSet = new Set(analytics.bdc_frames || []);
  const tdcSet = new Set(analytics.tdc_frames || []);
  const threeSet = new Set(analytics.three_oclock_frames || []);
  const cols = [
    "frame",
    "timestamp",
    "phase",
    "shoulder",
    "torso",
    "hip",
    "knee",
    "knee_flexion",
    "foot",
    "elbow",
    "ankle",
    "kops_offset",
  ];
  const lines = [cols.join(",")];
  for (const row of analytics.frames || []) {
    if (row.frame < session.trim_start || row.frame > session.trim_end) continue;
    const phase = bdcSet.has(row.frame)
      ? "BDC"
      : tdcSet.has(row.frame)
        ? "TDC"
        : threeSet.has(row.frame)
          ? "3:00"
          : "";
    const vals = cols.map((c) => (c === "phase" ? phase : (row[c] ?? "")));
    lines.push(vals.join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  triggerBlobDownload(blob, `${sanitizeFilename(session.name)}_angles.csv`);
}

export function exportJsonInBrowser(session, analytics) {
  const payload = JSON.stringify({ session, analytics }, null, 2);
  const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
  triggerBlobDownload(blob, `${sanitizeFilename(session.name)}_report.json`);
}
