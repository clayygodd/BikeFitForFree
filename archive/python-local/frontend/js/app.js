import * as api from "./api.js";
import { AngleChart } from "./chart.js";
import {
  JOINT_LABELS,
  applyUserCorrections,
  computeHorizonAngleDeg,
} from "./geometry.js";
import { drawOverlay, hitTestJoint } from "./overlay.js";

const state = {
  presets: {},
  sessions: [],
  session: null,      // SessionState from backend
  baseTracks: {},     // Smoothed base tracks before user offsets/pins
  tracks: {},         // Final corrected tracks (recomputed locally on drag!)
  analytics: null,
  currentFrame: 0,
  editMode: "keyframe", // "keyframe" | "offset" | "horizon"
  pinRadius: 12,
  hoveredJoint: null,
  draggingJoint: null,
  dragStartOffset: null,
  dragStartNorm: null,
  horizonDraft: null,
  saveTimer: null,
  pollTimer: null,
};

// DOM refs
const $ = (id) => document.getElementById(id);
const landingView = $("landing-view");
const workspaceView = $("workspace-view");
const sessionHeaderControls = $("session-header-controls");
const sessionNameInput = $("session-name-input");
const saveIndicator = $("save-indicator");
const dropzone = $("dropzone");
const fileInput = $("file-input");
const uploadModelSelect = $("upload-model-select");
const uploadProgressCard = $("upload-progress-card");
const uploadProgressLabel = $("upload-progress-label");
const uploadProgressPct = $("upload-progress-pct");
const uploadProgressFill = $("upload-progress-fill");
const sessionsGrid = $("sessions-grid");
const sessionCountBadge = $("session-count-badge");

const videoEl = $("video-el");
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

function showToast(msg, durationMs = 2600) {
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

async function init() {
  state.presets = await api.fetchPresets();
  populatePresetSelect();
  bindEvents();
  await refreshSessionList();
}

function populatePresetSelect() {
  const sel = $("preset-select");
  sel.innerHTML = "";
  for (const [key, p] of Object.entries(state.presets)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = p.label;
    sel.appendChild(opt);
  }
}

async function refreshSessionList() {
  state.sessions = await api.listSessions();
  sessionCountBadge.textContent = `${state.sessions.length} session${state.sessions.length === 1 ? "" : "s"}`;
  renderSessionsGrid();
}

function renderSessionsGrid() {
  sessionsGrid.innerHTML = "";
  if (state.sessions.length === 0) {
    sessionsGrid.innerHTML = `<div class="muted-text">No saved sessions yet. Drop your first riding clip above to begin.</div>`;
    return;
  }

  for (const s of state.sessions) {
    const card = document.createElement("div");
    card.className = "session-card";
    const h = s.headline || {};
    const dt = new Date(s.created_at).toLocaleString();
    card.innerHTML = `
      <div class="session-card-head">
        <div>
          <div class="session-card-title">${escapeHtml(s.name)}</div>
          <div class="session-card-meta">${dt} · ${s.video.width}×${s.video.height} · ${s.video.duration.toFixed(1)}s</div>
        </div>
        <button class="btn btn-xs btn-ghost btn-danger" data-del="${s.session_id}" title="Delete session">✕</button>
      </div>
      <div class="session-card-stats">
        <div class="mini-stat"><span>BDC Knee</span><strong>${h.bdc_knee != null ? h.bdc_knee + "°" : "--"}</strong></div>
        <div class="mini-stat"><span>TDC Hip</span><strong>${h.tdc_hip != null ? h.tdc_hip + "°" : "--"}</strong></div>
        <div class="mini-stat"><span>Torso</span><strong>${h.torso != null ? h.torso + "°" : "--"}</strong></div>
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
  if (!confirm(`Delete session "${name}" and its video?`)) return;
  await api.deleteSession(id);
  if (state.session?.session_id === id) {
    showLanding();
  }
  await refreshSessionList();
  showToast("Session deleted.");
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showLanding() {
  clearInterval(state.pollTimer);
  videoEl.pause();
  state.session = null;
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

async function handleFileUpload(file) {
  if (!file) return;
  uploadProgressCard.style.display = "block";
  uploadProgressLabel.textContent = `Uploading & normalizing ${file.name}...`;
  uploadProgressPct.textContent = "5%";
  uploadProgressFill.style.width = "5%";

  try {
    const sess = await api.uploadSession(file, uploadModelSelect.value, (frac) => {
      const pct = Math.min(85, Math.round(frac * 85));
      uploadProgressPct.textContent = `${pct}%`;
      uploadProgressFill.style.width = `${pct}%`;
      if (frac >= 0.99) {
        uploadProgressLabel.textContent = "Normalizing rotation & constant frame rate via ffmpeg...";
      }
    });
    uploadProgressCard.style.display = "none";
    await openSession(sess.session_id);
  } catch (err) {
    uploadProgressCard.style.display = "none";
    showToast(`Upload error: ${err.message}`, 4500);
  }
}

async function openSession(sessionId) {
  clearInterval(state.pollTimer);
  showWorkspace();

  const bundle = await api.getSession(sessionId);
  applySessionBundle(bundle, true);

  if (bundle.state.status === "analyzing") {
    analyzingOverlay.style.display = "flex";
    pollAnalysis(sessionId);
  } else if (bundle.state.status === "error") {
    analyzingOverlay.style.display = "none";
    showToast(`Analysis error: ${bundle.state.error_message || "Unknown"}`, 5000);
  } else {
    analyzingOverlay.style.display = "none";
  }
}

function pollAnalysis(sessionId) {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const st = await api.getSessionStatus(sessionId);
      const pct = Math.max(3, Math.round((st.progress || 0) * 100));
      analyzingMsg.textContent = st.message || "Analyzing video...";
      analyzingFill.style.width = `${pct}%`;

      if (st.status === "ready") {
        clearInterval(state.pollTimer);
        analyzingOverlay.style.display = "none";
        const bundle = await api.getSession(sessionId);
        applySessionBundle(bundle, false);
        // Jump straight to best BDC frame so the user immediately sees the signature bike-fit pose!
        if (bundle.analytics?.best_bdc_frame != null) {
          seekToFrame(bundle.analytics.best_bdc_frame);
        }
        showToast("Pose analysis complete! Jumped to best BDC frame.");
      } else if (st.status === "error") {
        clearInterval(state.pollTimer);
        analyzingOverlay.style.display = "none";
        showToast(`Analysis failed: ${st.error_message}`, 6000);
      }
    } catch (err) {
      console.error(err);
    }
  }, 600);
}

function applySessionBundle(bundle, reloadVideo = false) {
  state.session = bundle.state;
  state.baseTracks = bundle.base_tracks || {};
  state.tracks = bundle.tracks || {};
  state.analytics = bundle.analytics;

  const s = state.session;
  sessionNameInput.value = s.name;
  frameScrubber.min = 0;
  frameScrubber.max = Math.max(0, s.video.frame_count - 1);

  if (reloadVideo) {
    videoEl.src = `/api/sessions/${s.session_id}/video?t=${Date.now()}`;
    videoEl.playbackRate = parseFloat(previewSpeed.value);
    state.currentFrame = Math.min(s.trim_start || 0, Math.max(0, s.video.frame_count - 1));
    videoEl.onloadedmetadata = () => {
      syncCanvasSize();
      const targetF = state.analytics?.best_bdc_frame ?? state.currentFrame;
      seekToFrame(targetF);
      renderCurrentFrame();
    };
  }

  syncInspectorControls();
  updateTrimVisuals();
  renderAnalyticsPanel();
  renderCorrectionsSummary();
  updateHorizonUI();
  chart.setData({
    analytics: state.analytics,
    currentFrame: state.currentFrame,
    trimStart: s.trim_start,
    trimEnd: s.trim_end,
  });
  renderCurrentFrame();
}

function syncInspectorControls() {
  const s = state.session;
  if (!s) return;

  $("preset-select").value = s.preset;
  $("preset-desc").textContent = state.presets[s.preset]?.description || "";
  $("session-notes").value = s.notes || "";

  $("chk-shoulder").checked = s.display.show_shoulder;
  $("chk-torso").checked = s.display.show_torso;
  $("chk-hip").checked = s.display.show_hip;
  $("chk-knee").checked = s.display.show_knee;
  $("chk-foot").checked = s.display.show_foot;
  $("chk-elbow").checked = s.display.show_elbow;
  $("chk-ankle").checked = s.display.show_ankle;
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
  const grid = $("metrics-grid");
  const cuesList = $("cues-list");
  if (!an || !an.summary) {
    grid.innerHTML = `<div class="muted-text">Waiting for pose data...</div>`;
    cuesList.innerHTML = "";
    return;
  }

  const cad = an.cadence_rpm != null ? `${an.cadence_rpm} RPM` : "-- RPM";
  $("cadence-pill").textContent = `${cad} · ${an.stroke_count} strokes`;

  const isFlex = state.session.display.knee_convention === "flexion";
  const ranges = an.preset_ranges || {};
  const fmtTarget = (key, flip180 = false) => {
    const r = ranges[key];
    if (!r) return "";
    if (flip180) return `Target: ${(180 - r[2]).toFixed(0)}–${(180 - r[1]).toFixed(0)}°`;
    return `Target: ${r[1].toFixed(0)}–${r[2].toFixed(0)}°`;
  };

  const cards = [
    {
      label: isFlex ? "BDC Knee (Flexion)" : "BDC Knee (Ext)",
      val: isFlex ? an.summary.bdc_knee_flexion?.mean : an.summary.bdc_knee?.mean,
      zone: an.zones.bdc_knee,
      target: fmtTarget("bdc_knee", isFlex),
    },
    {
      label: "TDC Hip (Closed)",
      val: an.summary.tdc_hip?.mean,
      zone: an.zones.tdc_hip,
      target: fmtTarget("tdc_hip"),
    },
    {
      label: "Torso Angle",
      val: an.summary.torso?.mean,
      zone: an.zones.torso,
      target: fmtTarget("torso"),
    },
    {
      label: "Shoulder Angle",
      val: an.summary.shoulder?.mean,
      zone: an.zones.shoulder,
      target: fmtTarget("shoulder"),
    },
    {
      label: "BDC Foot Pitch",
      val: an.summary.bdc_foot?.mean,
      zone: an.zones.bdc_foot,
      target: fmtTarget("bdc_foot"),
    },
    {
      label: "Elbow Angle",
      val: an.summary.elbow?.mean,
      zone: an.zones.elbow,
      target: fmtTarget("elbow"),
    },
  ];

  grid.innerHTML = cards
    .map(
      (c) => `
      <div class="metric-box zone-${c.zone || "neutral"}">
        <div class="metric-label">${c.label}</div>
        <div class="metric-value">${c.val != null ? c.val.toFixed(1) + "°" : "--"}</div>
        <div class="metric-target">${c.target}</div>
      </div>`
    )
    .join("");

  cuesList.innerHTML = (an.cues || [])
    .map(
      (c) => `
      <div class="cue-item zone-${c.status}">
        <strong>${escapeHtml(c.metric)}</strong>
        ${escapeHtml(c.message)}
      </div>`
    )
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
  const rect = videoEl.getBoundingClientRect();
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

  const bdcSet = state.analytics?.bdc_frames || [];
  const tdcSet = state.analytics?.tdc_frames || [];
  let badge = null;
  if (bdcSet.some((b) => Math.abs(b - f) <= 1)) badge = "BDC";
  else if (tdcSet.some((t) => Math.abs(t - f) <= 1)) badge = "TDC";

  const pinnedOnFrame = new Set();
  for (const [j, pins] of Object.entries(s.keyframes || {})) {
    if (pins.some((p) => p.frame === f)) pinnedOnFrame.add(j);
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
    horizonDraft: state.horizonDraft,
    editMode: state.editMode,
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
  const fps = state.session.video.fps || 30;
  // Offset by +0.25 frame to land cleanly inside the target video frame bucket
  const targetTime = Math.min(videoEl.duration || 9999, (clamped + 0.25) / fps);
  if (Number.isFinite(targetTime)) {
    videoEl.currentTime = targetTime;
  }
  renderCurrentFrame();
}

function startVideoSyncLoop() {
  const onFrame = () => {
    if (state.session && !videoEl.paused) {
      const fps = state.session.video.fps || 30;
      const f = Math.min(
        state.session.video.frame_count - 1,
        Math.max(0, Math.floor(videoEl.currentTime * fps + 0.05))
      );
      if (f !== state.currentFrame) {
        state.currentFrame = f;
        renderCurrentFrame();
      }
      // Loop inside trim range if playing
      if (f >= state.session.trim_end && state.session.trim_end > state.session.trim_start) {
        seekToFrame(state.session.trim_start);
      }
    }
    if (typeof videoEl.requestVideoFrameCallback === "function") {
      videoEl.requestVideoFrameCallback(onFrame);
    } else {
      requestAnimationFrame(onFrame);
    }
  };

  if (typeof videoEl.requestVideoFrameCallback === "function") {
    videoEl.requestVideoFrameCallback(onFrame);
  } else {
    requestAnimationFrame(onFrame);
  }
}

function scheduleSave(patchFn, immediate = false) {
  if (!state.session) return;
  setSaveStatus("Saving...", true);
  clearTimeout(state.saveTimer);
  const run = async () => {
    try {
      const patch = typeof patchFn === "function" ? patchFn() : patchFn;
      const bundle = await api.updateSession(state.session.session_id, patch);
      applySessionBundle(bundle, false);
      setSaveStatus("Saved", false);
    } catch (err) {
      setSaveStatus("Save failed", true);
      showToast(`Save error: ${err.message}`);
    }
  };
  if (immediate) run();
  else state.saveTimer = setTimeout(run, 380);
}

function recomputeLocalTracks() {
  if (!state.session) return;
  state.tracks = applyUserCorrections(
    state.baseTracks,
    state.session.global_offsets,
    state.session.keyframes
  );
  renderCurrentFrame();
  renderCorrectionsSummary();
}

function bindEvents() {
  // Navigation & Upload
  $("btn-home").addEventListener("click", showLanding);
  $("btn-sessions-drawer").addEventListener("click", showLanding);
  $("btn-new-upload").addEventListener("click", () => {
    showLanding();
    fileInput.click();
  });

  dropzone.addEventListener("click", (ev) => {
    if (ev.target.closest("#upload-options-bar")) return;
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

  // Session rename
  sessionNameInput.addEventListener("change", () => {
    const val = sessionNameInput.value.trim();
    if (val && state.session) {
      state.session.name = val;
      scheduleSave({ name: val }, true);
    }
  });

  // Inspector tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Edit modes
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
      recomputeLocalTracks();
      scheduleSave({ keyframes: kf }, true);
      showToast(`Removed ${removed} pin(s) on frame ${f}.`);
    } else {
      showToast("No keyframe pins on this frame.");
    }
  });

  $("btn-reset-edits").addEventListener("click", () => {
    if (!state.session) return;
    state.session.global_offsets = {};
    state.session.keyframes = {};
    recomputeLocalTracks();
    scheduleSave({ global_offsets: {}, keyframes: {} }, true);
    showToast("Reset all manual joint edits.");
  });

  $("btn-clear-horizon").addEventListener("click", () => {
    if (!state.session) return;
    state.horizonDraft = null;
    state.session.horizon = { p1: null, p2: null, angle_deg: 0 };
    updateHorizonUI();
    renderCurrentFrame();
    scheduleSave({ horizon: state.session.horizon }, true);
    showToast("Horizon tilt reset to 0.0°.");
  });

  // Canvas pointer interactions (Joint dragging & 2-point horizon leveling)
  overlayCanvas.addEventListener("pointerdown", (ev) => {
    if (!state.session) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;
    const nx = Math.max(0, Math.min(1, cx / rect.width));
    const ny = Math.max(0, Math.min(1, cy / rect.height));

    if (state.editMode === "horizon") {
      if (!state.horizonDraft || state.horizonDraft.p2) {
        state.horizonDraft = { p1: { x: nx, y: ny }, p2: null };
        renderCurrentFrame();
        showToast("Now click a second point along the same horizontal edge.");
      } else {
        const p1 = state.horizonDraft.p1;
        const p2 = { x: nx, y: ny };
        const deg = computeHorizonAngleDeg(p1, p2, state.session.video.width, state.session.video.height);
        state.session.horizon = { p1, p2, angle_deg: Number(deg.toFixed(2)) };
        state.horizonDraft = null;
        updateHorizonUI();
        renderCurrentFrame();
        scheduleSave({ horizon: state.session.horizon }, true);
        showToast(`Horizon leveled (${deg >= 0 ? "+" : ""}${deg.toFixed(1)}° camera tilt).`);
      }
      return;
    }

    const joints = getJointsAtFrame(state.currentFrame);
    const hit = hitTestJoint(joints, cx, cy, rect.width, rect.height);
    if (hit) {
      videoEl.pause();
      btnPlay.textContent = "▶";
      state.draggingJoint = hit;
      state.dragStartNorm = { x: nx, y: ny };
      const curOff = state.session.global_offsets?.[hit] || { x: 0, y: 0 };
      state.dragStartOffset = { x: curOff.x, y: curOff.y };
      overlayCanvas.setPointerCapture(ev.pointerId);
    }
  });

  overlayCanvas.addEventListener("pointermove", (ev) => {
    if (!state.session) return;
    const rect = overlayCanvas.getBoundingClientRect();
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
      if (state.editMode === "offset") {
        const dx = nx - state.dragStartNorm.x;
        const dy = ny - state.dragStartNorm.y;
        state.session.global_offsets[j] = {
          x: state.dragStartOffset.x + dx,
          y: state.dragStartOffset.y + dy,
        };
      } else {
        // Keyframe pin mode
        const kf = state.session.keyframes;
        if (!kf[j]) kf[j] = [];
        const existing = kf[j].find((p) => p.frame === state.currentFrame);
        if (existing) {
          existing.x = nx;
          existing.y = ny;
          existing.radius = state.pinRadius;
        } else {
          kf[j].push({ frame: state.currentFrame, x: nx, y: ny, radius: state.pinRadius });
        }
      }
      recomputeLocalTracks();
      canvasTooltip.style.display = "block";
      canvasTooltip.style.left = `${cx + 14}px`;
      canvasTooltip.style.top = `${Math.max(8, cy - 26)}px`;
      canvasTooltip.textContent =
        state.editMode === "offset"
          ? `${JOINT_LABELS[j]} (Global Offset)`
          : `${JOINT_LABELS[j]} (Pinned F${state.currentFrame})`;
      return;
    }

    const joints = getJointsAtFrame(state.currentFrame);
    const hit = hitTestJoint(joints, cx, cy, rect.width, rect.height);
    if (hit !== state.hoveredJoint) {
      state.hoveredJoint = hit;
      renderCurrentFrame();
    }
    if (hit) {
      overlayCanvas.style.cursor = "grab";
      canvasTooltip.style.display = "block";
      canvasTooltip.style.left = `${cx + 14}px`;
      canvasTooltip.style.top = `${Math.max(8, cy - 26)}px`;
      canvasTooltip.textContent = `${JOINT_LABELS[hit]} — drag to adjust`;
    } else {
      overlayCanvas.style.cursor = "crosshair";
      canvasTooltip.style.display = "none";
    }
  });

  overlayCanvas.addEventListener("pointerup", () => {
    if (!state.draggingJoint) return;
    state.draggingJoint = null;
    canvasTooltip.style.display = "none";
    scheduleSave(
      () => ({
        global_offsets: state.session.global_offsets,
        keyframes: state.session.keyframes,
      }),
      true
    );
  });

  // Playback & Transport
  const togglePlay = () => {
    if (!state.session) return;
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
    videoEl.pause();
    btnPlay.textContent = "▶";
    seekToFrame(state.currentFrame - 1);
  });
  $("btn-next-frame").addEventListener("click", () => {
    videoEl.pause();
    btnPlay.textContent = "▶";
    seekToFrame(state.currentFrame + 1);
  });
  previewSpeed.addEventListener("change", () => {
    videoEl.playbackRate = parseFloat(previewSpeed.value);
  });
  frameScrubber.addEventListener("input", () => {
    videoEl.pause();
    btnPlay.textContent = "▶";
    seekToFrame(parseInt(frameScrubber.value, 10));
  });
  videoEl.addEventListener("seeked", renderCurrentFrame);
  videoEl.addEventListener("ended", () => {
    btnPlay.textContent = "▶";
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (ev) => {
    if (!state.session) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (ev.code === "Space") {
      ev.preventDefault();
      togglePlay();
    } else if (ev.code === "ArrowLeft") {
      ev.preventDefault();
      videoEl.pause();
      btnPlay.textContent = "▶";
      seekToFrame(state.currentFrame - (ev.shiftKey ? 5 : 1));
    } else if (ev.code === "ArrowRight") {
      ev.preventDefault();
      videoEl.pause();
      btnPlay.textContent = "▶";
      seekToFrame(state.currentFrame + (ev.shiftKey ? 5 : 1));
    }
  });

  // BDC / TDC quick jump
  $("btn-jump-bdc").addEventListener("click", () => {
    if (state.analytics?.best_bdc_frame != null) {
      videoEl.pause();
      btnPlay.textContent = "▶";
      seekToFrame(state.analytics.best_bdc_frame);
    }
  });
  $("btn-jump-tdc").addEventListener("click", () => {
    if (state.analytics?.best_tdc_frame != null) {
      videoEl.pause();
      btnPlay.textContent = "▶";
      seekToFrame(state.analytics.best_tdc_frame);
    }
  });
  $("btn-prev-bdc").addEventListener("click", () => {
    const bdcs = state.analytics?.bdc_frames || [];
    const prev = [...bdcs].reverse().find((f) => f < state.currentFrame);
    if (prev != null) seekToFrame(prev);
  });
  $("btn-next-bdc").addEventListener("click", () => {
    const bdcs = state.analytics?.bdc_frames || [];
    const next = bdcs.find((f) => f > state.currentFrame);
    if (next != null) seekToFrame(next);
  });

  // Trim controls
  $("btn-set-in").addEventListener("click", () => {
    if (!state.session) return;
    const t0 = state.currentFrame;
    const t1 = Math.max(t0, state.session.trim_end);
    state.session.trim_start = t0;
    state.session.trim_end = t1;
    updateTrimVisuals();
    scheduleSave({ trim_start: t0, trim_end: t1 }, true);
  });
  $("btn-set-out").addEventListener("click", () => {
    if (!state.session) return;
    const t1 = state.currentFrame;
    const t0 = Math.min(t1, state.session.trim_start);
    state.session.trim_start = t0;
    state.session.trim_end = t1;
    updateTrimVisuals();
    scheduleSave({ trim_start: t0, trim_end: t1 }, true);
  });
  $("btn-reset-trim").addEventListener("click", () => {
    if (!state.session) return;
    const t0 = 0;
    const t1 = Math.max(0, state.session.video.frame_count - 1);
    state.session.trim_start = t0;
    state.session.trim_end = t1;
    updateTrimVisuals();
    scheduleSave({ trim_start: t0, trim_end: t1 }, true);
  });

  // Fit preset & notes
  $("preset-select").addEventListener("change", (ev) => {
    if (!state.session) return;
    state.session.preset = ev.target.value;
    scheduleSave({ preset: state.session.preset }, true);
  });
  $("session-notes").addEventListener("input", (ev) => {
    if (!state.session) return;
    state.session.notes = ev.target.value;
    scheduleSave(() => ({ notes: state.session.notes }), false);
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
    ["chk-fit-colors", "color_by_fit_zone"],
    ["chk-hud", "show_hud"],
  ];
  for (const [id, key] of displayMap) {
    $(id).addEventListener("change", (ev) => {
      if (!state.session) return;
      state.session.display[key] = ev.target.checked;
      renderCurrentFrame();
      scheduleSave({ display: state.session.display }, true);
    });
  }

  // Segmented controls: knee convention & side
  document.querySelectorAll("#knee-conv-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.session) return;
      state.session.display.knee_convention = btn.dataset.val;
      syncInspectorControls();
      renderAnalyticsPanel();
      renderCurrentFrame();
      scheduleSave({ display: state.session.display }, true);
    });
  });

  document.querySelectorAll("#side-group .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.session) return;
      state.session.side = btn.dataset.val;
      scheduleSave({ side: state.session.side }, true);
    });
  });

  // Smoothing slider
  $("smoothing-slider").addEventListener("input", (ev) => {
    const val = parseInt(ev.target.value, 10);
    $("smoothing-val").textContent = val;
    if (state.session) {
      state.session.smoothing = val;
      scheduleSave(() => ({ smoothing: state.session.smoothing }), false);
    }
  });

  // Re-run pose analysis
  $("btn-reanalyze").addEventListener("click", async () => {
    if (!state.session) return;
    const model = $("reanalyze-model").value;
    analyzingOverlay.style.display = "flex";
    analyzingMsg.textContent = `Re-running pose detection (${model})...`;
    analyzingFill.style.width = "5%";
    await api.reanalyzeSession(state.session.session_id, model);
    pollAnalysis(state.session.session_id);
  });

  // Export MP4
  $("btn-export-mp4").addEventListener("click", async () => {
    if (!state.session) return;
    const btn = $("btn-export-mp4");
    const progWrap = $("export-progress-wrap");
    btn.disabled = true;
    progWrap.style.display = "block";
    $("export-progress-fill").style.width = "4%";
    $("export-progress-pct").textContent = "4%";
    $("export-progress-label").textContent = "Rendering annotated MP4...";

    try {
      const { job_id } = await api.startExportVideo(state.session.session_id, {
        speed: parseFloat($("export-speed").value),
        color_by_fit_zone: $("exp-fit-colors").checked,
        show_hud: $("exp-hud").checked,
        use_trim: $("exp-trim").checked,
      });

      const timer = setInterval(async () => {
        try {
          const st = await api.getExportStatus(job_id);
          const pct = Math.max(4, Math.round((st.progress || 0) * 100));
          $("export-progress-fill").style.width = `${pct}%`;
          $("export-progress-pct").textContent = `${pct}%`;
          if (st.status === "done") {
            clearInterval(timer);
            btn.disabled = false;
            $("export-progress-label").textContent = "Download ready!";
            window.location.href = `/api/exports/${job_id}/download`;
            showToast(`Exported ${st.filename}`);
          } else if (st.status === "error") {
            clearInterval(timer);
            btn.disabled = false;
            showToast(`Export error: ${st.error}`, 5000);
          }
        } catch (err) {
          clearInterval(timer);
          btn.disabled = false;
          showToast(`Export check failed: ${err.message}`);
        }
      }, 450);
    } catch (err) {
      btn.disabled = false;
      progWrap.style.display = "none";
      showToast(`Export error: ${err.message}`);
    }
  });

  // PNG Snapshots
  const snapOpts = (frame, label) => ({
    frame,
    label,
    color_by_fit_zone: $("exp-fit-colors").checked,
    show_hud: $("exp-hud").checked,
  });
  $("btn-snap-current").addEventListener("click", () => {
    if (!state.session) return;
    api.downloadSnapshot(state.session.session_id, snapOpts(state.currentFrame, "current"));
  });
  $("btn-snap-bdc").addEventListener("click", () => {
    if (!state.session || state.analytics?.best_bdc_frame == null) return;
    api.downloadSnapshot(state.session.session_id, snapOpts(state.analytics.best_bdc_frame, "BDC"));
  });
  $("btn-snap-tdc").addEventListener("click", () => {
    if (!state.session || state.analytics?.best_tdc_frame == null) return;
    api.downloadSnapshot(state.session.session_id, snapOpts(state.analytics.best_tdc_frame, "TDC"));
  });

  // CSV / JSON export
  $("btn-export-csv").addEventListener("click", () => {
    if (!state.session) return;
    window.location.href = `/api/sessions/${state.session.session_id}/export/csv`;
  });
  $("btn-export-json").addEventListener("click", () => {
    if (!state.session) return;
    window.location.href = `/api/sessions/${state.session.session_id}/export/json`;
  });

  // Compare Modal
  $("btn-compare").addEventListener("click", async () => {
    await refreshSessionList();
    const ready = state.sessions.filter((s) => s.status === "ready");
    if (ready.length < 2) {
      showToast("Analyze at least 2 sessions to compare before/after angles.");
      return;
    }
    const selA = $("compare-a");
    const selB = $("compare-b");
    selA.innerHTML = "";
    selB.innerHTML = "";
    for (const s of ready) {
      selA.add(new Option(s.name, s.session_id));
      selB.add(new Option(s.name, s.session_id));
    }
    selA.selectedIndex = Math.min(1, ready.length - 1);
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

  // Resize observer to keep canvas & chart crisp
  window.addEventListener("resize", () => {
    renderCurrentFrame();
    chart.render();
  });

  startVideoSyncLoop();
}

async function runComparison() {
  const a = $("compare-a").value;
  const b = $("compare-b").value;
  const target = $("compare-results");
  if (!a || !b) return;
  try {
    const res = await api.compareSessions(a, b);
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
  } catch (err) {
    target.innerHTML = `<div class="muted-text">Error: ${escapeHtml(err.message)}</div>`;
  }
}

init();
