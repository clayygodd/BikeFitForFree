import {
  FIT_PRESETS,
  FLEXIBILITY_OPTIONS,
  PAIN_OPTIONS,
  compareSessionAnalytics,
  computeSessionAnalytics,
} from "../engine/analytics.js";
import { AngleChart } from "./chart.js";
import {
  createDemoVideoBlob,
  drawDemoBackdropFrame,
  generateDemoPoses,
} from "../engine/demo.js";
import {
  exportAnnotatedVideoInBrowser,
  exportCsvInBrowser,
  exportJsonInBrowser,
  exportSideBySidePng,
  exportSnapshotPngInBrowser,
  renderAnnotatedFrameToCanvas,
} from "../media/exporter.js";
import {
  JOINT_LABELS,
  applyUserCorrections,
  computeHorizonAngleDeg,
} from "../engine/geometry.js";
import { drawOverlay, hitTestJoint } from "./overlay.js";
import { analyzeVideoInBrowser } from "../media/pose_engine.js";
import { buildProcessedTracks, detectFacingSide } from "../engine/smoothing.js";
import * as storage from "../media/storage.js";

const TOUCH_DRAG_LIFT_PX = 38;

const state = {
  records: [],
  session: null,
  poses: [],
  videoBlob: null,
  videoObjectUrl: null,
  isCanvasDemo: false,
  demoPlaying: false,
  demoLastTick: 0,
  demoFrameFloat: 0,
  baseTracks: {},
  tracks: {},
  trackingQuality: null,
  analytics: null,
  currentFrame: 0,
  editMode: "keyframe", // "keyframe" | "offset" | "horizon"
  pinRadius: 12,
  hoveredJoint: null,
  draggingJoint: null,
  dragIsTouch: false,
  touchAnchor: null,
  dragStartOffset: null,
  dragStartNorm: null,
  horizonDraft: null,
  comparePoseKey: "bdc",
  compareCache: null,
  saveTimer: null,
  activeAbort: null,
};

const $ = (id) => document.getElementById(id);
const landingView = $("landing-view");
const workspaceView = $("workspace-view");
const sessionHeaderControls = $("session-header-controls");
const sessionNameInput = $("session-name-input");
const saveIndicator = $("save-indicator");
const dropzone = $("dropzone");
const fileInput = $("file-input");
const uploadModelSelect = $("upload-model-select");
const uploadFpsSelect = $("upload-fps-select");
const uploadProgressCard = $("upload-progress-card");
const uploadProgressLabel = $("upload-progress-label");
const uploadProgressPct = $("upload-progress-pct");
const uploadProgressFill = $("upload-progress-fill");
const sessionsGrid = $("sessions-grid");
const sessionCountBadge = $("session-count-badge");

const videoEl = $("video-el");
const demoCanvas = $("demo-canvas");
const demoCtx = demoCanvas.getContext("2d");
const overlayCanvas = $("overlay-canvas");
const overlayCtx = overlayCanvas.getContext("2d");
const canvasTooltip = $("canvas-tooltip");
const analyzingOverlay = $("analyzing-overlay");
const analyzingMsg = $("analyzing-msg");
const analyzingFill = $("analyzing-fill");

const frameScrubber = $("frame-scrubber");
const trimHighlight = $("trim-highlight");
const frameReadout = $("frame-readout");
const trimLabel = $("trim-label");
const btnPlay = $("btn-play");
const previewSpeed = $("preview-speed");

const chart = new AngleChart($("angle-chart"), (frame) => seekToFrame(frame));

function defaultDisplay() {
  return {
    show_shoulder: true,
    show_torso: true,
    show_hip: true,
    show_knee: true,
    show_foot: true,
    show_elbow: false,
    show_ankle: false,
    show_kops: false,
    show_orbit: false,
    show_back_contour: false,
    knee_convention: "extension",
    color_by_fit_zone: false,
    show_hud: false,
  };
}

function defaultRiderProfile() {
  return {
    flexibility: "average",
    pain_areas: [],
  };
}

function ensureSessionDefaults(s) {
  s.display = { ...defaultDisplay(), ...(s.display || {}) };
  s.rider_profile = { ...defaultRiderProfile(), ...(s.rider_profile || {}) };
  if (!Array.isArray(s.rider_profile.pain_areas)) s.rider_profile.pain_areas = [];
  if (!s.horizon) s.horizon = { p1: null, p2: null, angle_deg: 0 };
  if (!s.global_offsets) s.global_offsets = {};
  if (!s.keyframes) s.keyframes = {};
  return s;
}

function makeId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  }
  return Math.random().toString(16).slice(2, 12);
}

function showToast(msg, durationMs = 2800) {
  const el = $("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(el._timer);
  el._timer = setTimeout(() => {
    el.style.display = "none";
  }, durationMs);
}

function setSaveStatus(text, isSaving = false) {
  saveIndicator.textContent = text;
  saveIndicator.style.color = isSaving ? "#fbbf24" : "#4aee4a";
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function computeBundleFromRecord(rec) {
  const st = ensureSessionDefaults(rec.state);
  const poses = rec.poses || [];
  if (!poses.length) {
    return { state: st, baseTracks: {}, tracks: {}, analytics: null };
  }
  const { baseTracks, correctedTracks, trackingQuality } = buildProcessedTracks(
    poses,
    st.side,
    st.smoothing,
    st.video.fps,
    st.global_offsets || {},
    st.keyframes || {},
    { width: st.video.width, height: st.video.height }
  );
  const analytics = computeSessionAnalytics({
    correctedTracks,
    width: st.video.width,
    height: st.video.height,
    fps: st.video.fps,
    side: st.side,
    horizonDeg: st.horizon?.angle_deg || 0,
    trimStart: st.trim_start,
    trimEnd: st.trim_end,
    preset: st.preset,
    riderProfile: st.rider_profile,
    backContours: poses.map((p) => p.back_contour || null),
  });
  return { state: st, baseTracks, tracks: correctedTracks, trackingQuality, analytics };
}

function applyTheme(theme) {
  const mode = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = mode;
  try {
    localStorage.setItem("bikefit_theme", mode);
  } catch {
    // ignore private browsing storage errors
  }
  const btn = $("btn-theme-toggle");
  if (btn) {
    btn.textContent = mode === "light" ? "🌙" : "☀️";
    btn.title = mode === "light" ? "Switch to Night mode" : "Switch to Day mode";
    btn.setAttribute("aria-label", btn.title);
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", mode === "light" ? "#f1f5f9" : "#0b0f16");
  chart.render();
}

function initTheme() {
  let saved = "dark";
  try {
    saved = localStorage.getItem("bikefit_theme") || "dark";
  } catch {
    saved = "dark";
  }
  applyTheme(saved);
}

async function init() {
  initTheme();
  populatePresetSelect();
  renderPainChipsMarkup();
  bindEvents();
  await refreshSessionList();
}

function populatePresetSelect() {
  const sel = $("preset-select");
  sel.innerHTML = "";
  for (const [key, p] of Object.entries(FIT_PRESETS)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = p.label;
    sel.appendChild(opt);
  }
}

function renderPainChipsMarkup() {
  const wrap = $("pain-chips");
  wrap.innerHTML = "";
  for (const p of PAIN_OPTIONS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pain-chip";
    btn.dataset.pain = p.id;
    btn.textContent = p.label;
    btn.addEventListener("click", () => {
      if (!state.session) return;
      const areas = new Set(state.session.rider_profile.pain_areas || []);
      if (areas.has(p.id)) areas.delete(p.id);
      else areas.add(p.id);
      state.session.rider_profile.pain_areas = [...areas];
      syncInspectorControls();
      refreshAfterEdit(false);
      persistState(true);
    });
    wrap.appendChild(btn);
  }
}

async function refreshSessionList() {
  state.records = await storage.listSessionRecords();
  sessionCountBadge.textContent = `${state.records.length} session${state.records.length === 1 ? "" : "s"}`;
  renderSessionsGrid();
}

function renderSessionsGrid() {
  sessionsGrid.innerHTML = "";
  if (state.records.length === 0) {
    sessionsGrid.innerHTML = `<div class="muted-text">No saved sessions yet. Drop your first riding clip above or tap <strong>Try 1-Click Demo Session</strong>.</div>`;
    return;
  }

  for (const rec of state.records) {
    const s = ensureSessionDefaults(rec.state);
    const bundle = computeBundleFromRecord(rec);
    const sum = bundle.analytics?.summary || {};
    const dt = new Date(s.created_at).toLocaleString();

    const card = document.createElement("div");
    card.className = "session-card";
    card.innerHTML = `
      <div class="session-card-head">
        <div>
          <div class="session-card-title">
            ${escapeHtml(s.name)}
            ${s.is_demo ? '<span class="demo-pill">Demo</span>' : ""}
          </div>
          <div class="session-card-meta">${dt} · ${s.video.width}×${s.video.height} · ${s.video.duration.toFixed(1)}s</div>
        </div>
        <button class="btn btn-xs btn-ghost btn-danger" data-del="${s.session_id}" title="Delete session">✕</button>
      </div>
      <div class="session-card-stats">
        <div class="mini-stat"><span>BDC Knee</span><strong>${sum.bdc_knee?.mean != null ? sum.bdc_knee.mean + "°" : "--"}</strong></div>
        <div class="mini-stat"><span>TDC Hip</span><strong>${sum.tdc_hip?.mean != null ? sum.tdc_hip.mean + "°" : "--"}</strong></div>
        <div class="mini-stat"><span>Hip Bounce</span><strong>${sum.hip_bounce?.mean != null ? sum.hip_bounce.mean + "%" : "--"}</strong></div>
      </div>
    `;
    card.addEventListener("click", (ev) => {
      const delBtn = ev.target.closest("[data-del]");
      if (delBtn) {
        ev.stopPropagation();
        confirmDeleteSession(delBtn.dataset.del, s.name);
        return;
      }
      openSession(s.session_id);
    });
    sessionsGrid.appendChild(card);
  }
}

async function confirmDeleteSession(id, name) {
  if (!confirm(`Delete session "${name}" from browser storage?`)) return;
  await storage.deleteSessionRecord(id);
  if (state.session?.session_id === id) {
    showLanding();
  }
  await refreshSessionList();
  showToast("Session deleted.");
}

function releaseActiveVideoUrl() {
  if (state.videoObjectUrl) {
    URL.revokeObjectURL(state.videoObjectUrl);
    state.videoObjectUrl = null;
  }
}

function pausePlayback() {
  videoEl.pause();
  state.demoPlaying = false;
  btnPlay.textContent = "▶";
}

function showLanding() {
  pausePlayback();
  releaseActiveVideoUrl();
  state.session = null;
  state.poses = [];
  state.videoBlob = null;
  state.isCanvasDemo = false;
  landingView.style.display = "block";
  workspaceView.style.display = "none";
  sessionHeaderControls.style.display = "none";
  refreshSessionList();
}

function showWorkspace() {
  landingView.style.display = "none";
  workspaceView.style.display = "grid";
  sessionHeaderControls.style.display = "flex";
}

async function handleTryDemo() {
  const btn = $("btn-try-demo");
  btn.disabled = true;
  uploadProgressCard.style.display = "block";
  uploadProgressLabel.textContent = "Generating 90 RPM road cyclist demo...";
  uploadProgressPct.textContent = "35%";
  uploadProgressFill.style.width = "35%";

  try {
    const { metadata, poses } = generateDemoPoses({
      fps: 30,
      durationSec: 4.0,
      rpm: 90,
      width: 960,
      height: 540,
      side: "left",
    });

    uploadProgressLabel.textContent = "Rendering animated demo video...";
    uploadProgressPct.textContent = "70%";
    uploadProgressFill.style.width = "70%";
    const videoBlob = await createDemoVideoBlob(poses, {
      width: metadata.width,
      height: metadata.height,
      fps: metadata.fps,
      side: "left",
    });

    const sessionId = makeId();
    const demoState = ensureSessionDefaults({
      session_id: sessionId,
      name: "Demo — Road Cyclist (90 RPM)",
      created_at: new Date().toISOString(),
      status: "ready",
      is_demo: true,
      model_variant: "heavy",
      video: metadata,
      detected_side: "left",
      side: "left",
      trim_start: 0,
      trim_end: Math.max(0, metadata.frame_count - 1),
      smoothing: 5,
      horizon: { p1: null, p2: null, angle_deg: 0 },
      preset: "road_endurance",
      display: defaultDisplay(),
      rider_profile: defaultRiderProfile(),
      global_offsets: {},
      keyframes: {},
      notes: "Interactive demo session — try dragging any green dot, toggling KOPS/Orbit, or testing flexibility & pain chips!",
    });

    await storage.saveSessionRecord({ state: demoState, poses, videoBlob });
    uploadProgressCard.style.display = "none";
    await openSession(sessionId, true);
    showToast("Demo ready! Drag any green joint dot or jump to BDC / TDC / 3 o'clock.");
  } catch (err) {
    uploadProgressCard.style.display = "none";
    showToast(`Demo error: ${err.message}`, 4500);
  } finally {
    btn.disabled = false;
  }
}

async function handleFileUpload(file) {
  if (!file) return;
  if (state.activeAbort) state.activeAbort.abort();
  state.activeAbort = new AbortController();

  uploadProgressCard.style.display = "block";
  uploadProgressLabel.textContent = `Loading ${file.name}...`;
  uploadProgressPct.textContent = "2%";
  uploadProgressFill.style.width = "2%";

  try {
    const variant = uploadModelSelect.value;
    const sampleFps = parseInt(uploadFpsSelect.value, 10) || 30;

    const { metadata, poses } = await analyzeVideoInBrowser(file, {
      variant,
      sampleFps,
      signal: state.activeAbort.signal,
      onProgress: (frac, msg) => {
        const pct = Math.max(2, Math.min(100, Math.round(frac * 100)));
        uploadProgressLabel.textContent = msg;
        uploadProgressPct.textContent = `${pct}%`;
        uploadProgressFill.style.width = `${pct}%`;
      },
    });

    const detectedSide = detectFacingSide(poses);
    const sessionId = makeId();
    const cleanName = file.name.replace(/\.[^.]+$/, "").trim() || `Session ${sessionId}`;
    const newState = ensureSessionDefaults({
      session_id: sessionId,
      name: cleanName,
      created_at: new Date().toISOString(),
      status: "ready",
      is_demo: false,
      model_variant: variant,
      video: metadata,
      detected_side: detectedSide,
      side: detectedSide,
      trim_start: 0,
      trim_end: Math.max(0, metadata.frame_count - 1),
      smoothing: 7,
      horizon: { p1: null, p2: null, angle_deg: 0 },
      preset: "road_endurance",
      display: defaultDisplay(),
      rider_profile: defaultRiderProfile(),
      global_offsets: {},
      keyframes: {},
      notes: "",
    });

    uploadProgressLabel.textContent = "Saving session to browser storage...";
    await storage.saveSessionRecord({ state: newState, poses, videoBlob: file });
    uploadProgressCard.style.display = "none";
    await openSession(sessionId, true);
    showToast("Analysis complete! Jumped to best BDC frame.");
  } catch (err) {
    uploadProgressCard.style.display = "none";
    if (err.message !== "Analysis cancelled.") {
      showToast(`Error: ${err.message}`, 5000);
    } else {
      showToast("Analysis cancelled.");
    }
  } finally {
    state.activeAbort = null;
  }
}

async function openSession(sessionId, jumpBestBdc = false) {
  const rec = await storage.loadSessionRecord(sessionId);
  if (!rec || (!rec.videoBlob && !rec.state?.is_demo)) {
    showToast("Could not load saved video from browser storage.");
    return;
  }

  pausePlayback();
  showWorkspace();
  analyzingOverlay.style.display = "none";
  releaseActiveVideoUrl();

  state.session = ensureSessionDefaults(rec.state);
  state.poses = rec.poses || [];
  state.videoBlob = rec.videoBlob || null;
  state.isCanvasDemo = !state.videoBlob && Boolean(state.session.is_demo);

  recomputeFullAnalytics();
  sessionNameInput.value = state.session.name;
  frameScrubber.min = 0;
  frameScrubber.max = Math.max(0, state.session.video.frame_count - 1);

  const initialFrame =
    jumpBestBdc && state.analytics?.best_bdc_frame != null
      ? state.analytics.best_bdc_frame
      : (state.analytics?.best_bdc_frame ?? state.session.trim_start ?? 0);
  state.currentFrame = initialFrame;
  state.demoFrameFloat = initialFrame;

  if (state.isCanvasDemo) {
    videoEl.style.display = "none";
    videoEl.removeAttribute("src");
    demoCanvas.style.display = "block";
    demoCanvas.width = state.session.video.width || 960;
    demoCanvas.height = state.session.video.height || 540;
    requestAnimationFrame(() => {
      syncCanvasSize();
      renderCurrentFrame();
    });
  } else {
    demoCanvas.style.display = "none";
    videoEl.style.display = "block";
    state.videoObjectUrl = URL.createObjectURL(state.videoBlob);
    videoEl.src = state.videoObjectUrl;
    videoEl.playbackRate = parseFloat(previewSpeed.value);
    videoEl.onloadedmetadata = () => {
      syncCanvasSize();
      seekToFrame(initialFrame);
      renderCurrentFrame();
    };
  }

  // Hide re-run MediaPipe button on synthetic demo sessions
  const showReanalyze = !state.session.is_demo;
  $("reanalyze-divider").style.display = showReanalyze ? "block" : "none";
  $("reanalyze-section").style.display = showReanalyze ? "block" : "none";

  syncInspectorControls();
  updateTrimVisuals();
  renderAnalyticsPanel();
  renderCorrectionsSummary();
  updateHorizonUI();
  updateChartData();
  renderCurrentFrame();
}

function recomputeFullAnalytics() {
  if (!state.session) return;
  const { baseTracks, tracks, trackingQuality, analytics } = computeBundleFromRecord({
    state: state.session,
    poses: state.poses,
  });
  state.baseTracks = baseTracks;
  state.tracks = tracks;
  state.trackingQuality = trackingQuality || null;
  state.analytics = analytics;
}

function recomputeCorrectedAndAnalytics() {
  if (!state.session) return;
  state.tracks = applyUserCorrections(
    state.baseTracks,
    state.session.global_offsets || {},
    state.session.keyframes || {}
  );
  state.analytics = computeSessionAnalytics({
    correctedTracks: state.tracks,
    width: state.session.video.width,
    height: state.session.video.height,
    fps: state.session.video.fps,
    side: state.session.side,
    horizonDeg: state.session.horizon?.angle_deg || 0,
    trimStart: state.session.trim_start,
    trimEnd: state.session.trim_end,
    preset: state.session.preset,
    riderProfile: state.session.rider_profile,
    backContours: (state.poses || []).map((p) => p.back_contour || null),
  });
}

function updateChartData() {
  if (!state.session) return;
  chart.setData({
    analytics: state.analytics,
    currentFrame: state.currentFrame,
    trimStart: state.session.trim_start,
    trimEnd: state.session.trim_end,
  });
}

function persistState(immediate = false) {
  if (!state.session) return;
  setSaveStatus("Saving...", true);
  clearTimeout(state.saveTimer);
  const run = async () => {
    try {
      await storage.updateSessionState(state.session.session_id, state.session);
      setSaveStatus("Saved locally", false);
    } catch (err) {
      setSaveStatus("Save failed", true);
      showToast(`Storage error: ${err.message}`);
    }
  };
  if (immediate) run();
  else state.saveTimer = setTimeout(run, 300);
}

function syncInspectorControls() {
  const s = state.session;
  if (!s) return;

  $("preset-select").value = s.preset;
  $("preset-desc").textContent = FIT_PRESETS[s.preset]?.description || "";
  $("session-notes").value = s.notes || "";

  const flex = s.rider_profile?.flexibility || "average";
  document.querySelectorAll("#flexibility-group .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === flex);
  });
  const flexOpt = FLEXIBILITY_OPTIONS.find((o) => o.id === flex);
  $("flex-hint").textContent = flexOpt ? `(${flexOpt.hint})` : "";

  const activePains = new Set(s.rider_profile?.pain_areas || []);
  document.querySelectorAll("#pain-chips .pain-chip").forEach((btn) => {
    btn.classList.toggle("active", activePains.has(btn.dataset.pain));
  });

  $("chk-shoulder").checked = s.display.show_shoulder;
  $("chk-torso").checked = s.display.show_torso;
  $("chk-hip").checked = s.display.show_hip;
  $("chk-knee").checked = s.display.show_knee;
  $("chk-foot").checked = s.display.show_foot;
  $("chk-elbow").checked = s.display.show_elbow;
  $("chk-ankle").checked = s.display.show_ankle;
  $("chk-kops").checked = Boolean(s.display.show_kops);
  $("chk-orbit").checked = Boolean(s.display.show_orbit);
  $("chk-back-contour").checked = Boolean(s.display.show_back_contour);
  $("chk-fit-colors").checked = s.display.color_by_fit_zone;
  $("chk-hud").checked = s.display.show_hud;

  document.querySelectorAll("#knee-conv-group .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === s.display.knee_convention);
  });
  document.querySelectorAll("#side-group .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.val === s.side);
  });
  $("detected-side-hint").textContent = `(auto: ${s.detected_side})`;
  $("smoothing-slider").value = s.smoothing;
  $("smoothing-val").textContent = s.smoothing;
  $("reanalyze-model").value = s.model_variant || "heavy";
}

function updateTrimVisuals() {
  const s = state.session;
  if (!s) return;
  const maxF = Math.max(1, s.video.frame_count - 1);
  const leftPct = (s.trim_start / maxF) * 100;
  const rightPct = (s.trim_end / maxF) * 100;
  trimHighlight.style.left = `${leftPct}%`;
  trimHighlight.style.width = `${Math.max(1, rightPct - leftPct)}%`;
  trimLabel.textContent = `Trim: F${s.trim_start}–F${s.trim_end}`;
}

function updateHorizonUI() {
  const h = state.session?.horizon;
  const deg = h?.angle_deg || 0;
  const badge = $("horizon-badge");
  const clearBtn = $("btn-clear-horizon");
  if (h?.p1 && h?.p2) {
    badge.style.display = "inline-block";
    badge.textContent = `Tilt: ${deg >= 0 ? "+" : ""}${deg.toFixed(1)}°`;
    clearBtn.style.display = "inline-block";
  } else {
    badge.style.display = state.editMode === "horizon" ? "inline-block" : "none";
    badge.textContent = "Click 2 level points";
    clearBtn.style.display = "none";
  }
}

function renderAnalyticsPanel() {
  const an = state.analytics;
  const tq = state.trackingQuality;
  const grid = $("metrics-grid");
  const cuesList = $("cues-list");
  const trackBanner = $("tracking-quality-banner");
  const varBanner = $("variance-banner");
  const disclaimerEl = $("medical-disclaimer");

  if (!an || !an.summary) {
    grid.innerHTML = `<div class="muted-text">Waiting for pose data...</div>`;
    cuesList.innerHTML = "";
    trackBanner.style.display = "none";
    varBanner.style.display = "none";
    disclaimerEl.style.display = "none";
    return;
  }

  const cad = an.cadence_rpm != null ? `${an.cadence_rpm} RPM` : "-- RPM";
  $("cadence-pill").textContent = `${cad} · ${an.stroke_count} strokes`;

  const footPitchStd = (an.stroke_count || 0) >= 3 ? (an.summary.bdc_foot?.std ?? 0) : 0;
  const kopsStd = (an.stroke_count || 0) >= 3 ? (an.summary.kops_offset?.std ?? 0) : 0;
  const footStrokeUnstable = footPitchStd >= 5.0 || kopsStd >= 6.5;
  const effectiveFootWarning = Boolean(tq?.foot_warning || footStrokeUnstable);

  const qualityMsgs = [];
  if (tq?.cropped_upper_warning) {
    qualityMsgs.push(
      "Torso & shoulder angles may not be accurate because your upper body is partly out of frame. Try moving the camera back so your whole body fits in view."
    );
  }
  if (tq?.leg_warning) {
    qualityMsgs.push(
      "Knee & ankle angles may not be accurate because heavy motion blur or leg overlap was detected. Drag any off-target pins on BDC/TDC frames, or refilm with brighter lighting or 60 fps."
    );
  }
  if (effectiveFootWarning) {
    if (tq?.cropped_feet_warning) {
      qualityMsgs.push(
        "Foot angles & KOPS may not be accurate because your feet are partly cut off at the frame edge. Move the camera back so your full bike fits in frame, or hide Foot Pitch below."
      );
    } else {
      qualityMsgs.push(
        "Foot angles & KOPS may not be accurate because motion blur or low shoe contrast was detected. Drag the heel/toe pins on BDC & 3 o'clock frames to adjust them, hide Foot Pitch below, or refilm with brighter light and contrasting shoes."
      );
    }
  } else if (tq?.foot_confidence === "medium") {
    qualityMsgs.push(
      "Foot angles & KOPS may be slightly off because mild shoe blur was detected. Double-check the heel & toe pins on BDC and 3 o'clock frames."
    );
  }

  if (qualityMsgs.length > 0) {
    trackBanner.style.display = "block";
    const hideFootBtn =
      effectiveFootWarning && state.session?.display?.show_foot
        ? `<div class="banner-actions"><button type="button" id="btn-banner-hide-foot" class="btn btn-xs btn-ghost">Hide Foot Pitch Overlay</button></div>`
        : "";
    trackBanner.innerHTML = `<div>⚠ ${escapeHtml(qualityMsgs.join(" "))}</div>${hideFootBtn}`;
    const btnHide = $("btn-banner-hide-foot");
    if (btnHide) {
      btnHide.addEventListener("click", () => {
        if (!state.session) return;
        state.session.display.show_foot = false;
        syncInspectorControls();
        renderAnalyticsPanel();
        renderCurrentFrame();
        persistState(true);
        showToast("Foot pitch hidden from overlay (you can re-enable it in Overlay & Pose).");
      });
    }
  } else {
    trackBanner.style.display = "none";
    trackBanner.innerHTML = "";
  }

  const nonFootHighVar = (an.high_variance_metrics || []).filter(
    (m) => !(effectiveFootWarning && m === "bdc_foot")
  );
  if (nonFootHighVar.length > 0) {
    varBanner.style.display = "block";
    varBanner.textContent =
      "Some angles may not be accurate because they change a lot between pedal strokes. Use Set In / Set Out to trim unsteady start/end frames, or drag any drifting pins.";
  } else {
    varBanner.style.display = "none";
  }

  if (an.show_medical_disclaimer) {
    disclaimerEl.style.display = "block";
    disclaimerEl.textContent = an.medical_disclaimer;
  } else {
    disclaimerEl.style.display = "none";
  }

  const isFlex = state.session.display.knee_convention === "flexion";
  const ranges = an.preset_ranges || {};
  const showStd = (an.stroke_count || 0) >= 2;

  const fmtTarget = (key, unit = "°", flip180 = false) => {
    const r = ranges[key];
    if (!r) return "";
    if (key === "hip_bounce") return `Target: < ${r[2].toFixed(1)}%`;
    if (key === "back_roundness") return `Neutral: ${r[1].toFixed(0)}–${r[2].toFixed(0)}%`;
    if (key === "kops_offset") return `Target: ${r[1]}% to +${r[2]}%`;
    if (flip180) return `Target: ${(180 - r[2]).toFixed(0)}–${(180 - r[1]).toFixed(0)}°`;
    return `Target: ${r[1].toFixed(0)}–${r[2].toFixed(0)}${unit}`;
  };

  const fmtSigned = (v, unit) => {
    if (v === null || v === undefined) return "--";
    if (unit === "%" && v > 0) return `+${v.toFixed(1)}%`;
    return `${v.toFixed(1)}${unit}`;
  };

  const kStat = isFlex ? an.summary.bdc_knee_flexion : an.summary.bdc_knee;
  const cards = [
    {
      label: isFlex ? "BDC Knee (Flexion)" : "BDC Knee (Ext)",
      stat: kStat,
      unit: "°",
      signed: false,
      zone: an.zones.bdc_knee,
      target: fmtTarget("bdc_knee", "°", isFlex),
    },
    {
      label: "TDC Hip (Closed)",
      stat: an.summary.tdc_hip,
      unit: "°",
      signed: false,
      zone: an.zones.tdc_hip,
      target: fmtTarget("tdc_hip"),
    },
    {
      label: "Hip Stability (Bounce)",
      stat: an.summary.hip_bounce,
      unit: "%",
      signed: false,
      zone: an.zones.hip_bounce,
      target: fmtTarget("hip_bounce", "%"),
    },
    {
      label: "3 o'clock KOPS",
      stat: an.summary.kops_offset,
      unit: "%",
      signed: true,
      zone: an.zones.kops_offset,
      target: fmtTarget("kops_offset", "%"),
      estWarn: Boolean(effectiveFootWarning || tq?.foot_confidence === "medium"),
    },
    {
      label: "Torso Angle",
      stat: an.summary.torso,
      unit: "°",
      signed: false,
      zone: an.zones.torso,
      target: fmtTarget("torso"),
    },
    {
      label: "Shoulder Angle",
      stat: an.summary.shoulder,
      unit: "°",
      signed: false,
      zone: an.zones.shoulder,
      target: fmtTarget("shoulder"),
    },
    {
      label: "BDC Foot Pitch",
      stat: an.summary.bdc_foot,
      unit: "°",
      signed: false,
      zone: an.zones.bdc_foot,
      target: fmtTarget("bdc_foot"),
      estWarn: Boolean(effectiveFootWarning || tq?.foot_confidence === "medium"),
    },
    {
      label: "Elbow Angle",
      stat: an.summary.elbow,
      unit: "°",
      signed: false,
      zone: an.zones.elbow,
      target: fmtTarget("elbow"),
    },
  ];
  if (an.summary.back_roundness?.mean != null) {
    cards.splice(4, 0, {
      label: "Back Posture (Arch)",
      stat: an.summary.back_roundness,
      unit: "%",
      signed: false,
      zone: an.zones.back_roundness,
      target: fmtTarget("back_roundness", "%"),
    });
  }

  grid.innerHTML = cards
    .map((c) => {
      const val = c.stat?.mean;
      const std = c.stat?.std;
      const highVar = Boolean(c.stat?.high_variance);
      const valTxt = c.signed ? fmtSigned(val, c.unit) : (val != null ? `${val.toFixed(1)}${c.unit}` : "--");
      const stdTxt = showStd && std != null ? `± ${std.toFixed(1)}${c.unit}` : "";
      const warnTag = c.estWarn
        ? `<span class="metric-var-warn" title="Foot tracking may be inaccurate — drag heel/toe pins on BDC & 3 o'clock frames to adjust.">⚠ Check pins</span>`
        : highVar
          ? `<span class="metric-var-warn" title="Changes a lot between pedal strokes — trim unsteady start/end frames or check pins.">⚠ Unsteady</span>`
          : "";
      return `
        <div class="metric-box zone-${c.zone || "neutral"}">
          <div class="metric-label"><span>${c.label}</span>${warnTag}</div>
          <div class="metric-value-row">
            <span class="metric-value">${valTxt}</span>
            ${stdTxt ? `<span class="metric-std">${stdTxt}</span>` : ""}
          </div>
          <div class="metric-target">${c.target}</div>
        </div>`;
    })
    .join("");

  cuesList.innerHTML = (an.cues || [])
    .map((c) => {
      const painPill =
        c.painMatch && c.painLabels?.length
          ? `<span class="cue-pain-tag">Matches: ${escapeHtml(c.painLabels.join(", "))}</span>`
          : "";
      return `
        <div class="cue-item zone-${c.status}">
          <div class="cue-head">
            <span class="cue-step">${escapeHtml(c.stepLabel || "")}</span>
            ${painPill}
          </div>
          <strong>${escapeHtml(c.metric)}</strong>
          ${escapeHtml(c.message)}
        </div>`;
    })
    .join("");
}

function renderCorrectionsSummary() {
  const s = state.session;
  const el = $("corrections-summary");
  if (!s) return;
  const parts = [];
  for (const [j, off] of Object.entries(s.global_offsets || {})) {
    if (Math.abs(off.x) > 1e-4 || Math.abs(off.y) > 1e-4) {
      const pxX = Math.round(off.x * s.video.width);
      const pxY = Math.round(off.y * s.video.height);
      parts.push(`<div><strong>${JOINT_LABELS[j] || j}</strong> offset: (${pxX}px, ${pxY}px)</div>`);
    }
  }
  for (const [j, pins] of Object.entries(s.keyframes || {})) {
    if (pins.length > 0) {
      const fList = pins.map((p) => `F${p.frame}`).join(", ");
      parts.push(`<div><strong>${JOINT_LABELS[j] || j}</strong> pins: ${fList}</div>`);
    }
  }
  el.innerHTML = parts.length
    ? parts.join("")
    : "No manual offsets or keyframe pins yet. Drag any green dot on the video to adjust.";
}

function syncCanvasSize() {
  const mediaEl = state.isCanvasDemo ? demoCanvas : videoEl;
  const rect = mediaEl.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;
  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (overlayCanvas.width !== targetW || overlayCanvas.height !== targetH) {
    overlayCanvas.width = targetW;
    overlayCanvas.height = targetH;
  }
}

function getJointsAtFrame(frame) {
  const out = {};
  for (const [joint, arr] of Object.entries(state.tracks || {})) {
    if (arr && arr.length > 0) {
      const idx = Math.max(0, Math.min(arr.length - 1, frame));
      out[joint] = arr[idx];
    }
  }
  return out;
}

function renderCurrentFrame() {
  if (!state.session) return;
  syncCanvasSize();
  const dpr = window.devicePixelRatio || 1;
  const w = overlayCanvas.width / dpr;
  const h = overlayCanvas.height / dpr;
  if (w < 10 || h < 10) return;

  const s = state.session;
  const f = state.currentFrame;
  const joints = getJointsAtFrame(f);

  if (state.isCanvasDemo) {
    drawDemoBackdropFrame(demoCtx, demoCanvas.width, demoCanvas.height, joints, s.side);
  }

  const bdcSet = state.analytics?.bdc_frames || [];
  const tdcSet = state.analytics?.tdc_frames || [];
  const threeSet = state.analytics?.three_oclock_frames || [];
  let badge = null;
  if (bdcSet.some((b) => Math.abs(b - f) <= 1)) badge = "BDC";
  else if (tdcSet.some((t) => Math.abs(t - f) <= 1)) badge = "TDC";
  else if (threeSet.some((t3) => Math.abs(t3 - f) <= 1)) badge = "3:00";

  const pinnedOnFrame = new Set();
  for (const [j, pins] of Object.entries(s.keyframes || {})) {
    if (pins.some((p) => p.frame === f)) pinnedOnFrame.add(j);
  }

  const lowConfOnFrame = new Set();
  const lcf = state.trackingQuality?.low_conf_frames;
  if (lcf) {
    for (const [j, list] of Object.entries(lcf)) {
      if (Array.isArray(list) && list.includes(f)) lowConfOnFrame.add(j);
    }
  }

  overlayCtx.save();
  overlayCtx.scale(dpr, dpr);
  drawOverlay(overlayCtx, {
    width: w,
    height: h,
    jointsNorm: joints,
    side: s.side,
    horizon: s.horizon,
    display: s.display,
    presetRanges: state.analytics?.preset_ranges,
    phaseBadge: badge,
    timestampSec: s.video.fps > 0 ? f / s.video.fps : 0,
    hoveredJoint: state.hoveredJoint,
    draggingJoint: state.draggingJoint,
    pinnedJointsOnFrame: pinnedOnFrame,
    lowConfJointsOnFrame: lowConfOnFrame,
    horizonDraft: state.horizonDraft,
    editMode: state.editMode,
    ankleOrbit: state.analytics?.ankle_orbit || null,
    backContour: state.poses?.[f]?.back_contour || null,
    touchAnchor: state.dragIsTouch ? state.touchAnchor : null,
  });
  overlayCtx.restore();

  frameScrubber.value = f;
  const ts = s.video.fps > 0 ? f / s.video.fps : 0;
  frameReadout.textContent = `F ${f} / ${Math.max(0, s.video.frame_count - 1)} · ${ts.toFixed(2)}s${badge ? " · " + badge : ""}`;
  chart.setCurrentFrame(f);
}

function seekToFrame(frame) {
  if (!state.session) return;
  const maxF = Math.max(0, state.session.video.frame_count - 1);
  const clamped = Math.max(0, Math.min(maxF, Math.round(frame)));
  state.currentFrame = clamped;
  state.demoFrameFloat = clamped;
  if (!state.isCanvasDemo) {
    const fps = state.session.video.fps || 30;
    const targetTime = Math.min((videoEl.duration || 9999) - 0.001, clamped / fps);
    if (Number.isFinite(targetTime) && targetTime >= 0) {
      videoEl.currentTime = targetTime;
    }
  }
  renderCurrentFrame();
}

function startVideoSyncLoop() {
  const onTick = (now) => {
    if (state.session) {
      if (state.isCanvasDemo && state.demoPlaying) {
        const dtSec = Math.min(0.1, (now - (state.demoLastTick || now)) / 1000);
        state.demoLastTick = now;
        const fps = state.session.video.fps || 30;
        const rate = parseFloat(previewSpeed.value) || 1;
        state.demoFrameFloat += dtSec * fps * rate;
        const t0 = state.session.trim_start || 0;
        const t1 = state.session.trim_end || (state.session.video.frame_count - 1);
        if (state.demoFrameFloat > t1) state.demoFrameFloat = t0;
        const f = Math.floor(state.demoFrameFloat);
        if (f !== state.currentFrame) {
          state.currentFrame = f;
          renderCurrentFrame();
        }
      } else if (!state.isCanvasDemo && !videoEl.paused) {
        const fps = state.session.video.fps || 30;
        const f = Math.min(
          state.session.video.frame_count - 1,
          Math.max(0, Math.round(videoEl.currentTime * fps))
        );
        if (f !== state.currentFrame) {
          state.currentFrame = f;
          renderCurrentFrame();
        }
        if (f >= state.session.trim_end && state.session.trim_end > state.session.trim_start) {
          seekToFrame(state.session.trim_start);
        }
      }
    }
    requestAnimationFrame(onTick);
  };
  requestAnimationFrame(onTick);
}

function refreshAfterEdit(fullSmooth = false) {
  if (fullSmooth) recomputeFullAnalytics();
  else recomputeCorrectedAndAnalytics();
  renderAnalyticsPanel();
  renderCorrectionsSummary();
  updateChartData();
  renderCurrentFrame();
}

function bindEvents() {
  $("btn-home").addEventListener("click", showLanding);
  $("btn-theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
  });
  $("btn-sessions-drawer").addEventListener("click", showLanding);
  $("btn-new-upload").addEventListener("click", () => {
    showLanding();
    fileInput.click();
  });

  $("btn-try-demo").addEventListener("click", (ev) => {
    ev.stopPropagation();
    handleTryDemo();
  });

  $("btn-cancel-analysis").addEventListener("click", () => state.activeAbort?.abort());
  $("btn-cancel-reanalyze").addEventListener("click", () => state.activeAbort?.abort());

  dropzone.addEventListener("click", (ev) => {
    if (ev.target.closest("#upload-options-bar") || ev.target.closest("#demo-cta-row")) return;
    fileInput.click();
  });
  dropzone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropzone.classList.remove("dragover");
    const file = ev.dataTransfer.files?.[0];
    if (file) handleFileUpload(file);
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.[0]) {
      handleFileUpload(fileInput.files[0]);
      fileInput.value = "";
    }
  });

  sessionNameInput.addEventListener("change", () => {
    const val = sessionNameInput.value.trim();
    if (val && state.session) {
      state.session.name = val;
      persistState(true);
    }
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll(".tool-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tool-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.editMode = btn.dataset.mode;
      state.horizonDraft = null;
      $("pin-radius-wrap").style.display = state.editMode === "keyframe" ? "inline-flex" : "none";
      updateHorizonUI();
      renderCurrentFrame();
    });
  });

  $("pin-radius-input").addEventListener("input", (ev) => {
    state.pinRadius = parseInt(ev.target.value, 10);
    $("pin-radius-val").textContent = `${state.pinRadius}f`;
  });

  $("btn-clear-frame-pins").addEventListener("click", () => {
    if (!state.session) return;
    const f = state.currentFrame;
    const kf = state.session.keyframes || {};
    let removed = 0;
    for (const j of Object.keys(kf)) {
      const before = kf[j].length;
      kf[j] = kf[j].filter((p) => p.frame !== f);
      removed += before - kf[j].length;
      if (kf[j].length === 0) delete kf[j];
    }
    if (removed > 0) {
      refreshAfterEdit(false);
      persistState(true);
      showToast(`Removed ${removed} pin(s) on frame ${f}.`);
    } else {
      showToast("No keyframe pins on this frame.");
    }
  });

  $("btn-reset-edits").addEventListener("click", () => {
    if (!state.session) return;
    state.session.global_offsets = {};
    state.session.keyframes = {};
    refreshAfterEdit(false);
    persistState(true);
    showToast("Reset all manual joint edits.");
  });

  $("btn-clear-horizon").addEventListener("click", () => {
    if (!state.session) return;
    state.horizonDraft = null;
    state.session.horizon = { p1: null, p2: null, angle_deg: 0 };
    updateHorizonUI();
    refreshAfterEdit(false);
    persistState(true);
    showToast("Horizon tilt reset to 0.0°.");
  });

  // Canvas pointer interactions (Mouse + Touch-lift offset)
  overlayCanvas.addEventListener("pointerdown", (ev) => {
    if (!state.session) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const isTouch = ev.pointerType === "touch";
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;
    const nx = Math.max(0, Math.min(1, cx / rect.width));
    const ny = Math.max(0, Math.min(1, cy / rect.height));

    if (state.editMode === "horizon") {
      if (!state.horizonDraft || state.horizonDraft.p2) {
        state.horizonDraft = { p1: { x: nx, y: ny }, p2: null };
        renderCurrentFrame();
        showToast("Now tap/click a second point along the same horizontal edge.");
      } else {
        const p1 = state.horizonDraft.p1;
        const p2 = { x: nx, y: ny };
        const deg = computeHorizonAngleDeg(p1, p2, state.session.video.width, state.session.video.height);
        state.session.horizon = { p1, p2, angle_deg: Number(deg.toFixed(2)) };
        state.horizonDraft = null;
        updateHorizonUI();
        refreshAfterEdit(false);
        persistState(true);
        showToast(`Horizon leveled (${deg >= 0 ? "+" : ""}${deg.toFixed(1)}° camera tilt).`);
      }
      return;
    }

    const joints = getJointsAtFrame(state.currentFrame);
    const hit = hitTestJoint(joints, cx, cy, rect.width, rect.height, { isTouch });
    if (hit) {
      pausePlayback();
      state.draggingJoint = hit;
      state.dragIsTouch = isTouch;
      state.touchAnchor = isTouch ? { x: nx, y: ny } : null;
      const liftedY = isTouch ? Math.max(0, Math.min(1, (cy - TOUCH_DRAG_LIFT_PX) / rect.height)) : ny;
      state.dragStartNorm = { x: nx, y: liftedY };
      const curOff = state.session.global_offsets?.[hit] || { x: 0, y: 0 };
      state.dragStartOffset = { x: curOff.x, y: curOff.y };
      overlayCanvas.setPointerCapture(ev.pointerId);
      renderCurrentFrame();
    }
  });

  overlayCanvas.addEventListener("pointermove", (ev) => {
    if (!state.session) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const isTouch = ev.pointerType === "touch";
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;
    const nx = Math.max(0, Math.min(1, cx / rect.width));
    const ny = Math.max(0, Math.min(1, cy / rect.height));

    if (state.editMode === "horizon") {
      if (state.horizonDraft && !state.horizonDraft.p2) {
        state.horizonDraft.p2 = { x: nx, y: ny };
        renderCurrentFrame();
        state.horizonDraft.p2 = null;
      }
      canvasTooltip.style.display = "none";
      return;
    }

    if (state.draggingJoint) {
      const j = state.draggingJoint;
      const placeY = state.dragIsTouch
        ? Math.max(0, Math.min(1, (cy - TOUCH_DRAG_LIFT_PX) / rect.height))
        : ny;
      if (state.dragIsTouch) {
        state.touchAnchor = { x: nx, y: ny };
      }

      if (state.editMode === "offset") {
        const dx = nx - state.dragStartNorm.x;
        const dy = placeY - state.dragStartNorm.y;
        state.session.global_offsets[j] = {
          x: state.dragStartOffset.x + dx,
          y: state.dragStartOffset.y + dy,
        };
      } else {
        const kf = state.session.keyframes;
        if (!kf[j]) kf[j] = [];
        const existing = kf[j].find((p) => p.frame === state.currentFrame);
        if (existing) {
          existing.x = nx;
          existing.y = placeY;
          existing.radius = state.pinRadius;
        } else {
          kf[j].push({ frame: state.currentFrame, x: nx, y: placeY, radius: state.pinRadius });
        }
      }
      state.tracks = applyUserCorrections(
        state.baseTracks,
        state.session.global_offsets,
        state.session.keyframes
      );
      renderCurrentFrame();
      renderCorrectionsSummary();
      canvasTooltip.style.display = "block";
      canvasTooltip.style.left = `${Math.min(rect.width - 140, Math.max(8, cx + 12))}px`;
      canvasTooltip.style.top = `${Math.max(8, (state.dragIsTouch ? cy - TOUCH_DRAG_LIFT_PX - 30 : cy - 26))}px`;
      canvasTooltip.textContent =
        state.editMode === "offset"
          ? `${JOINT_LABELS[j]} (Global Offset)`
          : `${JOINT_LABELS[j]} (Pinned F${state.currentFrame})`;
      return;
    }

    const joints = getJointsAtFrame(state.currentFrame);
    const hit = hitTestJoint(joints, cx, cy, rect.width, rect.height, { isTouch });
    if (hit !== state.hoveredJoint) {
      state.hoveredJoint = hit;
      renderCurrentFrame();
    }
    if (hit && !isTouch) {
      const isLow = state.trackingQuality?.low_conf_frames?.[hit]?.includes(state.currentFrame);
      overlayCanvas.style.cursor = "grab";
      canvasTooltip.style.display = "block";
      canvasTooltip.style.left = `${cx + 14}px`;
      canvasTooltip.style.top = `${Math.max(8, cy - 26)}px`;
      canvasTooltip.textContent = isLow
        ? `${JOINT_LABELS[hit]} (auto-stabilized — drag to refine)`
        : `${JOINT_LABELS[hit]} — drag to adjust`;
    } else {
      overlayCanvas.style.cursor = "crosshair";
      canvasTooltip.style.display = "none";
    }
  });

  const endDrag = () => {
    if (!state.draggingJoint) return;
    state.draggingJoint = null;
    state.dragIsTouch = false;
    state.touchAnchor = null;
    canvasTooltip.style.display = "none";
    refreshAfterEdit(false);
    persistState(true);
  };
  overlayCanvas.addEventListener("pointerup", endDrag);
  overlayCanvas.addEventListener("pointercancel", endDrag);

  // Playback & Transport
  const togglePlay = () => {
    if (!state.session) return;
    if (state.isCanvasDemo) {
      state.demoPlaying = !state.demoPlaying;
      state.demoLastTick = performance.now();
      btnPlay.textContent = state.demoPlaying ? "⏸" : "▶";
      return;
    }
    if (videoEl.paused) {
      if (state.currentFrame >= state.session.trim_end) {
        seekToFrame(state.session.trim_start);
      }
      videoEl.play();
      btnPlay.textContent = "⏸";
    } else {
      videoEl.pause();
      btnPlay.textContent = "▶";
    }
  };
  btnPlay.addEventListener("click", togglePlay);
  $("btn-prev-frame").addEventListener("click", () => {
    pausePlayback();
    seekToFrame(state.currentFrame - 1);
  });
  $("btn-next-frame").addEventListener("click", () => {
    pausePlayback();
    seekToFrame(state.currentFrame + 1);
  });
  previewSpeed.addEventListener("change", () => {
    videoEl.playbackRate = parseFloat(previewSpeed.value);
  });
  frameScrubber.addEventListener("input", () => {
    pausePlayback();
    seekToFrame(parseInt(frameScrubber.value, 10));
  });
  videoEl.addEventListener("seeked", renderCurrentFrame);
  videoEl.addEventListener("ended", () => {
    btnPlay.textContent = "▶";
  });

  window.addEventListener("keydown", (ev) => {
    if (!state.session) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (ev.code === "Space") {
      ev.preventDefault();
      togglePlay();
    } else if (ev.code === "ArrowLeft") {
      ev.preventDefault();
      pausePlayback();
      seekToFrame(state.currentFrame - (ev.shiftKey ? 5 : 1));
    } else if (ev.code === "ArrowRight") {
      ev.preventDefault();
      pausePlayback();
      seekToFrame(state.currentFrame + (ev.shiftKey ? 5 : 1));
    }
  });

  // BDC / TDC / 3 o'clock quick jump
  $("btn-jump-bdc").addEventListener("click", () => {
    if (state.analytics?.best_bdc_frame != null) {
      pausePlayback();
      seekToFrame(state.analytics.best_bdc_frame);
    }
  });
  $("btn-jump-tdc").addEventListener("click", () => {
    if (state.analytics?.best_tdc_frame != null) {
      pausePlayback();
      seekToFrame(state.analytics.best_tdc_frame);
    }
  });
  $("btn-jump-three").addEventListener("click", () => {
    if (state.analytics?.best_three_oclock_frame != null) {
      pausePlayback();
      seekToFrame(state.analytics.best_three_oclock_frame);
    }
  });
  $("btn-prev-bdc").addEventListener("click", () => {
    const bdcs = state.analytics?.bdc_frames || [];
    const prev = [...bdcs].reverse().find((f) => f < state.currentFrame);
    if (prev != null) {
      pausePlayback();
      seekToFrame(prev);
    }
  });
  $("btn-next-bdc").addEventListener("click", () => {
    const bdcs = state.analytics?.bdc_frames || [];
    const next = bdcs.find((f) => f > state.currentFrame);
    if (next != null) {
      pausePlayback();
      seekToFrame(next);
    }
  });

  // Trim
  $("btn-set-in").addEventListener("click", () => {
    if (!state.session) return;
    state.session.trim_start = state.currentFrame;
    state.session.trim_end = Math.max(state.currentFrame, state.session.trim_end);
    updateTrimVisuals();
    refreshAfterEdit(false);
    persistState(true);
  });
  $("btn-set-out").addEventListener("click", () => {
    if (!state.session) return;
    state.session.trim_end = state.currentFrame;
    state.session.trim_start = Math.min(state.currentFrame, state.session.trim_start);
    updateTrimVisuals();
    refreshAfterEdit(false);
    persistState(true);
  });
  $("btn-reset-trim").addEventListener("click", () => {
    if (!state.session) return;
    state.session.trim_start = 0;
    state.session.trim_end = Math.max(0, state.session.video.frame_count - 1);
    updateTrimVisuals();
    refreshAfterEdit(false);
    persistState(true);
  });

  // Preset, Flexibility & Notes
  $("preset-select").addEventListener("change", (ev) => {
    if (!state.session) return;
    state.session.preset = ev.target.value;
    $("preset-desc").textContent = FIT_PRESETS[state.session.preset]?.description || "";
    refreshAfterEdit(false);
    persistState(true);
  });
  document.querySelectorAll("#flexibility-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.session) return;
      state.session.rider_profile.flexibility = btn.dataset.val;
      syncInspectorControls();
      refreshAfterEdit(false);
      persistState(true);
    });
  });
  $("session-notes").addEventListener("input", (ev) => {
    if (!state.session) return;
    state.session.notes = ev.target.value;
    persistState(false);
  });

  // Display checkboxes
  const displayMap = [
    ["chk-shoulder", "show_shoulder"],
    ["chk-torso", "show_torso"],
    ["chk-hip", "show_hip"],
    ["chk-knee", "show_knee"],
    ["chk-foot", "show_foot"],
    ["chk-elbow", "show_elbow"],
    ["chk-ankle", "show_ankle"],
    ["chk-kops", "show_kops"],
    ["chk-orbit", "show_orbit"],
    ["chk-back-contour", "show_back_contour"],
    ["chk-fit-colors", "color_by_fit_zone"],
    ["chk-hud", "show_hud"],
  ];
  for (const [id, key] of displayMap) {
    $(id).addEventListener("change", (ev) => {
      if (!state.session) return;
      state.session.display[key] = ev.target.checked;
      renderCurrentFrame();
      persistState(true);
    });
  }

  document.querySelectorAll("#knee-conv-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.session) return;
      state.session.display.knee_convention = btn.dataset.val;
      syncInspectorControls();
      renderAnalyticsPanel();
      renderCurrentFrame();
      persistState(true);
    });
  });

  document.querySelectorAll("#side-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.session) return;
      state.session.side = btn.dataset.val;
      syncInspectorControls();
      refreshAfterEdit(true);
      persistState(true);
    });
  });

  $("smoothing-slider").addEventListener("input", (ev) => {
    const val = parseInt(ev.target.value, 10);
    $("smoothing-val").textContent = val;
    if (state.session) {
      state.session.smoothing = val;
      refreshAfterEdit(true);
      persistState(false);
    }
  });

  $("btn-reanalyze").addEventListener("click", async () => {
    if (!state.session || !state.videoBlob) return;
    const variant = $("reanalyze-model").value;
    if (state.activeAbort) state.activeAbort.abort();
    state.activeAbort = new AbortController();

    analyzingOverlay.style.display = "flex";
    analyzingMsg.textContent = `Re-running MediaPipe (${variant})...`;
    analyzingFill.style.width = "5%";

    try {
      const { metadata, poses } = await analyzeVideoInBrowser(state.videoBlob, {
        variant,
        sampleFps: state.session.video.fps || 30,
        signal: state.activeAbort.signal,
        onProgress: (frac, msg) => {
          analyzingMsg.textContent = msg;
          analyzingFill.style.width = `${Math.max(4, Math.round(frac * 100))}%`;
        },
      });
      state.poses = poses;
      state.session.model_variant = variant;
      state.session.video = metadata;
      state.session.detected_side = detectFacingSide(poses);
      await storage.updateSessionState(state.session.session_id, state.session, poses);
      refreshAfterEdit(true);
      syncInspectorControls();
      showToast("Re-analysis complete!");
    } catch (err) {
      if (err.message !== "Analysis cancelled.") {
        showToast(`Re-analysis error: ${err.message}`, 5000);
      }
    } finally {
      analyzingOverlay.style.display = "none";
      state.activeAbort = null;
    }
  });

  // Export MP4
  $("btn-export-mp4").addEventListener("click", async () => {
    if (!state.session || (!state.videoBlob && !state.session.is_demo)) return;
    const btn = $("btn-export-mp4");
    const progWrap = $("export-progress-wrap");
    btn.disabled = true;
    progWrap.style.display = "block";
    $("export-progress-fill").style.width = "3%";
    $("export-progress-pct").textContent = "3%";
    $("export-progress-label").textContent = "Preparing browser encoder...";

    try {
      const res = await exportAnnotatedVideoInBrowser({
        videoBlob: state.videoBlob,
        session: state.session,
        tracks: state.tracks,
        analytics: state.analytics,
        poses: state.poses,
        speed: parseFloat($("export-speed").value),
        colorByFitZone: $("exp-fit-colors").checked,
        showHud: $("exp-hud").checked,
        useTrim: $("exp-trim").checked,
        onProgress: (frac, msg) => {
          const pct = Math.max(3, Math.min(100, Math.round(frac * 100)));
          $("export-progress-fill").style.width = `${pct}%`;
          $("export-progress-pct").textContent = `${pct}%`;
          if (msg) $("export-progress-label").textContent = msg;
        },
      });
      showToast(`Exported ${res.filename}`);
    } catch (err) {
      showToast(`Export error: ${err.message}`, 5500);
    } finally {
      btn.disabled = false;
    }
  });

  // PNG Snapshots
  const snap = (frameIdx, label) => {
    if (!state.session || (!state.videoBlob && !state.session.is_demo)) return;
    exportSnapshotPngInBrowser({
      videoBlob: state.videoBlob,
      session: state.session,
      tracks: state.tracks,
      analytics: state.analytics,
      poses: state.poses,
      frameIdx,
      label,
      colorByFitZone: $("exp-fit-colors").checked,
      showHud: $("exp-hud").checked,
    })
      .then((fn) => showToast(`Saved ${fn}`))
      .catch((e) => showToast(`Snapshot error: ${e.message}`));
  };
  $("btn-snap-current").addEventListener("click", () => snap(state.currentFrame, "current"));
  $("btn-snap-bdc").addEventListener("click", () => {
    if (state.analytics?.best_bdc_frame != null) snap(state.analytics.best_bdc_frame, "BDC");
  });
  $("btn-snap-tdc").addEventListener("click", () => {
    if (state.analytics?.best_tdc_frame != null) snap(state.analytics.best_tdc_frame, "TDC");
  });
  $("btn-snap-three").addEventListener("click", () => {
    if (state.analytics?.best_three_oclock_frame != null) snap(state.analytics.best_three_oclock_frame, "3oclock");
  });

  // CSV / JSON
  $("btn-export-csv").addEventListener("click", () => {
    if (state.session && state.analytics) exportCsvInBrowser(state.session, state.analytics);
  });
  $("btn-export-json").addEventListener("click", () => {
    if (state.session && state.analytics) exportJsonInBrowser(state.session, state.analytics);
  });

  // Compare Modal
  $("btn-compare").addEventListener("click", async () => {
    await refreshSessionList();
    if (state.records.length < 2) {
      showToast("Analyze at least 2 sessions (or create a Demo) to compare before/after.");
      return;
    }
    const selA = $("compare-a");
    const selB = $("compare-b");
    selA.innerHTML = "";
    selB.innerHTML = "";
    for (const r of state.records) {
      selA.add(new Option(r.state.name, r.state.session_id));
      selB.add(new Option(r.state.name, r.state.session_id));
    }
    selA.selectedIndex = Math.min(1, state.records.length - 1);
    selB.selectedIndex = 0;
    $("compare-modal").style.display = "flex";
    runComparison();
  });

  $("btn-close-compare").addEventListener("click", () => {
    $("compare-modal").style.display = "none";
  });
  $("compare-modal").addEventListener("click", (ev) => {
    if (ev.target === $("compare-modal")) $("compare-modal").style.display = "none";
  });
  $("btn-run-compare").addEventListener("click", runComparison);

  document.querySelectorAll("#compare-pose-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#compare-pose-group .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.comparePoseKey = btn.dataset.pose;
      renderComparisonVisuals();
    });
  });

  $("btn-download-compare-png").addEventListener("click", async () => {
    if (!state.compareCache?.canvasA || !state.compareCache?.canvasB) return;
    const fn = await exportSideBySidePng({
      beforeCanvas: state.compareCache.canvasA,
      afterCanvas: state.compareCache.canvasB,
      beforeName: state.compareCache.beforeName,
      afterName: state.compareCache.afterName,
      poseKey: state.comparePoseKey,
      comparisonRows: state.compareCache.rows,
    });
    showToast(`Saved ${fn}`);
  });

  window.addEventListener("resize", () => {
    renderCurrentFrame();
    chart.render();
  });

  startVideoSyncLoop();
}

function frameForPoseKey(analytics, poseKey) {
  if (!analytics) return 0;
  if (poseKey === "tdc") return analytics.best_tdc_frame ?? 0;
  if (poseKey === "three_oclock") return analytics.best_three_oclock_frame ?? 0;
  return analytics.best_bdc_frame ?? 0;
}

async function runComparison() {
  const aId = $("compare-a").value;
  const bId = $("compare-b").value;
  const target = $("compare-results");

  const [fullA, fullB] = await Promise.all([
    storage.loadSessionRecord(aId),
    storage.loadSessionRecord(bId),
  ]);
  if (!fullA || !fullB) return;

  const ba = computeBundleFromRecord(fullA);
  const bb = computeBundleFromRecord(fullB);
  const res = compareSessionAnalytics(ba, bb);

  state.compareCache = {
    fullA,
    fullB,
    ba,
    bb,
    beforeName: res.before.name,
    afterName: res.after.name,
    rows: res.rows,
    canvasA: null,
    canvasB: null,
  };

  $("cmp-label-a").textContent = `BEFORE · ${res.before.name}`;
  $("cmp-label-b").textContent = `AFTER · ${res.after.name}`;

  const rowsHtml = res.rows
    .map((r) => {
      const dCls = r.delta > 0 ? "delta-pos" : r.delta < 0 ? "delta-neg" : "";
      const dTxt = r.delta != null ? `${r.delta > 0 ? "+" : ""}${r.delta.toFixed(1)}${r.unit}` : "--";
      return `
        <tr>
          <td>${escapeHtml(r.label)}</td>
          <td>${r.before != null ? r.before.toFixed(1) + r.unit : "--"}</td>
          <td>${r.after != null ? r.after.toFixed(1) + r.unit : "--"}</td>
          <td class="${dCls}">${dTxt}</td>
        </tr>`;
    })
    .join("");
  target.innerHTML = `
    <table class="compare-table">
      <thead>
        <tr>
          <th>Metric</th>
          <th>Before (${escapeHtml(res.before.name)})</th>
          <th>After (${escapeHtml(res.after.name)})</th>
          <th>Delta</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;

  await renderComparisonVisuals();
}

async function renderComparisonVisuals() {
  const c = state.compareCache;
  if (!c) return;
  const poseKey = state.comparePoseKey;
  const forceKops = poseKey === "three_oclock" ? true : null;

  const [resA, resB] = await Promise.all([
    renderAnnotatedFrameToCanvas({
      videoBlob: c.fullA.videoBlob,
      session: c.ba.state,
      tracks: c.ba.tracks,
      analytics: c.ba.analytics,
      poses: c.fullA.poses,
      frameIdx: frameForPoseKey(c.ba.analytics, poseKey),
      forceShowKops: forceKops,
    }),
    renderAnnotatedFrameToCanvas({
      videoBlob: c.fullB.videoBlob,
      session: c.bb.state,
      tracks: c.bb.tracks,
      analytics: c.bb.analytics,
      poses: c.fullB.poses,
      frameIdx: frameForPoseKey(c.bb.analytics, poseKey),
      forceShowKops: forceKops,
    }),
  ]);

  c.canvasA = resA.canvas;
  c.canvasB = resB.canvas;

  const paintPreview = (dst, src) => {
    dst.width = src.width;
    dst.height = src.height;
    dst.getContext("2d").drawImage(src, 0, 0);
  };
  paintPreview($("cmp-canvas-a"), resA.canvas);
  paintPreview($("cmp-canvas-b"), resB.canvas);
}

init();
