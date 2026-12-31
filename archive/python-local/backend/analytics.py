from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.signal import find_peaks

from backend.geometry import compute_frame_angles
from backend.models import DisciplinePreset, Side

# Widely accepted road/gravel/TT dynamic bike-fit reference ranges (degrees).
# Format per metric: (amber_low, green_low, green_high, amber_high)
FIT_PRESETS: Dict[str, Dict[str, Any]] = {
    "road_endurance": {
        "label": "Road Endurance",
        "description": "Balanced comfort & efficiency for long rides",
        "ranges": {
            "bdc_knee": (133.0, 138.0, 148.0, 153.0),
            "tdc_hip": (43.0, 48.0, 62.0, 68.0),
            "torso": (37.0, 42.0, 52.0, 58.0),
            "shoulder": (68.0, 75.0, 90.0, 96.0),
            "elbow": (142.0, 150.0, 170.0, 176.0),
            "bdc_foot": (-6.0, 0.0, 15.0, 22.0),
        },
    },
    "road_race": {
        "label": "Road Race",
        "description": "Lower, more aerodynamic racing position",
        "ranges": {
            "bdc_knee": (135.0, 140.0, 150.0, 154.0),
            "tdc_hip": (38.0, 43.0, 55.0, 62.0),
            "torso": (27.0, 32.0, 44.0, 50.0),
            "shoulder": (73.0, 80.0, 95.0, 102.0),
            "elbow": (138.0, 145.0, 168.0, 175.0),
            "bdc_foot": (-5.0, 0.0, 18.0, 24.0),
        },
    },
    "gravel": {
        "label": "Gravel / All-Road",
        "description": "Upright control and joint compliance for rough terrain",
        "ranges": {
            "bdc_knee": (131.0, 136.0, 146.0, 151.0),
            "tdc_hip": (45.0, 50.0, 65.0, 72.0),
            "torso": (40.0, 45.0, 56.0, 62.0),
            "shoulder": (66.0, 72.0, 88.0, 95.0),
            "elbow": (138.0, 145.0, 168.0, 175.0),
            "bdc_foot": (-8.0, -2.0, 14.0, 20.0),
        },
    },
    "tt_tri": {
        "label": "TT / Triathlon",
        "description": "Aero extensions with flat back and open hip angle",
        "ranges": {
            "bdc_knee": (135.0, 140.0, 150.0, 154.0),
            "tdc_hip": (35.0, 40.0, 52.0, 58.0),
            "torso": (8.0, 12.0, 28.0, 34.0),
            "shoulder": (76.0, 82.0, 98.0, 104.0),
            "elbow": (78.0, 85.0, 105.0, 114.0),
            "bdc_foot": (-4.0, 0.0, 20.0, 26.0),
        },
    },
}


def classify_zone(value: Optional[float], bounds: Tuple[float, float, float, float]) -> str:
    """Return 'green', 'amber', 'red', or 'neutral'."""
    if value is None:
        return "neutral"
    a_lo, g_lo, g_hi, a_hi = bounds
    if g_lo <= value <= g_hi:
        return "green"
    if a_lo <= value <= a_hi:
        return "amber"
    return "red"


def _summary_stats(vals: List[float]) -> Dict[str, Optional[float]]:
    if not vals:
        return {"mean": None, "std": None, "min": None, "max": None}
    arr = np.asarray(vals, dtype=np.float64)
    return {
        "mean": round(float(np.mean(arr)), 1),
        "std": round(float(np.std(arr)), 1),
        "min": round(float(np.min(arr)), 1),
        "max": round(float(np.max(arr)), 1),
    }


def _generate_cues(metrics: Dict[str, Optional[float]], preset: DisciplinePreset) -> List[Dict[str, str]]:
    spec = FIT_PRESETS[preset]
    ranges = spec["ranges"]
    cues: List[Dict[str, str]] = []

    def check(key: str, label: str, low_msg: str, high_msg: str, ok_msg: str) -> None:
        val = metrics.get(key)
        if val is None:
            return
        a_lo, g_lo, g_hi, a_hi = ranges[key]
        status = classify_zone(val, ranges[key])
        if val < g_lo:
            cues.append({"metric": label, "status": status, "message": low_msg})
        elif val > g_hi:
            cues.append({"metric": label, "status": status, "message": high_msg})
        else:
            cues.append({"metric": label, "status": "green", "message": ok_msg})

    check(
        "bdc_knee",
        "Saddle Height (BDC Knee)",
        "Knee angle at BDC is tighter than target — consider raising saddle 5–10 mm.",
        "Leg is very extended at BDC — consider lowering saddle 5–10 mm to avoid hip rocking or hamstring strain.",
        "Saddle height puts your BDC knee extension right in the sweet spot.",
    )
    check(
        "tdc_hip",
        "Closed Hip Angle (TDC)",
        "Hip angle is tight at the top of the stroke — consider raising bars, moving saddle slightly forward, or trying shorter cranks.",
        "Hip angle is very open at TDC — comfortable, with room for a slightly lower front end if desired.",
        "Healthy hip clearance at the top of the pedal stroke.",
    )
    check(
        "torso",
        "Torso Angle",
        "Torso is more aggressive/low than typical for this preset — add stem spacers or shorten reach if neck/lower back fatigues.",
        "Torso is more upright than typical for this preset — comfortable, or lower stem slightly for better aerodynamics.",
        "Torso pitch matches this riding style well.",
    )
    check(
        "shoulder",
        "Reach (Shoulder Angle)",
        "Shoulder angle is compact — reach may feel cramped; consider a slightly longer stem or moving saddle back if balanced.",
        "Shoulder angle is stretched out — consider a shorter stem or higher bars to take pressure off hands and shoulders.",
        "Cockpit reach keeps your shoulder angle well-supported.",
    )
    check(
        "bdc_foot",
        "Foot Pitch (BDC)",
        "Heel is dropping below the pedal spindle at BDC — check cleat fore/aft position or slightly lower saddle.",
        "Noticeable toe-pointing at BDC — often a sign the saddle is slightly too high or cleats are far forward.",
        "Foot pitch is controlled and stable at the bottom of the stroke.",
    )
    check(
        "elbow",
        "Elbow Bend",
        "Elbows are quite bent — check if cockpit reach is short or bars are low.",
        "Arms are nearly locked straight — soften elbows slightly or shorten reach to absorb road vibration.",
        "Relaxed elbow bend for shock absorption and control.",
    )

    return cues


def compute_session_analytics(
    corrected_tracks: Dict[str, np.ndarray],
    width: int,
    height: int,
    fps: float,
    side: Side,
    horizon_deg: float,
    trim_start: int,
    trim_end: int,
    preset: DisciplinePreset,
) -> Dict[str, Any]:
    """Compute per-frame angles, BDC/TDC stroke detection, cadence, summary stats, and fit cues."""
    n = len(next(iter(corrected_tracks.values()))) if corrected_tracks else 0
    if n == 0:
        return {
            "frames": [],
            "bdc_frames": [],
            "tdc_frames": [],
            "best_bdc_frame": 0,
            "best_tdc_frame": 0,
            "cadence_rpm": None,
            "stroke_count": 0,
            "summary": {},
            "zones": {},
            "cues": [],
            "preset": preset,
            "preset_ranges": FIT_PRESETS[preset]["ranges"],
        }

    t0 = max(0, min(n - 1, trim_start))
    t1 = max(t0, min(n - 1, trim_end if trim_end > 0 else n - 1))

    frame_angles: List[Dict[str, Any]] = []
    for i in range(n):
        joints_i = {j: (float(arr[i, 0]), float(arr[i, 1])) for j, arr in corrected_tracks.items()}
        ang = compute_frame_angles(joints_i, width=width, height=height, side=side, horizon_deg=horizon_deg)
        ang["frame"] = i
        ang["timestamp"] = round(i / fps, 3) if fps > 0 else 0.0
        frame_angles.append(ang)

    # Extract knee angle array inside active trim window for BDC / TDC peak detection
    seg_len = t1 - t0 + 1
    knee_seg = np.array(
        [frame_angles[i]["knee"] if frame_angles[i]["knee"] is not None else np.nan for i in range(t0, t1 + 1)],
        dtype=np.float64,
    )

    bdc_frames: List[int] = []
    tdc_frames: List[int] = []

    if seg_len >= 5 and np.sum(~np.isnan(knee_seg)) >= 5:
        # Fill any rare NaNs for peak detection
        valid = ~np.isnan(knee_seg)
        idx = np.arange(seg_len)
        filled = knee_seg.copy()
        filled[~valid] = np.interp(idx[~valid], idx[valid], knee_seg[valid])

        min_dist = max(3, int(round(0.38 * fps)))  # up to ~155 RPM
        prominence = max(8.0, float(np.ptp(filled)) * 0.22)

        peaks, _ = find_peaks(filled, distance=min_dist, prominence=prominence)
        troughs, _ = find_peaks(-filled, distance=min_dist, prominence=prominence)

        bdc_frames = [int(t0 + p) for p in peaks]
        tdc_frames = [int(t0 + t) for t in troughs]

        # Fallback for very short clips (< 1 full revolution): pick absolute max / min inside trim
        if not bdc_frames:
            bdc_frames = [int(t0 + int(np.argmax(filled)))]
        if not tdc_frames:
            tdc_frames = [int(t0 + int(np.argmin(filled)))]
    else:
        bdc_frames = [t0]
        tdc_frames = [t0]

    # Cadence estimation from median BDC-to-BDC period
    cadence_rpm: Optional[float] = None
    if len(bdc_frames) >= 2 and fps > 0:
        diffs = np.diff(bdc_frames)
        med_frames = float(np.median(diffs))
        if med_frames > 0:
            cadence_rpm = round(60.0 * fps / med_frames, 1)

    def collect(indices: List[int], key: str) -> List[float]:
        return [float(frame_angles[i][key]) for i in indices if frame_angles[i].get(key) is not None]

    trim_indices = list(range(t0, t1 + 1))
    bdc_knee_vals = collect(bdc_frames, "knee")
    bdc_knee_flex_vals = collect(bdc_frames, "knee_flexion")
    tdc_knee_vals = collect(tdc_frames, "knee")
    bdc_hip_vals = collect(bdc_frames, "hip")
    tdc_hip_vals = collect(tdc_frames, "hip")
    bdc_foot_vals = collect(bdc_frames, "foot")
    bdc_ankle_vals = collect(bdc_frames, "ankle")
    torso_vals = collect(trim_indices, "torso")
    shoulder_vals = collect(trim_indices, "shoulder")
    elbow_vals = collect(trim_indices, "elbow")

    summary = {
        "bdc_knee": _summary_stats(bdc_knee_vals),
        "bdc_knee_flexion": _summary_stats(bdc_knee_flex_vals),
        "tdc_knee": _summary_stats(tdc_knee_vals),
        "bdc_hip": _summary_stats(bdc_hip_vals),
        "tdc_hip": _summary_stats(tdc_hip_vals),
        "bdc_foot": _summary_stats(bdc_foot_vals),
        "bdc_ankle": _summary_stats(bdc_ankle_vals),
        "torso": _summary_stats(torso_vals),
        "shoulder": _summary_stats(shoulder_vals),
        "elbow": _summary_stats(elbow_vals),
    }

    # Representative best BDC / TDC frames (closest to median value)
    best_bdc_frame = bdc_frames[0]
    if bdc_knee_vals:
        med = float(np.median(bdc_knee_vals))
        best_bdc_frame = min(
            bdc_frames,
            key=lambda f: abs((frame_angles[f]["knee"] or med) - med),
        )

    best_tdc_frame = tdc_frames[0]
    if tdc_hip_vals:
        med = float(np.median(tdc_hip_vals))
        best_tdc_frame = min(
            tdc_frames,
            key=lambda f: abs((frame_angles[f]["hip"] or med) - med),
        )

    headline = {
        "bdc_knee": summary["bdc_knee"]["mean"],
        "tdc_hip": summary["tdc_hip"]["mean"],
        "torso": summary["torso"]["mean"],
        "shoulder": summary["shoulder"]["mean"],
        "elbow": summary["elbow"]["mean"],
        "bdc_foot": summary["bdc_foot"]["mean"],
    }

    preset_ranges = FIT_PRESETS[preset]["ranges"]
    zones = {
        key: classify_zone(headline.get(key), bounds) for key, bounds in preset_ranges.items()
    }
    cues = _generate_cues(headline, preset)

    return {
        "frames": frame_angles,
        "bdc_frames": bdc_frames,
        "tdc_frames": tdc_frames,
        "best_bdc_frame": best_bdc_frame,
        "best_tdc_frame": best_tdc_frame,
        "cadence_rpm": cadence_rpm,
        "stroke_count": len(bdc_frames),
        "summary": summary,
        "zones": zones,
        "cues": cues,
        "preset": preset,
        "preset_ranges": preset_ranges,
    }
