const VISION_BUNDLE_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const VISION_WASM_ROOT =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";

const MODEL_URLS = {
  heavy:
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task",
  full:
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task",
  lite:
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task",
};

const LEFT_LANDMARKS = {
  shoulder: 11,
  elbow: 13,
  wrist: 15,
  hip: 23,
  knee: 25,
  ankle: 27,
  heel: 29,
  toe: 31,
};

const RIGHT_LANDMARKS = {
  shoulder: 12,
  elbow: 14,
  wrist: 16,
  hip: 24,
  knee: 26,
  ankle: 28,
  heel: 30,
  toe: 32,
};

const NOSE_INDEX = 0;

let cachedVisionMod = null;
let cachedWasmFileset = null;

async function loadVisionModule() {
  if (!cachedVisionMod) {
    cachedVisionMod = await import(VISION_BUNDLE_URL);
  }
  if (!cachedWasmFileset) {
    cachedWasmFileset = await cachedVisionMod.FilesetResolver.forVisionTasks(VISION_WASM_ROOT);
  }
  return { mod: cachedVisionMod, fileset: cachedWasmFileset };
}

async function createPoseLandmarker(variant = "heavy", runningMode = "VIDEO", { outputSegmentationMasks = false } = {}) {
  const { mod, fileset } = await loadVisionModule();
  const modelAssetPath = MODEL_URLS[variant] || MODEL_URLS.heavy;

  const makeOpts = (delegate) => ({
    baseOptions: { modelAssetPath, delegate },
    runningMode,
    numPoses: 1,
    minPoseDetectionConfidence: 0.4,
    minPosePresenceConfidence: 0.4,
    minTrackingConfidence: 0.4,
    outputSegmentationMasks,
  });

  try {
    return await mod.PoseLandmarker.createFromOptions(fileset, makeOpts("GPU"));
  } catch (gpuErr) {
    console.warn("MediaPipe GPU delegate unavailable, falling back to CPU:", gpuErr);
    return await mod.PoseLandmarker.createFromOptions(fileset, makeOpts("CPU"));
  }
}

export function loadDetachedVideo(videoBlob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(videoBlob);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";

    const cleanup = () => {
      video.onloadeddata = null;
      video.onerror = null;
    };

    video.onloadeddata = () => {
      cleanup();
      resolve({
        video,
        url,
        width: video.videoWidth,
        height: video.videoHeight,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        release: () => {
          video.pause();
          video.removeAttribute("src");
          video.load();
          URL.revokeObjectURL(url);
        },
      });
    };
    video.onerror = () => {
      cleanup();
      URL.revokeObjectURL(url);
      reject(new Error("Browser could not decode this video format. Try MP4 (H.264) or MOV."));
    };
    video.src = url;
    video.load();
  });
}

export function seekVideoElement(video, targetTimeSec) {
  const clamped = Math.max(0, Math.min((video.duration || 0.001) - 0.001, targetTimeSec));
  if (Math.abs(video.currentTime - clamped) < 0.0008 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 2500);
    video.addEventListener("seeked", finish, { once: true });
    video.currentTime = clamped;
  });
}

function round5(v) {
  return Math.round(v * 100000) / 100000;
}

function mapFromRoi(x, y, roi) {
  if (!roi) return [x, y];
  return [roi.x + x * roi.w, roi.y + y * roi.h];
}

function extractSideMap(lms, indexMap, roi = null) {
  const out = {};
  for (const [name, idx] of Object.entries(indexMap)) {
    const p = lms[idx];
    const [fx, fy] = mapFromRoi(p.x, p.y, roi);
    out[name] = {
      x: round5(fx),
      y: round5(fy),
      z: round5(p.z ?? 0),
      visibility: Math.round((p.visibility ?? 1) * 10000) / 10000,
    };
  }
  return out;
}

/**
 * Trace 15 dorsal (back silhouette) points from 18% to 94% along hip -> shoulder
 * using MediaPipe's person segmentation mask. Always returns full-frame normalized coords.
 */
function extractBackContourFromMask(segMask, lms, roi = null) {
  if (!segMask || !lms) return null;
  let maskData = null;
  let mw = 0, mh = 0;
  try {
    mw = segMask.width;
    mh = segMask.height;
    maskData = segMask.getAsFloat32Array();
  } catch {
    return null;
  }
  if (!maskData || mw < 16 || mh < 16) return null;

  // Use average of left & right hip/shoulder (robust in pure side-view regardless of facing side)
  const hx = 0.5 * (lms[23].x + lms[24].x) * mw;
  const hy = 0.5 * (lms[23].y + lms[24].y) * mh;
  const sx = 0.5 * (lms[11].x + lms[12].x) * mw;
  const sy = 0.5 * (lms[11].y + lms[12].y) * mh;

  const tx = sx - hx;
  const ty = sy - hy;
  const tLen = Math.hypot(tx, ty);
  if (tLen < 12) return null;

  // Dorsal normal always points UP in image space (ny < 0, away from chest/bike frame)
  let nx = -ty / tLen;
  let ny = tx / tLen;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }

  const sampleMask = (x, y) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || xi >= mw || yi < 0 || yi >= mh) return 0;
    return maskData[yi * mw + xi];
  };

  const stations = 15;
  const maxStep = Math.max(12, Math.round(tLen * 0.48));
  const contour = [];

  for (let k = 0; k < stations; k++) {
    const frac = 0.18 + (0.76 * k) / (stations - 1); // 18%..94% skips glutes & neck
    const bx = hx + tx * frac;
    const by = hy + ty * frac;

    // Find interior start near chord (step slightly inward if chord sits on outside edge)
    let startD = 0;
    if (sampleMask(bx, by) < 0.5) {
      let found = false;
      for (let d = 1; d <= Math.round(tLen * 0.25); d++) {
        if (sampleMask(bx - nx * d, by - ny * d) >= 0.5) {
          startD = -d;
          found = true;
          break;
        }
      }
      if (!found) continue;
    }

    // Step outward along dorsal normal until leaving person silhouette (< 0.5)
    let edgeD = startD;
    for (let d = startD + 1; d <= maxStep; d++) {
      const val = sampleMask(bx + nx * d, by + ny * d);
      if (val < 0.5) {
        // Sub-pixel linear interpolation across the 0.5 boundary
        const prevVal = sampleMask(bx + nx * (d - 1), by + ny * (d - 1));
        const alpha = prevVal > val ? (prevVal - 0.5) / (prevVal - val) : 0;
        edgeD = d - 1 + Math.max(0, Math.min(1, alpha));
        break;
      }
      edgeD = d;
    }

    const ex = (bx + nx * edgeD) / mw;
    const ey = (by + ny * edgeD) / mh;
    const [fx, fy] = mapFromRoi(ex, ey, roi);
    contour.push([round5(fx), round5(fy)]);
  }

  return contour.length >= 10 ? contour : null;
}

/**
 * Probe 3 frames across the clip to locate the stationary rider's tight bounding box
 * so MediaPipe receives ~1.5-2x sharper pixels on knees, ankles, heels, and toes.
 */
async function estimateRiderRoi(video, width, height, duration, variant) {
  const probeScale = Math.min(1, 640 / Math.max(width, height));
  const pw = Math.max(2, Math.round(width * probeScale));
  const ph = Math.max(2, Math.round(height * probeScale));
  const canvas = document.createElement("canvas");
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext("2d", { willReadFrequently: false });

  const landmarker = await createPoseLandmarker(variant, "IMAGE");
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  let hits = 0;

  try {
    const probeFracs = duration > 1.2 ? [0.12, 0.5, 0.85] : [0.2, 0.6];
    for (const frac of probeFracs) {
      await seekVideoElement(video, duration * frac);
      ctx.drawImage(video, 0, 0, pw, ph);
      const det = landmarker.detect(canvas);
      if (det.landmarks && det.landmarks.length > 0) {
        const lms = det.landmarks[0];
        for (const lm of lms) {
          if (lm.x >= 0 && lm.x <= 1 && lm.y >= 0 && lm.y <= 1) {
            if (lm.x < minX) minX = lm.x;
            if (lm.x > maxX) maxX = lm.x;
            if (lm.y < minY) minY = lm.y;
            if (lm.y > maxY) maxY = lm.y;
          }
        }
        hits++;
      }
    }
  } finally {
    landmarker.close();
  }

  if (hits === 0 || maxX - minX < 0.1 || maxY - minY < 0.1) {
    return null;
  }

  // Pad generously around the full pedal stroke so feet/head never clip
  const boxW = maxX - minX;
  const boxH = maxY - minY;
  const padX = Math.max(0.08, boxW * 0.24);
  const padY = Math.max(0.08, boxH * 0.22);

  let rx0 = Math.max(0, minX - padX);
  let ry0 = Math.max(0, minY - padY);
  let rx1 = Math.min(1, maxX + padX);
  let ry1 = Math.min(1, maxY + padY);

  // Only crop when it actually trims >= 18% of frame area (meaningful resolution gain)
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw * rh > 0.82) return null;

  return { x: rx0, y: ry0, w: rw, h: rh };
}

/**
 * Analyze a local video Blob entirely in the browser using MediaPipe Pose Landmarker (WASM/WebGL).
 * Uses automatic Rider ROI cropping for sharper knee/ankle/foot detection on low-res or wide shots.
 */
export async function analyzeVideoInBrowser(videoBlob, {
  variant = "heavy",
  sampleFps = 30,
  onProgress = null,
  signal = null,
} = {}) {
  if (onProgress) onProgress(0.02, "Loading video metadata...");
  const handle = await loadDetachedVideo(videoBlob);

  try {
    const { video, width, height, duration } = handle;
    if (!duration || duration <= 0 || !width || !height) {
      throw new Error("Video has invalid duration or dimensions.");
    }

    const fps = sampleFps;
    const frameCount = Math.max(1, Math.floor(duration * fps));

    if (onProgress) onProgress(0.05, `Loading MediaPipe (${variant}) & locating rider...`);
    const roi = await estimateRiderRoi(video, width, height, duration, variant);

    const cropPxW = roi ? Math.max(2, Math.round(roi.w * width)) : width;
    const cropPxH = roi ? Math.max(2, Math.round(roi.h * height)) : height;
    const scale = Math.min(1, 960 / Math.max(cropPxW, cropPxH));
    const infW = Math.max(2, Math.round(cropPxW * scale));
    const infH = Math.max(2, Math.round(cropPxH * scale));

    const infCanvas = document.createElement("canvas");
    infCanvas.width = infW;
    infCanvas.height = infH;
    const infCtx = infCanvas.getContext("2d", { willReadFrequently: false });

    // Full-frame fallback canvas in case ROI detection misses a frame
    const fullScale = Math.min(1, 720 / Math.max(width, height));
    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = Math.max(2, Math.round(width * fullScale));
    fullCanvas.height = Math.max(2, Math.round(height * fullScale));
    const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: false });

    const landmarker = await createPoseLandmarker(variant, "VIDEO", { outputSegmentationMasks: true });
    const fallbackLandmarker = roi
      ? await createPoseLandmarker(variant, "IMAGE", { outputSegmentationMasks: true })
      : null;

    const poses = new Array(frameCount);
    let lastTsMs = -1;

    try {
      for (let i = 0; i < frameCount; i++) {
        if (signal?.aborted) {
          throw new Error("Analysis cancelled.");
        }

        const tSec = i / fps;
        await seekVideoElement(video, tSec);

        if (roi) {
          infCtx.drawImage(
            video,
            roi.x * width,
            roi.y * height,
            roi.w * width,
            roi.h * height,
            0,
            0,
            infW,
            infH
          );
        } else {
          infCtx.drawImage(video, 0, 0, infW, infH);
        }

        let tsMs = Math.round(tSec * 1000);
        if (tsMs <= lastTsMs) tsMs = lastTsMs + 1;
        lastTsMs = tsMs;

        let det = landmarker.detectForVideo(infCanvas, tsMs);
        let usedRoi = roi;

        // If ROI missed the rider on this frame, retry once on full uncropped frame
        if ((!det.landmarks || det.landmarks.length === 0) && fallbackLandmarker) {
          fullCtx.drawImage(video, 0, 0, fullCanvas.width, fullCanvas.height);
          const fb = fallbackLandmarker.detect(fullCanvas);
          if (fb.landmarks && fb.landmarks.length > 0) {
            det = fb;
            usedRoi = null;
          }
        }

        if (det.landmarks && det.landmarks.length > 0) {
          const lms = det.landmarks[0];
          const nLm = lms[NOSE_INDEX];
          const [nx, ny] = mapFromRoi(nLm.x, nLm.y, usedRoi);

          let backContour = null;
          if (det.segmentationMasks && det.segmentationMasks.length > 0) {
            const segMask = det.segmentationMasks[0];
            try {
              backContour = extractBackContourFromMask(segMask, lms, usedRoi);
            } finally {
              // Critical: release WebGL/WASM segmentation texture on every frame!
              if (typeof segMask.close === "function") segMask.close();
            }
          }

          poses[i] = {
            frame: i,
            timestamp: Math.round(tSec * 10000) / 10000,
            left: extractSideMap(lms, LEFT_LANDMARKS, usedRoi),
            right: extractSideMap(lms, RIGHT_LANDMARKS, usedRoi),
            nose: {
              x: round5(nx),
              y: round5(ny),
              z: round5(nLm.z ?? 0),
              visibility: Math.round((nLm.visibility ?? 1) * 10000) / 10000,
            },
            back_contour: backContour,
            detected: true,
          };
        } else {
          if (det.segmentationMasks) {
            for (const m of det.segmentationMasks) {
              if (typeof m?.close === "function") m.close();
            }
          }
          poses[i] = {
            frame: i,
            timestamp: Math.round(tSec * 10000) / 10000,
            left: {},
            right: {},
            nose: null,
            back_contour: null,
            detected: false,
          };
        }

        if (onProgress && (i % 4 === 0 || i === frameCount - 1)) {
          const pct = 0.1 + 0.9 * ((i + 1) / frameCount);
          const roiTag = roi ? " (auto-zoomed)" : "";
          onProgress(pct, `Analyzing frame ${i + 1} / ${frameCount}${roiTag}...`);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } finally {
      landmarker.close();
      if (fallbackLandmarker) fallbackLandmarker.close();
    }

    return {
      metadata: {
        filename: videoBlob.name || "video.mp4",
        width,
        height,
        fps,
        frame_count: frameCount,
        duration: Math.round(duration * 1000) / 1000,
      },
      poses,
    };
  } finally {
    handle.release();
  }
}
