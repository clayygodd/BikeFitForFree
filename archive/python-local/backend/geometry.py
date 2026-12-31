from __future__ import annotations

import math
from typing import Dict, Optional, Tuple

from backend.models import Side


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def angle_between(v1: Tuple[float, float], v2: Tuple[float, float]) -> Optional[float]:
    """Unsigned angle in degrees [0, 180] between two 2D vectors."""
    n1 = math.hypot(v1[0], v1[1])
    n2 = math.hypot(v2[0], v2[1])
    if n1 < 1e-6 or n2 < 1e-6:
        return None
    cos_a = clamp((v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2), -1.0, 1.0)
    return math.degrees(math.acos(cos_a))


def compute_horizon_angle_deg(
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    width: int,
    height: int,
) -> float:
    """Compute camera tilt in degrees from two normalized points on a level horizontal line.

    Returns angle in degrees of the left-to-right horizontal line in image coordinates (+y down).
    Positive means the right side of the horizontal line sits lower in the image.
    """
    x1, y1 = p1[0] * width, p1[1] * height
    x2, y2 = p2[0] * width, p2[1] * height
    if x2 < x1:
        x1, y1, x2, y2 = x2, y2, x1, y1
    dx = x2 - x1
    dy = y2 - y1
    if math.hypot(dx, dy) < 1e-6:
        return 0.0
    return math.degrees(math.atan2(dy, dx))


def leveled_basis(side: Side, horizon_deg: float) -> Tuple[Tuple[float, float], Tuple[float, float]]:
    """Return (u_forward, u_up) unit vectors in image pixel coords (+x right, +y down).

    - side == 'left': rider faces left (-x direction).
    - side == 'right': rider faces right (+x direction).
    """
    h = math.radians(horizon_deg)
    ch = math.cos(h)
    sh = math.sin(h)
    u_fwd = (-ch, -sh) if side == "left" else (ch, sh)
    # Image +y is down; rotating (ch, sh) by -90 deg gives (sh, -ch), which points UP.
    u_up = (sh, -ch)
    return u_fwd, u_up


def compute_frame_angles(
    joints_norm: Dict[str, Tuple[float, float]],
    width: int,
    height: int,
    side: Side,
    horizon_deg: float = 0.0,
) -> Dict[str, Optional[float]]:
    """Compute all 7 bike-fit angles (in degrees) from normalized joint coordinates.

    All vectors are converted to pixel coordinates first so non-square aspect ratios
    never distort angles.
    """
    px: Dict[str, Tuple[float, float]] = {
        k: (pt[0] * width, pt[1] * height) for k, pt in joints_norm.items()
    }

    def vec(a: str, b: str) -> Optional[Tuple[float, float]]:
        if a not in px or b not in px:
            return None
        return (px[b][0] - px[a][0], px[b][1] - px[a][1])

    u_fwd, u_up = leveled_basis(side, horizon_deg)
    u_down = (-u_up[0], -u_up[1])

    # 1. Shoulder angle: elbow - shoulder - hip
    v_sh_el = vec("shoulder", "elbow")
    v_sh_hp = vec("shoulder", "hip")
    shoulder = angle_between(v_sh_el, v_sh_hp) if (v_sh_el and v_sh_hp) else None

    # 2. Torso angle: hip -> shoulder relative to leveled forward horizontal (+ = above horizontal)
    v_hp_sh = vec("hip", "shoulder")
    torso: Optional[float] = None
    if v_hp_sh and math.hypot(*v_hp_sh) > 1e-6:
        fwd_comp = v_hp_sh[0] * u_fwd[0] + v_hp_sh[1] * u_fwd[1]
        up_comp = v_hp_sh[0] * u_up[0] + v_hp_sh[1] * u_up[1]
        torso = math.degrees(math.atan2(up_comp, fwd_comp))

    # 3. Hip angle: shoulder - hip - knee
    v_hp_kn = vec("hip", "knee")
    hip = angle_between(v_hp_sh, v_hp_kn) if (v_hp_sh and v_hp_kn) else None

    # 4. Knee angle: hip - knee - ankle (included extension angle; flexion = 180 - knee)
    v_kn_hp = vec("knee", "hip")
    v_kn_an = vec("knee", "ankle")
    knee = angle_between(v_kn_hp, v_kn_an) if (v_kn_hp and v_kn_an) else None
    knee_flexion = (180.0 - knee) if knee is not None else None

    # 5. Foot pitch: heel -> toe relative to leveled forward horizontal (+ = toe down, - = heel down)
    v_hl_to = vec("heel", "toe")
    foot: Optional[float] = None
    if v_hl_to and math.hypot(*v_hl_to) > 1e-6:
        fwd_comp = v_hl_to[0] * u_fwd[0] + v_hl_to[1] * u_fwd[1]
        down_comp = v_hl_to[0] * u_down[0] + v_hl_to[1] * u_down[1]
        foot = math.degrees(math.atan2(down_comp, fwd_comp))

    # 6. Elbow angle: shoulder - elbow - wrist
    v_el_sh = vec("elbow", "shoulder")
    v_el_wr = vec("elbow", "wrist")
    elbow = angle_between(v_el_sh, v_el_wr) if (v_el_sh and v_el_wr) else None

    # 7. Ankle angle: knee - ankle - toe
    v_an_kn = vec("ankle", "knee")
    v_an_to = vec("ankle", "toe")
    ankle = angle_between(v_an_kn, v_an_to) if (v_an_kn and v_an_to) else None

    return {
        "shoulder": round(shoulder, 2) if shoulder is not None else None,
        "torso": round(torso, 2) if torso is not None else None,
        "hip": round(hip, 2) if hip is not None else None,
        "knee": round(knee, 2) if knee is not None else None,
        "knee_flexion": round(knee_flexion, 2) if knee_flexion is not None else None,
        "foot": round(foot, 2) if foot is not None else None,
        "elbow": round(elbow, 2) if elbow is not None else None,
        "ankle": round(ankle, 2) if ankle is not None else None,
    }
