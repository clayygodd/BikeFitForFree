from __future__ import annotations

import math
from typing import Dict, List, Tuple

import numpy as np
from scipy.signal import savgol_filter

from backend.models import JOINT_NAMES, KeyframePin, Point2D, RawFramePose, Side

LOWER_BODY_SWAP_JOINTS = ("knee", "ankle", "heel", "toe")


def detect_facing_side(frames: List[RawFramePose]) -> Side:
    """Detect whether the rider faces left (left side toward camera) or right."""
    votes: List[float] = []
    for fp in frames:
        if not fp.detected:
            continue
        # Signal 1: nose vs shoulder midpoint
        if fp.nose and "shoulder" in fp.left and "shoulder" in fp.right:
            sh_x = 0.5 * (fp.left["shoulder"].x + fp.right["shoulder"].x)
            votes.append(fp.nose.x - sh_x)
        # Signal 2: wrist vs shoulder (hands are in front of shoulders on a bike)
        if "wrist" in fp.left and "shoulder" in fp.left:
            votes.append(fp.left["wrist"].x - fp.left["shoulder"].x)
        # Signal 3: toe vs heel (shoes point forward)
        if "toe" in fp.left and "heel" in fp.left:
            votes.append(fp.left["toe"].x - fp.left["heel"].x)

    if not votes:
        return "left"
    return "left" if float(np.median(votes)) < 0.0 else "right"


def _interpolate_missing(arr: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Linearly interpolate invalid entries in a 1D array, holding edge values."""
    out = arr.copy()
    idx = np.arange(len(arr))
    good = np.where(valid)[0]
    if len(good) == 0:
        return out
    if len(good) == 1:
        out[:] = arr[good[0]]
        return out
    out[~valid] = np.interp(idx[~valid], good, arr[good])
    return out


def _unswap_and_clean_track(
    frames: List[RawFramePose],
    side: Side,
) -> Dict[str, np.ndarray]:
    """Extract near-side (N, 2) tracks per joint, repairing brief L/R leg swaps and spikes."""
    n = len(frames)
    other_side: Side = "right" if side == "left" else "left"
    tracks: Dict[str, np.ndarray] = {}

    for joint in JOINT_NAMES:
        near_xy = np.full((n, 2), np.nan, dtype=np.float64)
        far_xy = np.full((n, 2), np.nan, dtype=np.float64)
        near_vis = np.zeros(n, dtype=np.float64)
        far_vis = np.zeros(n, dtype=np.float64)

        for i, fp in enumerate(frames):
            if not fp.detected:
                continue
            near_map = fp.left if side == "left" else fp.right
            far_map = fp.left if other_side == "left" else fp.right
            if joint in near_map:
                j = near_map[joint]
                near_xy[i] = (j.x, j.y)
                near_vis[i] = j.visibility
            if joint in far_map:
                j = far_map[joint]
                far_xy[i] = (j.x, j.y)
                far_vis[i] = j.visibility

        # Step 1: Anti-leg-swap check for lower-body joints.
        # If near joint jumps abruptly AND far joint sits much closer to previous position, swap it in.
        if joint in LOWER_BODY_SWAP_JOINTS and n > 2:
            cleaned = near_xy.copy()
            last_good = None
            for i in range(n):
                if np.isnan(cleaned[i, 0]):
                    continue
                if last_good is None:
                    if near_vis[i] >= 0.35:
                        last_good = cleaned[i].copy()
                    continue
                d_near = float(np.hypot(*(cleaned[i] - last_good)))
                if d_near > 0.065 and not np.isnan(far_xy[i, 0]):
                    d_far = float(np.hypot(*(far_xy[i] - last_good)))
                    if d_far < d_near * 0.65 and far_vis[i] >= 0.25:
                        cleaned[i] = far_xy[i]
                        near_vis[i] = max(near_vis[i], far_vis[i])
                        d_near = d_far
                if d_near < 0.14 and near_vis[i] >= 0.25:
                    last_good = cleaned[i].copy()
            near_xy = cleaned

        # Step 2: Outlier rejection (low visibility or isolated velocity spike)
        valid = (~np.isnan(near_xy[:, 0])) & (near_vis >= 0.25)
        if np.sum(valid) < 2:
            valid = ~np.isnan(near_xy[:, 0])

        if np.sum(valid) >= 3:
            # Compute local median over 5-frame neighborhood to catch single-frame spikes
            xs = _interpolate_missing(near_xy[:, 0], valid)
            ys = _interpolate_missing(near_xy[:, 1], valid)
            for i in range(1, n - 1):
                if not valid[i]:
                    continue
                lo = max(0, i - 2)
                hi = min(n, i + 3)
                med_x = float(np.median(xs[lo:hi]))
                med_y = float(np.median(ys[lo:hi]))
                if math.hypot(xs[i] - med_x, ys[i] - med_y) > 0.08:
                    valid[i] = False

        xs = _interpolate_missing(near_xy[:, 0], valid)
        ys = _interpolate_missing(near_xy[:, 1], valid)
        tracks[joint] = np.column_stack([xs, ys])

    return tracks


def _apply_savgol(tracks: Dict[str, np.ndarray], smoothing: int, fps: float) -> Dict[str, np.ndarray]:
    """Apply zero-phase Savitzky-Golay smoothing scaled gently by FPS."""
    if smoothing <= 0:
        return {k: v.copy() for k, v in tracks.items()}

    # Scale smoothing window for high-fps clips (e.g. 60fps uses ~2x window of 30fps)
    fps_scale = max(1.0, fps / 30.0)
    win = int(round(smoothing * fps_scale))
    if win % 2 == 0:
        win += 1
    win = max(5, win)

    out: Dict[str, np.ndarray] = {}
    for joint, xy in tracks.items():
        n = len(xy)
        if n < 5:
            out[joint] = xy.copy()
            continue
        eff_win = min(win, n if n % 2 == 1 else n - 1)
        if eff_win < 5:
            out[joint] = xy.copy()
            continue
        sm_x = savgol_filter(xy[:, 0], window_length=eff_win, polyorder=2)
        sm_y = savgol_filter(xy[:, 1], window_length=eff_win, polyorder=2)
        out[joint] = np.column_stack([sm_x, sm_y])
    return out


def apply_user_corrections(
    base_tracks: Dict[str, np.ndarray],
    global_offsets: Dict[str, Point2D],
    keyframes: Dict[str, List[KeyframePin]],
) -> Dict[str, np.ndarray]:
    """Apply constant anatomical offsets + smoothly blended keyframe pins on top of smoothed tracks."""
    out: Dict[str, np.ndarray] = {}

    for joint, xy in base_tracks.items():
        arr = xy.copy()
        n = len(arr)

        # 1. Constant anatomical offset
        off = global_offsets.get(joint)
        if off is not None:
            arr[:, 0] += off.x
            arr[:, 1] += off.y

        # 2. Keyframe pins with smooth cosine decay / piecewise linear delta interpolation
        pins = sorted(keyframes.get(joint, []), key=lambda p: p.frame)
        if pins and n > 0:
            # Compute desired residual delta at each pinned frame relative to offset-adjusted base
            pin_frames = [max(0, min(n - 1, p.frame)) for p in pins]
            pin_radii = [max(1, p.radius) for p in pins]
            pin_deltas = [
                (p.x - arr[pf, 0], p.y - arr[pf, 1]) for p, pf in zip(pins, pin_frames)
            ]

            delta_x = np.zeros(n, dtype=np.float64)
            delta_y = np.zeros(n, dtype=np.float64)

            # Before first pin: cosine decay
            f0, r0, (dx0, dy0) = pin_frames[0], pin_radii[0], pin_deltas[0]
            start = max(0, f0 - r0)
            for f in range(start, f0):
                w = 0.5 * (1.0 + math.cos(math.pi * (f0 - f) / r0))
                delta_x[f] = dx0 * w
                delta_y[f] = dy0 * w

            # Between consecutive pins
            for idx in range(len(pins) - 1):
                fa, ra, (dxa, dya) = pin_frames[idx], pin_radii[idx], pin_deltas[idx]
                fb, rb, (dxb, dyb) = pin_frames[idx + 1], pin_radii[idx + 1], pin_deltas[idx + 1]
                if fa == fb:
                    continue
                gap = fb - fa
                if gap <= ra + rb:
                    # Smoothly bridge the two pins linearly in residual space
                    for f in range(fa, fb):
                        t = (f - fa) / gap
                        delta_x[f] = dxa * (1.0 - t) + dxb * t
                        delta_y[f] = dya * (1.0 - t) + dyb * t
                else:
                    # Separate localized regions with cosine tails
                    for f in range(fa, min(n, fa + ra + 1)):
                        w = 0.5 * (1.0 + math.cos(math.pi * (f - fa) / ra))
                        delta_x[f] = dxa * w
                        delta_y[f] = dya * w
                    for f in range(max(0, fb - rb), fb):
                        w = 0.5 * (1.0 + math.cos(math.pi * (fb - f) / rb))
                        delta_x[f] = dxb * w
                        delta_y[f] = dyb * w

            # At and after last pin: cosine decay
            fl, rl, (dxl, dyl) = pin_frames[-1], pin_radii[-1], pin_deltas[-1]
            delta_x[fl] = dxl
            delta_y[fl] = dyl
            end = min(n, fl + rl + 1)
            for f in range(fl + 1, end):
                w = 0.5 * (1.0 + math.cos(math.pi * (f - fl) / rl))
                delta_x[f] = dxl * w
                delta_y[f] = dyl * w

            # Ensure exact hit at every pin
            for pf, (pdx, pdy) in zip(pin_frames, pin_deltas):
                delta_x[pf] = pdx
                delta_y[pf] = pdy

            arr[:, 0] += delta_x
            arr[:, 1] += delta_y

        out[joint] = arr

    return out


def build_processed_tracks(
    frames: List[RawFramePose],
    side: Side,
    smoothing: int,
    fps: float,
    global_offsets: Dict[str, Point2D],
    keyframes: Dict[str, List[KeyframePin]],
) -> Tuple[Dict[str, np.ndarray], Dict[str, np.ndarray]]:
    """Return (base_smoothed_tracks, final_corrected_tracks) as dict[joint -> (N, 2)]."""
    cleaned = _unswap_and_clean_track(frames, side)
    smoothed = _apply_savgol(cleaned, smoothing=smoothing, fps=fps)
    corrected = apply_user_corrections(smoothed, global_offsets=global_offsets, keyframes=keyframes)
    return smoothed, corrected
