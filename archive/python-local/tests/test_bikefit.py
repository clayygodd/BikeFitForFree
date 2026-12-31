from __future__ import annotations

import math
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.analytics import compute_session_analytics
from backend.geometry import compute_frame_angles, compute_horizon_angle_deg
from backend.models import (
    DisplaySettings,
    KeyframePin,
    Point2D,
    RawFramePose,
    RawJoint,
    SessionState,
    VideoMetadata,
)
from backend.renderer import export_annotated_video, export_snapshot_png, render_overlay_on_frame
from backend.server import create_app
from backend.smoothing import build_processed_tracks, detect_facing_side
from backend.storage import SessionStorage


def _make_cyclist_frame(
    frame_idx: int,
    fps: float = 30.0,
    rpm: float = 90.0,
    side: str = "left",
    saddle_height_scale: float = 1.0,
) -> RawFramePose:
    """Generate a physically plausible cycling pose frame with smooth circular crank motion."""
    t = frame_idx / fps
    theta = 2.0 * math.pi * (rpm / 60.0) * t  # 0 = 3 o'clock, pi/2 = BDC (6 o'clock), 3pi/2 = TDC (12 o'clock)
    sign = -1.0 if side == "left" else 1.0  # facing direction (+x right, -x left)

    # Hip fixed on saddle
    hip = (0.55 if side == "left" else 0.45, 0.36)
    # Shoulder forward and up (~42 deg torso angle on 16:9 aspect)
    shoulder = (hip[0] + sign * 0.16, hip[1] - 0.25)
    elbow = (shoulder[0] + sign * 0.08, shoulder[1] + 0.18)
    wrist = (elbow[0] + sign * 0.09, elbow[1] + 0.13)

    # Bottom bracket below and forward of hip
    bb = (hip[0] + sign * 0.06, hip[1] + 0.38 * saddle_height_scale)
    crank_rx = 0.055
    crank_ry = 0.098
    ankle_x = bb[0] + sign * crank_rx * math.cos(theta)
    ankle_y = bb[1] + crank_ry * math.sin(theta)

    # Compute knee from 2-link IK-ish forward bend so knee angle cycles ~75 deg (TDC) to ~143 deg (BDC)
    mid_x = 0.5 * (hip[0] + ankle_x)
    mid_y = 0.5 * (hip[1] + ankle_y)
    dist = math.hypot(ankle_x - hip[0], ankle_y - hip[1])
    bend = max(0.025, 0.22 - 0.38 * dist)
    knee = (mid_x + sign * bend, mid_y - 0.015)

    heel = (ankle_x - sign * 0.015, ankle_y + 0.045)
    toe = (heel[0] + sign * 0.085, heel[1] + 0.010)  # slight toe-down

    near = {
        "wrist": RawJoint(x=wrist[0], y=wrist[1], visibility=0.95),
        "elbow": RawJoint(x=elbow[0], y=elbow[1], visibility=0.95),
        "shoulder": RawJoint(x=shoulder[0], y=shoulder[1], visibility=0.98),
        "hip": RawJoint(x=hip[0], y=hip[1], visibility=0.98),
        "knee": RawJoint(x=knee[0], y=knee[1], visibility=0.98),
        "ankle": RawJoint(x=ankle_x, y=ankle_y, visibility=0.95),
        "heel": RawJoint(x=heel[0], y=heel[1], visibility=0.92),
        "toe": RawJoint(x=toe[0], y=toe[1], visibility=0.92),
    }

    # Far leg 180 deg out of phase
    theta_far = theta + math.pi
    far_ankle_x = bb[0] + sign * crank_rx * math.cos(theta_far)
    far_ankle_y = bb[1] + crank_ry * math.sin(theta_far)
    far = dict(near)
    far["ankle"] = RawJoint(x=far_ankle_x, y=far_ankle_y, visibility=0.45)
    far["knee"] = RawJoint(x=0.5 * (hip[0] + far_ankle_x) + sign * 0.10, y=0.5 * (hip[1] + far_ankle_y), visibility=0.45)

    nose = RawJoint(x=shoulder[0] + sign * 0.08, y=shoulder[1] - 0.06, visibility=0.9)
    return RawFramePose(
        frame=frame_idx,
        timestamp=round(t, 4),
        left=near if side == "left" else far,
        right=far if side == "left" else near,
        nose=nose,
        detected=True,
    )


def test_geometry_angles_and_horizon_compensation() -> None:
    w, h = 1280, 720
    # Construct exact pixel geometry facing left
    hip_px = (700.0, 300.0)
    # 45 deg above left horizontal
    sh_px = (700.0 - 200.0, 300.0 - 200.0)
    # Elbow 90 deg from torso
    el_px = (sh_px[0] - 100.0, sh_px[1] + 100.0)
    wr_px = (el_px[0] - 100.0, el_px[1] + 100.0)  # straight 180 deg elbow
    # Knee straight below hip -> hip angle = 45 + 90 = 135 deg
    kn_px = (700.0, 500.0)
    # Ankle slightly behind vertical -> knee angle < 180
    an_px = (750.0, 680.0)
    hl_px = (760.0, 700.0)
    # Toe 10 deg down from left horizontal
    rad10 = math.radians(10.0)
    to_px = (hl_px[0] - 100.0 * math.cos(rad10), hl_px[1] + 100.0 * math.sin(rad10))

    joints_norm = {
        k: (pt[0] / w, pt[1] / h)
        for k, pt in [
            ("hip", hip_px),
            ("shoulder", sh_px),
            ("elbow", el_px),
            ("wrist", wr_px),
            ("knee", kn_px),
            ("ankle", an_px),
            ("heel", hl_px),
            ("toe", to_px),
        ]
    }
    ang = compute_frame_angles(joints_norm, w, h, side="left", horizon_deg=0.0)
    assert abs(ang["torso"] - 45.0) < 0.1
    assert abs(ang["shoulder"] - 90.0) < 0.1
    assert abs(ang["hip"] - 135.0) < 0.1
    assert abs(ang["elbow"] - 180.0) < 0.1
    assert abs(ang["foot"] - 10.0) < 0.1
    assert abs((ang["knee"] + ang["knee_flexion"]) - 180.0) < 0.05

    # Now rotate the entire image +6 deg clockwise (simulating a tilted phone camera!)
    tilt = math.radians(6.0)
    cx, cy = w / 2.0, h / 2.0

    def rot(pt: tuple[float, float]) -> tuple[float, float]:
        dx, dy = pt[0] - cx, pt[1] - cy
        rx = cx + dx * math.cos(tilt) - dy * math.sin(tilt)
        ry = cy + dx * math.sin(tilt) + dy * math.cos(tilt)
        return (rx / w, ry / h)

    tilted_joints = {k: rot((v[0] * w, v[1] * h)) for k, v in joints_norm.items()}
    p1_tilted = rot((200.0, 650.0))
    p2_tilted = rot((1000.0, 650.0))
    h_deg = compute_horizon_angle_deg(p1_tilted, p2_tilted, w, h)
    assert abs(h_deg - 6.0) < 0.05

    ang_leveled = compute_frame_angles(tilted_joints, w, h, side="left", horizon_deg=h_deg)
    assert abs(ang_leveled["torso"] - 45.0) < 0.1
    assert abs(ang_leveled["foot"] - 10.0) < 0.1


def test_smoothing_leg_swap_and_user_corrections() -> None:
    frames = [_make_cyclist_frame(i, fps=30.0, rpm=90.0, side="left") for i in range(90)]
    assert detect_facing_side(frames) == "left"

    # Inject a 1-frame left/right ankle swap at frame 40
    orig_ankle_x = frames[40].left["ankle"].x
    orig_ankle_y = frames[40].left["ankle"].y
    frames[40].left["ankle"], frames[40].right["ankle"] = (
        frames[40].right["ankle"],
        frames[40].left["ankle"],
    )

    base, corrected = build_processed_tracks(
        frames,
        side="left",
        smoothing=7,
        fps=30.0,
        global_offsets={"hip": Point2D(x=-0.02, y=0.01)},
        keyframes={"knee": [KeyframePin(frame=20, x=0.40, y=0.50, radius=10)]},
    )

    # Leg swap should be repaired close to original trajectory
    assert abs(base["ankle"][40, 0] - orig_ankle_x) < 0.03
    assert abs(base["ankle"][40, 1] - orig_ankle_y) < 0.03

    # Global offset applied uniformly to hip
    assert np.allclose(corrected["hip"][:, 0] - base["hip"][:, 0], -0.02, atol=1e-6)
    assert np.allclose(corrected["hip"][:, 1] - base["hip"][:, 1], 0.01, atol=1e-6)

    # Keyframe pin hits exact target at frame 20 and decays smoothly to 0 outside radius
    assert abs(corrected["knee"][20, 0] - 0.40) < 1e-6
    assert abs(corrected["knee"][20, 1] - 0.50) < 1e-6
    assert abs(corrected["knee"][5, 0] - base["knee"][5, 0]) < 1e-6
    assert abs(corrected["knee"][35, 0] - base["knee"][35, 0]) < 1e-6


def test_pedal_stroke_analytics_and_cadence() -> None:
    frames = [_make_cyclist_frame(i, fps=30.0, rpm=90.0, side="left") for i in range(120)]
    _, corrected = build_processed_tracks(frames, "left", smoothing=5, fps=30.0, global_offsets={}, keyframes={})

    an = compute_session_analytics(
        corrected_tracks=corrected,
        width=1280,
        height=720,
        fps=30.0,
        side="left",
        horizon_deg=0.0,
        trim_start=0,
        trim_end=119,
        preset="road_endurance",
    )
    assert an["stroke_count"] >= 5
    assert an["cadence_rpm"] is not None
    assert abs(an["cadence_rpm"] - 90.0) < 4.0
    assert an["summary"]["bdc_knee"]["mean"] > an["summary"]["tdc_knee"]["mean"] + 25.0
    assert len(an["cues"]) >= 4


def test_renderer_and_ffmpeg_mp4_export(tmp_path: Path) -> None:
    w, h, fps, n = 640, 360, 30.0, 25
    in_mp4 = tmp_path / "synthetic.mp4"
    writer = cv2.VideoWriter(str(in_mp4), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(n):
        img = np.full((h, w, 3), (38, 42, 48), dtype=np.uint8)
        cv2.putText(img, f"F{i}", (20, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (200, 200, 200), 2)
        writer.write(img)
    writer.release()

    frames = [_make_cyclist_frame(i, fps=fps, rpm=90.0, side="left") for i in range(n)]
    _, corrected = build_processed_tracks(frames, "left", smoothing=5, fps=fps, global_offsets={}, keyframes={})

    # Single frame overlay
    sample_bgr = np.full((h, w, 3), 40, dtype=np.uint8)
    joints0 = {j: (float(arr[0, 0]), float(arr[0, 1])) for j, arr in corrected.items()}
    drawn = render_overlay_on_frame(
        sample_bgr, joints0, "left", 0.0, DisplaySettings(show_elbow=True, show_ankle=True), "road_endurance", True, True, "BDC", 0.0
    )
    assert drawn.shape == sample_bgr.shape
    assert not np.array_equal(drawn, sample_bgr)

    # PNG snapshot
    snap_path = tmp_path / "snap.png"
    export_snapshot_png(in_mp4, snap_path, 5, corrected, "left", 0.0, DisplaySettings(), "road_endurance")
    assert snap_path.exists() and snap_path.stat().st_size > 2000

    # 0.5x slow-mo H.264 MP4 export via ffmpeg
    out_mp4 = tmp_path / "annotated_0_5x.mp4"
    export_annotated_video(
        video_path=in_mp4,
        output_path=out_mp4,
        corrected_tracks=corrected,
        side="left",
        horizon_deg=0.0,
        display=DisplaySettings(),
        preset="road_endurance",
        trim_start=2,
        trim_end=20,
        speed=0.5,
        color_by_fit_zone=False,
        show_hud=True,
        bdc_frames={5},
        tdc_frames={15},
    )
    assert out_mp4.exists() and out_mp4.stat().st_size > 5000
    cap = cv2.VideoCapture(str(out_mp4))
    assert cap.isOpened()
    assert int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) == w
    assert int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) == h
    out_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    # 19 source frames at 0.5x -> ~38 output frames
    assert out_frames >= 30


def test_fastapi_endpoints_and_compare(tmp_path: Path) -> None:
    storage = SessionStorage(base_dir=tmp_path / "sessions")
    app = create_app(storage=storage)
    client = TestClient(app)

    # Seed two ready sessions (baseline vs raised saddle)
    for sid, name, scale in [("sess_a", "Baseline", 0.96), ("sess_b", "Saddle +8mm", 1.04)]:
        sdir = storage.session_dir(sid)
        sdir.mkdir(parents=True, exist_ok=True)
        # Tiny mp4
        vp = storage.video_path(sid)
        writer = cv2.VideoWriter(str(vp), cv2.VideoWriter_fourcc(*"mp4v"), 30.0, (640, 360))
        for _ in range(60):
            writer.write(np.full((360, 640, 3), 30, dtype=np.uint8))
        writer.release()

        poses = [_make_cyclist_frame(i, fps=30.0, rpm=90.0, side="left", saddle_height_scale=scale) for i in range(60)]
        storage.save_poses(sid, poses)
        storage.save_state(
            SessionState(
                session_id=sid,
                name=name,
                created_at="2026-12-28T00:00:00+00:00",
                status="ready",
                progress=1.0,
                video=VideoMetadata(filename=f"{sid}.mp4", width=640, height=360, fps=30.0, frame_count=60, duration=2.0),
                detected_side="left",
                side="left",
                trim_start=0,
                trim_end=59,
            )
        )

    assert client.get("/api/presets").status_code == 200
    assert len(client.get("/api/sessions").json()["sessions"]) == 2

    # PATCH update with horizon + keyframe pin + notes
    patch_res = client.patch(
        "/api/sessions/sess_a",
        json={
            "notes": "Test note",
            "horizon": {"p1": {"x": 0.1, "y": 0.9}, "p2": {"x": 0.9, "y": 0.9}, "angle_deg": 0.0},
            "keyframes": {"hip": [{"frame": 10, "x": 0.54, "y": 0.35, "radius": 8}]},
        },
    )
    assert patch_res.status_code == 200
    body = patch_res.json()
    assert body["state"]["notes"] == "Test note"
    assert abs(body["tracks"]["hip"][10][0] - 0.54) < 1e-4

    # CSV, JSON, PNG snapshot, Compare
    csv_res = client.get("/api/sessions/sess_a/export/csv")
    assert csv_res.status_code == 200 and "knee_flexion" in csv_res.text

    json_res = client.get("/api/sessions/sess_a/export/json")
    assert json_res.status_code == 200 and "analytics" in json_res.json()

    snap_res = client.post("/api/sessions/sess_a/export/snapshot", json={"frame": 5, "label": "BDC"})
    assert snap_res.status_code == 200 and snap_res.headers["content-type"] == "image/png"

    cmp_res = client.get("/api/compare?a=sess_a&b=sess_b")
    assert cmp_res.status_code == 200
    rows = {r["key"]: r for r in cmp_res.json()["rows"]}
    assert rows["bdc_knee"]["delta"] > 0  # higher saddle increased BDC knee extension!
