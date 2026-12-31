from __future__ import annotations

import logging
import shutil
import subprocess
from pathlib import Path
from typing import Callable, List, Optional

import cv2
import httpx
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision

from backend.models import ModelVariant, RawFramePose, RawJoint, VideoMetadata

logger = logging.getLogger(__name__)

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

MODEL_URLS: dict[ModelVariant, tuple[str, str]] = {
    "heavy": (
        "pose_landmarker_heavy.task",
        "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task",
    ),
    "full": (
        "pose_landmarker_full.task",
        "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task",
    ),
}

# MediaPipe Pose 33-landmark indices
LEFT_LANDMARKS = {
    "shoulder": 11,
    "elbow": 13,
    "wrist": 15,
    "hip": 23,
    "knee": 25,
    "ankle": 27,
    "heel": 29,
    "toe": 31,
}

RIGHT_LANDMARKS = {
    "shoulder": 12,
    "elbow": 14,
    "wrist": 16,
    "hip": 24,
    "knee": 26,
    "ankle": 28,
    "heel": 30,
    "toe": 32,
}

NOSE_INDEX = 0


def find_ffmpeg() -> str:
    """Locate ffmpeg executable on PATH."""
    exe = shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError(
            "ffmpeg was not found on PATH. Please install ffmpeg and add it to PATH."
        )
    return exe


def ensure_pose_model(
    variant: ModelVariant = "heavy",
    on_progress: Optional[Callable[[float, str], None]] = None,
) -> Path:
    """Download the requested MediaPipe Pose Landmarker .task bundle if not cached locally."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    filename, url = MODEL_URLS[variant]
    target = MODELS_DIR / filename
    if target.exists() and target.stat().st_size > 1_000_000:
        return target

    tmp = target.with_suffix(".task.part")
    if on_progress:
        on_progress(0.02, f"Downloading MediaPipe {variant} pose model...")

    with httpx.stream("GET", url, follow_redirects=True, timeout=120.0) as resp:
        resp.raise_for_status()
        total = int(resp.headers.get("content-length", "0"))
        downloaded = 0
        with tmp.open("wb") as f:
            for chunk in resp.iter_bytes(chunk_size=131072):
                f.write(chunk)
                downloaded += len(chunk)
                if total > 0 and on_progress:
                    on_progress(0.02 + 0.08 * (downloaded / total), f"Downloading MediaPipe {variant} model...")

    tmp.replace(target)
    return target


def normalize_video_for_analysis(
    input_path: Path,
    output_path: Path,
    original_filename: str,
    max_dim: int = 1920,
) -> VideoMetadata:
    """Normalize uploaded video to CFR H.264 yuv420p MP4 with EXIF rotation baked in.

    Baking rotation + CFR guarantees 1-to-1 frame sync between OpenCV pose analysis
    and HTML5 <video> scrubbing in the browser.
    """
    ffmpeg = find_ffmpeg()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    # Probe source FPS via OpenCV first so we can clamp absurd VFR values cleanly
    cap = cv2.VideoCapture(str(input_path))
    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    cap.release()
    if src_fps < 10.0 or src_fps > 120.0:
        src_fps = 30.0
    # Cap analysis/playback fps at 60 for snappy CPU processing while keeping smooth slow-mo
    target_fps = min(src_fps, 60.0)
    # Keep standard fractional rates clean
    if abs(target_fps - 29.97) < 0.15:
        fps_str = "30000/1001"
    elif abs(target_fps - 59.94) < 0.15:
        fps_str = "60000/1001"
    else:
        fps_str = f"{target_fps:.3f}"

    vf = (
        f"scale='if(gt(iw,ih),min({max_dim},iw),-2)':'if(gt(iw,ih),-2,min({max_dim},ih))',"
        "pad=ceil(iw/2)*2:ceil(ih/2)*2"
    )
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-an",
        "-vf",
        vf,
        "-r",
        fps_str,
        "-vsync",
        "cfr",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-g",
        "15",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg video normalization failed: {proc.stderr[-800:]}")

    return inspect_video(output_path, original_filename)


def inspect_video(video_path: Path, filename: Optional[str] = None) -> VideoMetadata:
    """Read exact frame count, dimensions, and FPS of a normalized CFR video."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    # Count accurately if container metadata is zero/unreliable
    if frame_count <= 0:
        cnt = 0
        while True:
            ok, _ = cap.read()
            if not ok:
                break
            cnt += 1
        frame_count = cnt
    cap.release()

    duration = round(frame_count / fps, 3) if fps > 0 else 0.0
    return VideoMetadata(
        filename=filename or video_path.name,
        width=width,
        height=height,
        fps=round(fps, 4),
        frame_count=frame_count,
        duration=duration,
        rotation_applied=0,
    )


def analyze_video_poses(
    video_path: Path,
    variant: ModelVariant = "heavy",
    on_progress: Optional[Callable[[float, str], None]] = None,
) -> List[RawFramePose]:
    """Run MediaPipe Pose Landmarker (VIDEO mode) over every frame of video_path."""
    model_path = ensure_pose_model(variant=variant, on_progress=on_progress)

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video for pose tracking: {video_path}")

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    total_frames = max(1, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))

    # Load model bytes in Python rather than passing model_asset_path so non-ASCII
    # Windows paths (e.g., CJK folder names like 桌面) always work cleanly.
    base_options = mp_python.BaseOptions(model_asset_buffer=model_path.read_bytes())
    options = vision.PoseLandmarkerOptions(
        base_options=base_options,
        running_mode=vision.RunningMode.VIDEO,
        num_poses=1,
        min_pose_detection_confidence=0.4,
        min_pose_presence_confidence=0.4,
        min_tracking_confidence=0.4,
    )

    results_list: List[RawFramePose] = []
    if on_progress:
        on_progress(0.10, "Running pose estimation...")

    with vision.PoseLandmarker.create_from_options(options) as landmarker:
        frame_idx = 0
        last_ts_ms = -1
        while True:
            ok, frame_bgr = cap.read()
            if not ok:
                break

            rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
            mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

            # MediaPipe VIDEO mode requires strictly monotonically increasing integer ms timestamps
            ts_ms = int(round((frame_idx * 1000.0) / fps))
            if ts_ms <= last_ts_ms:
                ts_ms = last_ts_ms + 1
            last_ts_ms = ts_ms

            detection = landmarker.detect_for_video(mp_image, ts_ms)

            if detection.pose_landmarks and len(detection.pose_landmarks) > 0:
                lms = detection.pose_landmarks[0]
                left_joints = {
                    name: RawJoint(
                        x=round(float(lms[idx].x), 5),
                        y=round(float(lms[idx].y), 5),
                        z=round(float(lms[idx].z), 5),
                        visibility=round(float(getattr(lms[idx], "visibility", 1.0)), 4),
                    )
                    for name, idx in LEFT_LANDMARKS.items()
                }
                right_joints = {
                    name: RawJoint(
                        x=round(float(lms[idx].x), 5),
                        y=round(float(lms[idx].y), 5),
                        z=round(float(lms[idx].z), 5),
                        visibility=round(float(getattr(lms[idx], "visibility", 1.0)), 4),
                    )
                    for name, idx in RIGHT_LANDMARKS.items()
                }
                nose = RawJoint(
                    x=round(float(lms[NOSE_INDEX].x), 5),
                    y=round(float(lms[NOSE_INDEX].y), 5),
                    z=round(float(lms[NOSE_INDEX].z), 5),
                    visibility=round(float(getattr(lms[NOSE_INDEX], "visibility", 1.0)), 4),
                )
                results_list.append(
                    RawFramePose(
                        frame=frame_idx,
                        timestamp=round(frame_idx / fps, 4),
                        left=left_joints,
                        right=right_joints,
                        nose=nose,
                        detected=True,
                    )
                )
            else:
                results_list.append(
                    RawFramePose(
                        frame=frame_idx,
                        timestamp=round(frame_idx / fps, 4),
                        left={},
                        right={},
                        nose=None,
                        detected=False,
                    )
                )

            frame_idx += 1
            if on_progress and (frame_idx % 5 == 0 or frame_idx == total_frames):
                pct = 0.10 + 0.88 * min(1.0, frame_idx / total_frames)
                on_progress(pct, f"Analyzing frame {frame_idx}/{total_frames}...")

    cap.release()
    if on_progress:
        on_progress(1.0, "Pose analysis complete.")
    return results_list
