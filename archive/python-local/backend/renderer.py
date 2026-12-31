from __future__ import annotations

from functools import lru_cache
import math
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from backend.analytics import FIT_PRESETS, classify_zone
from backend.geometry import compute_frame_angles, leveled_basis
from backend.models import DisciplinePreset, DisplaySettings, Side
from backend.pose_tracker import find_ffmpeg

# Reference-photo neon green aesthetic
NEON_GREEN = (74, 238, 74, 245)
NEON_GREEN_SOFT = (74, 238, 74, 165)
WHITE_TEXT = (255, 255, 255, 255)
SHADOW_TEXT = (0, 0, 0, 195)

ZONE_COLORS = {
    "green": (74, 238, 74, 245),
    "amber": (251, 191, 36, 245),
    "red": (248, 113, 113, 245),
    "neutral": NEON_GREEN,
}

SKELETON_SEGMENTS = [
    ("wrist", "elbow"),
    ("elbow", "shoulder"),
    ("shoulder", "hip"),
    ("hip", "knee"),
    ("knee", "ankle"),
    ("ankle", "heel"),
    ("heel", "toe"),
]


@lru_cache(maxsize=32)
def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/segoeuib.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/calibrib.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                pass
    return ImageFont.load_default()


def _draw_dashed_line(
    draw: ImageDraw.ImageDraw,
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    color: Tuple[int, int, int, int],
    width: int,
    dash_len: float,
    gap_len: float,
) -> None:
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    dist = math.hypot(dx, dy)
    if dist < 1e-3:
        return
    ux, uy = dx / dist, dy / dist
    pos = 0.0
    while pos < dist:
        end = min(dist, pos + dash_len)
        draw.line(
            [
                (p1[0] + ux * pos, p1[1] + uy * pos),
                (p1[0] + ux * end, p1[1] + uy * end),
            ],
            fill=color,
            width=width,
        )
        pos += dash_len + gap_len


def _shortest_arc_angles(a1: float, a2: float) -> Tuple[float, float]:
    """Return (start_rad, sweep_rad) taking the shorter arc <= pi between a1 and a2."""
    diff = (a2 - a1 + math.pi) % (2.0 * math.pi) - math.pi
    return a1, diff


def _draw_dashed_arc(
    draw: ImageDraw.ImageDraw,
    center: Tuple[float, float],
    radius: float,
    a1: float,
    a2: float,
    color: Tuple[int, int, int, int],
    width: int,
    dash_px: float,
    gap_px: float,
) -> Tuple[float, float]:
    """Draw a dashed circular arc along the shortest path from angle a1 to a2 (radians).

    Returns the midpoint angle (radians) of the arc for convenient label placement.
    """
    start, sweep = _shortest_arc_angles(a1, a2)
    arc_len = abs(sweep) * radius
    if arc_len < 2.0 or radius < 2.0:
        return start + 0.5 * sweep

    step_angle = (dash_px + gap_px) / radius
    dash_angle = dash_px / radius
    sign = 1.0 if sweep >= 0 else -1.0
    total = abs(sweep)
    cur = 0.0
    while cur < total:
        seg_end = min(total, cur + dash_angle)
        ang0 = start + sign * cur
        ang1 = start + sign * seg_end
        # Subdivide short arc segment into crisp polyline
        steps = max(2, int(math.ceil(abs(ang1 - ang0) * radius / 4.0)))
        pts = [
            (
                center[0] + radius * math.cos(ang0 + (ang1 - ang0) * (k / steps)),
                center[1] + radius * math.sin(ang0 + (ang1 - ang0) * (k / steps)),
            )
            for k in range(steps + 1)
        ]
        draw.line(pts, fill=color, width=width, joint="curve")
        cur += step_angle

    return start + 0.5 * sweep


def _draw_label(
    draw: ImageDraw.ImageDraw,
    pos: Tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    color: Tuple[int, int, int, int] = WHITE_TEXT,
    anchor: str = "mm",
) -> None:
    x, y = pos
    # Soft drop shadow / outline for legibility against bright walls or dark kits
    for ox, oy in ((-1, 0), (1, 0), (0, -1), (0, 1), (1, 1)):
        draw.text((x + ox, y + oy), text, font=font, fill=SHADOW_TEXT, anchor=anchor)
    draw.text((x, y), text, font=font, fill=color, anchor=anchor)


def render_overlay_on_frame(
    frame_bgr: np.ndarray,
    joints_norm: Dict[str, Tuple[float, float]],
    side: Side,
    horizon_deg: float,
    display: DisplaySettings,
    preset: DisciplinePreset,
    color_by_fit_zone: bool = False,
    show_hud: bool = False,
    phase_badge: Optional[str] = None,
    timestamp_sec: Optional[float] = None,
) -> np.ndarray:
    """Draw the bike-fit angle overlay matching the reference photo aesthetic onto frame_bgr."""
    h, w = frame_bgr.shape[:2]
    scale = min(w, h) / 720.0
    line_w = max(2, int(round(2.4 * scale)))
    arc_w = max(2, int(round(2.0 * scale)))
    joint_r = max(5, int(round(8.5 * scale)))
    font_size = max(14, int(round(23 * scale)))
    small_font_size = max(12, int(round(16 * scale)))

    font = _load_font(font_size)
    small_font = _load_font(small_font_size)

    angles = compute_frame_angles(joints_norm, width=w, height=h, side=side, horizon_deg=horizon_deg)
    px = {k: (pt[0] * w, pt[1] * h) for k, pt in joints_norm.items()}

    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    preset_ranges = FIT_PRESETS[preset]["ranges"]

    def metric_color(preset_key: str, val: Optional[float]) -> Tuple[int, int, int, int]:
        if not color_by_fit_zone or preset_key not in preset_ranges:
            return NEON_GREEN
        zone = classify_zone(val, preset_ranges[preset_key])
        return ZONE_COLORS.get(zone, NEON_GREEN)

    # 1. Skeleton lines
    for a, b in SKELETON_SEGMENTS:
        if a in px and b in px:
            draw.line([px[a], px[b]], fill=NEON_GREEN, width=line_w)

    u_fwd, _ = leveled_basis(side, horizon_deg)
    fwd_angle = math.atan2(u_fwd[1], u_fwd[0])

    dash = max(4.0, 5.5 * scale)
    gap = max(3.5, 4.5 * scale)

    # Limb length reference for proportional arc radii (matching the reference photo)
    torso_len = (
        math.hypot(px["shoulder"][0] - px["hip"][0], px["shoulder"][1] - px["hip"][1])
        if ("shoulder" in px and "hip" in px)
        else 140.0 * scale
    )
    femur_len = (
        math.hypot(px["knee"][0] - px["hip"][0], px["knee"][1] - px["hip"][1])
        if ("knee" in px and "hip" in px)
        else 140.0 * scale
    )

    # 2. Shoulder angle (elbow - shoulder - hip)
    if display.show_shoulder and angles["shoulder"] is not None and all(k in px for k in ("elbow", "shoulder", "hip")):
        c = px["shoulder"]
        a_el = math.atan2(px["elbow"][1] - c[1], px["elbow"][0] - c[0])
        a_hp = math.atan2(px["hip"][1] - c[1], px["hip"][0] - c[0])
        r = max(24.0 * scale, torso_len * 0.42)
        col = metric_color("shoulder", angles["shoulder"])
        mid = _draw_dashed_arc(draw, c, r, a_el, a_hp, col, arc_w, dash, gap)
        lbl_r = r * 0.68
        _draw_label(
            draw,
            (c[0] + lbl_r * math.cos(mid), c[1] + lbl_r * math.sin(mid)),
            f"{angles['shoulder']:.1f}°",
            font,
            WHITE_TEXT if not color_by_fit_zone else col,
        )

    # 3. Torso angle (hip -> shoulder vs leveled forward horizontal)
    if display.show_torso and angles["torso"] is not None and all(k in px for k in ("hip", "shoulder")):
        c = px["hip"]
        horiz_len = max(65.0 * scale, torso_len * 0.72)
        h_end = (c[0] + u_fwd[0] * horiz_len, c[1] + u_fwd[1] * horiz_len)
        _draw_dashed_line(draw, c, h_end, NEON_GREEN_SOFT, max(1, arc_w - 1), dash * 0.8, gap * 0.8)
        a_sh = math.atan2(px["shoulder"][1] - c[1], px["shoulder"][0] - c[0])
        r = max(28.0 * scale, torso_len * 0.48)
        col = metric_color("torso", angles["torso"])
        mid = _draw_dashed_arc(draw, c, r, fwd_angle, a_sh, col, arc_w, dash, gap)
        lbl_r = r * 0.72
        _draw_label(
            draw,
            (c[0] + lbl_r * math.cos(mid), c[1] + lbl_r * math.sin(mid)),
            f"{angles['torso']:.1f}°",
            font,
            WHITE_TEXT if not color_by_fit_zone else col,
        )

    # 4. Hip angle (shoulder - hip - knee)
    if display.show_hip and angles["hip"] is not None and all(k in px for k in ("shoulder", "hip", "knee")):
        c = px["hip"]
        a_sh = math.atan2(px["shoulder"][1] - c[1], px["shoulder"][0] - c[0])
        a_kn = math.atan2(px["knee"][1] - c[1], px["knee"][0] - c[0])
        r = max(42.0 * scale, min(torso_len, femur_len) * 0.62)
        col = metric_color("tdc_hip", angles["hip"]) if phase_badge == "TDC" else NEON_GREEN
        mid = _draw_dashed_arc(draw, c, r, a_sh, a_kn, col, arc_w, dash, gap)
        # Nudge slightly below horizontal so it doesn't collide with Torso label
        lbl_x = c[0] + (r * 0.68) * math.cos(mid)
        lbl_y = c[1] + (r * 0.68) * math.sin(mid) + 12.0 * scale
        _draw_label(
            draw,
            (lbl_x, lbl_y),
            f"{angles['hip']:.1f}°",
            font,
            WHITE_TEXT if not (color_by_fit_zone and phase_badge == "TDC") else col,
        )

    # 5. Knee angle (hip - knee - ankle)
    if display.show_knee and angles["knee"] is not None and all(k in px for k in ("hip", "knee", "ankle")):
        c = px["knee"]
        a_hp = math.atan2(px["hip"][1] - c[1], px["hip"][0] - c[0])
        a_an = math.atan2(px["ankle"][1] - c[1], px["ankle"][0] - c[0])
        r = max(36.0 * scale, femur_len * 0.54)
        col = metric_color("bdc_knee", angles["knee"])
        mid = _draw_dashed_arc(draw, c, r, a_hp, a_an, col, arc_w, dash, gap)
        val = angles["knee_flexion"] if display.knee_convention == "flexion" else angles["knee"]
        lbl_r = r * 0.64
        _draw_label(
            draw,
            (c[0] + lbl_r * math.cos(mid), c[1] + lbl_r * math.sin(mid)),
            f"{val:.1f}°",
            font,
            WHITE_TEXT if not color_by_fit_zone else col,
        )

    # 6. Foot pitch angle (heel -> toe vs leveled forward horizontal)
    if display.show_foot and angles["foot"] is not None and all(k in px for k in ("heel", "toe")):
        c = px["heel"]
        foot_len = math.hypot(px["toe"][0] - c[0], px["toe"][1] - c[1])
        h_end = (c[0] + u_fwd[0] * max(36.0 * scale, foot_len * 1.15), c[1] + u_fwd[1] * max(36.0 * scale, foot_len * 1.15))
        _draw_dashed_line(draw, c, h_end, NEON_GREEN_SOFT, max(1, arc_w - 1), dash * 0.7, gap * 0.7)
        col = metric_color("bdc_foot", angles["foot"])
        mid_x = 0.5 * (px["heel"][0] + px["toe"][0])
        mid_y = max(px["heel"][1], px["toe"][1]) + 14.0 * scale
        if mid_y > h - 18 * scale:
            mid_y = min(px["heel"][1], px["toe"][1]) - 14.0 * scale
        _draw_label(
            draw,
            (mid_x, mid_y),
            f"{angles['foot']:.1f}°",
            small_font,
            WHITE_TEXT if not color_by_fit_zone else col,
        )

    # 7. Optional Elbow angle
    if display.show_elbow and angles["elbow"] is not None and all(k in px for k in ("shoulder", "elbow", "wrist")):
        c = px["elbow"]
        a_sh = math.atan2(px["shoulder"][1] - c[1], px["shoulder"][0] - c[0])
        a_wr = math.atan2(px["wrist"][1] - c[1], px["wrist"][0] - c[0])
        r = max(22.0 * scale, torso_len * 0.24)
        col = metric_color("elbow", angles["elbow"])
        mid = _draw_dashed_arc(draw, c, r, a_sh, a_wr, col, arc_w, dash, gap)
        lbl_r = r + 22.0 * scale
        _draw_label(
            draw,
            (c[0] + lbl_r * math.cos(mid), c[1] + lbl_r * math.sin(mid)),
            f"{angles['elbow']:.1f}°",
            small_font,
            WHITE_TEXT if not color_by_fit_zone else col,
        )

    # 8. Optional Ankle angle (knee - ankle - toe)
    if display.show_ankle and angles["ankle"] is not None and all(k in px for k in ("knee", "ankle", "toe")):
        c = px["ankle"]
        a_kn = math.atan2(px["knee"][1] - c[1], px["knee"][0] - c[0])
        a_to = math.atan2(px["toe"][1] - c[1], px["toe"][0] - c[0])
        r = max(20.0 * scale, femur_len * 0.22)
        mid = _draw_dashed_arc(draw, c, r, a_kn, a_to, NEON_GREEN, arc_w, dash, gap)
        lbl_r = r + 22.0 * scale
        _draw_label(
            draw,
            (c[0] + lbl_r * math.cos(mid), c[1] + lbl_r * math.sin(mid)),
            f"{angles['ankle']:.1f}°",
            small_font,
            WHITE_TEXT,
        )

    # 9. Joint markers (hollow green circles with tiny center dot, matching reference photo)
    dot_r = max(1.5, 2.0 * scale)
    for _, (jx, jy) in px.items():
        draw.ellipse(
            [jx - joint_r, jy - joint_r, jx + joint_r, jy + joint_r],
            outline=NEON_GREEN,
            width=max(2, int(round(2.0 * scale))),
        )
        draw.ellipse(
            [jx - dot_r, jy - dot_r, jx + dot_r, jy + dot_r],
            fill=NEON_GREEN,
        )

    # 10. Optional compact corner HUD
    if show_hud:
        pad = int(round(14 * scale))
        box_w = int(round(235 * scale))
        lines = []
        if timestamp_sec is not None:
            t_str = f"t = {timestamp_sec:.2f}s"
            if phase_badge:
                t_str += f"  [{phase_badge}]"
            lines.append(t_str)
        knee_lbl = "Knee Flex" if display.knee_convention == "flexion" else "Knee"
        knee_val = angles["knee_flexion"] if display.knee_convention == "flexion" else angles["knee"]
        if knee_val is not None:
            lines.append(f"{knee_lbl}: {knee_val:.1f}°")
        if angles["hip"] is not None:
            lines.append(f"Hip: {angles['hip']:.1f}°   Torso: {angles['torso']:.1f}°")
        if angles["shoulder"] is not None and angles["foot"] is not None:
            lines.append(f"Shoulder: {angles['shoulder']:.1f}°   Foot: {angles['foot']:.1f}°")

        line_h = int(round(22 * scale))
        box_h = pad + len(lines) * line_h + int(round(8 * scale))
        draw.rounded_rectangle(
            [pad, pad, pad + box_w, pad + box_h],
            radius=int(round(10 * scale)),
            fill=(15, 23, 42, 185),
            outline=(74, 238, 74, 150),
            width=1,
        )
        cy = pad + int(round(10 * scale))
        for idx_l, txt in enumerate(lines):
            c_txt = NEON_GREEN if (idx_l == 0 and phase_badge) else WHITE_TEXT
            draw.text((pad + int(round(12 * scale)), cy), txt, font=small_font, fill=c_txt)
            cy += line_h

    # Alpha composite onto BGR frame
    frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
    base_img = Image.fromarray(frame_rgb).convert("RGBA")
    composed = Image.alpha_composite(base_img, overlay).convert("RGB")
    return cv2.cvtColor(np.asarray(composed), cv2.COLOR_RGB2BGR)


def export_annotated_video(
    video_path: Path,
    output_path: Path,
    corrected_tracks: Dict[str, np.ndarray],
    side: Side,
    horizon_deg: float,
    display: DisplaySettings,
    preset: DisciplinePreset,
    trim_start: int,
    trim_end: int,
    speed: float = 1.0,
    color_by_fit_zone: bool = False,
    show_hud: bool = False,
    bdc_frames: Optional[set[int]] = None,
    tdc_frames: Optional[set[int]] = None,
    on_progress: Optional[Callable[[float], None]] = None,
) -> Path:
    """Render annotated frames and pipe directly to ffmpeg for H.264 MP4 output."""
    ffmpeg = find_ffmpeg()
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video for export: {video_path}")

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    n_tracks = len(next(iter(corrected_tracks.values())))

    start_f = max(0, min(n_tracks - 1, trim_start))
    end_f = max(start_f, min(n_tracks - 1, trim_end if trim_end > 0 else n_tracks - 1))
    total_out = max(1, end_f - start_f + 1)

    # Slow-mo achieved cleanly by scaling output presentation framerate (or setpts) while keeping smooth playback!
    # For universal player compatibility (Windows Media Player / QuickTime / phones), keep output FPS >= 15
    # by repeating frames cleanly via ffmpeg's -r output rate when speed < 1.0.
    in_fps = max(1.0, src_fps * max(0.1, min(2.0, speed)))
    out_fps = max(24.0, src_fps) if speed < 1.0 else src_fps

    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-nostats",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{width}x{height}",
        "-r",
        f"{in_fps:.4f}",
        "-i",
        "-",
        "-r",
        f"{out_fps:.4f}",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(output_path),
    ]

    # Write ffmpeg stderr to a temporary file rather than subprocess.PIPE so long
    # exports (1000+ frames) can never fill the OS pipe buffer and deadlock.
    stderr_file = tempfile.TemporaryFile()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=stderr_file)
    assert proc.stdin is not None

    bdc_set = bdc_frames or set()
    tdc_set = tdc_frames or set()

    if start_f > 0:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_f)

    written = 0
    write_error: Optional[Exception] = None
    try:
        for f_idx in range(start_f, end_f + 1):
            ok, frame_bgr = cap.read()
            if not ok:
                break

            joints_i = {j: (float(arr[f_idx, 0]), float(arr[f_idx, 1])) for j, arr in corrected_tracks.items()}
            badge = None
            if any(abs(f_idx - b) <= 1 for b in bdc_set):
                badge = "BDC"
            elif any(abs(f_idx - t) <= 1 for t in tdc_set):
                badge = "TDC"

            annotated = render_overlay_on_frame(
                frame_bgr=frame_bgr,
                joints_norm=joints_i,
                side=side,
                horizon_deg=horizon_deg,
                display=display,
                preset=preset,
                color_by_fit_zone=color_by_fit_zone,
                show_hud=show_hud,
                phase_badge=badge,
                timestamp_sec=f_idx / src_fps,
            )
            proc.stdin.write(annotated.tobytes())
            written += 1
            if on_progress and (written % 5 == 0 or written == total_out):
                on_progress(min(0.97, (written / total_out) * 0.97))
    except Exception as exc:
        write_error = exc
    finally:
        cap.release()
        try:
            proc.stdin.close()
        except Exception:
            pass
        if on_progress and write_error is None:
            on_progress(0.99)
        ret = proc.wait()
        stderr_file.seek(0)
        stderr_bytes = stderr_file.read()
        stderr_file.close()
        if write_error is not None:
            raise RuntimeError(
                f"Export interrupted: {write_error} | ffmpeg: {stderr_bytes.decode(errors='ignore')[-500:]}"
            ) from write_error
        if ret != 0:
            raise RuntimeError(f"ffmpeg export failed: {stderr_bytes.decode(errors='ignore')[-800:]}")
        if on_progress:
            on_progress(1.0)

    return output_path


def export_snapshot_png(
    video_path: Path,
    output_path: Path,
    frame_idx: int,
    corrected_tracks: Dict[str, np.ndarray],
    side: Side,
    horizon_deg: float,
    display: DisplaySettings,
    preset: DisciplinePreset,
    color_by_fit_zone: bool = False,
    show_hud: bool = False,
    phase_badge: Optional[str] = None,
) -> Path:
    """Render a single annotated frame as a crisp PNG."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video for snapshot: {video_path}")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    n_tracks = len(next(iter(corrected_tracks.values())))
    safe_idx = max(0, min(n_tracks - 1, frame_idx))
    cap.set(cv2.CAP_PROP_POS_FRAMES, safe_idx)
    ok, frame_bgr = cap.read()
    cap.release()
    if not ok:
        raise RuntimeError(f"Could not read frame {safe_idx}")

    joints_i = {j: (float(arr[safe_idx, 0]), float(arr[safe_idx, 1])) for j, arr in corrected_tracks.items()}
    annotated = render_overlay_on_frame(
        frame_bgr=frame_bgr,
        joints_norm=joints_i,
        side=side,
        horizon_deg=horizon_deg,
        display=display,
        preset=preset,
        color_by_fit_zone=color_by_fit_zone,
        show_hud=show_hud,
        phase_badge=phase_badge,
        timestamp_sec=safe_idx / fps,
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ok_enc, buf = cv2.imencode(".png", annotated)
    if not ok_enc:
        raise RuntimeError("Failed to encode snapshot PNG.")
    output_path.write_bytes(buf.tobytes())
    return output_path
