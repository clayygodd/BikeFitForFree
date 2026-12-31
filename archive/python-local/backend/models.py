from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

JOINT_NAMES: tuple[str, ...] = (
    "wrist",
    "elbow",
    "shoulder",
    "hip",
    "knee",
    "ankle",
    "heel",
    "toe",
)

Side = Literal["left", "right"]
ModelVariant = Literal["heavy", "full"]
KneeConvention = Literal["extension", "flexion"]
DisciplinePreset = Literal["road_endurance", "road_race", "gravel", "tt_tri"]
ExportSpeed = Literal["1.0", "0.5", "0.25"]


class Point2D(BaseModel):
    x: float
    y: float


class RawJoint(BaseModel):
    x: float
    y: float
    z: float = 0.0
    visibility: float = 1.0


class RawFramePose(BaseModel):
    frame: int
    timestamp: float
    left: Dict[str, RawJoint]
    right: Dict[str, RawJoint]
    nose: Optional[RawJoint] = None
    detected: bool = True


class VideoMetadata(BaseModel):
    filename: str
    width: int
    height: int
    fps: float
    frame_count: int
    duration: float
    rotation_applied: int = 0


class KeyframePin(BaseModel):
    frame: int
    x: float
    y: float
    radius: int = 12


class HorizonCalibration(BaseModel):
    p1: Optional[Point2D] = None
    p2: Optional[Point2D] = None
    angle_deg: float = 0.0


class DisplaySettings(BaseModel):
    show_shoulder: bool = True
    show_torso: bool = True
    show_hip: bool = True
    show_knee: bool = True
    show_foot: bool = True
    show_elbow: bool = False
    show_ankle: bool = False
    knee_convention: KneeConvention = "extension"
    color_by_fit_zone: bool = False
    show_hud: bool = False


class SessionState(BaseModel):
    session_id: str
    name: str
    created_at: str
    status: Literal["uploaded", "analyzing", "ready", "error"] = "uploaded"
    progress: float = 0.0
    error_message: Optional[str] = None
    model_variant: ModelVariant = "heavy"
    video: VideoMetadata
    detected_side: Side = "left"
    side: Side = "left"
    trim_start: int = 0
    trim_end: int = 0
    smoothing: int = 7
    horizon: HorizonCalibration = Field(default_factory=HorizonCalibration)
    preset: DisciplinePreset = "road_endurance"
    display: DisplaySettings = Field(default_factory=DisplaySettings)
    global_offsets: Dict[str, Point2D] = Field(default_factory=dict)
    keyframes: Dict[str, List[KeyframePin]] = Field(default_factory=dict)
    notes: str = ""


class SessionUpdatePayload(BaseModel):
    name: Optional[str] = None
    side: Optional[Side] = None
    trim_start: Optional[int] = None
    trim_end: Optional[int] = None
    smoothing: Optional[int] = None
    horizon: Optional[HorizonCalibration] = None
    preset: Optional[DisciplinePreset] = None
    display: Optional[DisplaySettings] = None
    global_offsets: Optional[Dict[str, Point2D]] = None
    keyframes: Optional[Dict[str, List[KeyframePin]]] = None
    notes: Optional[str] = None


class ExportVideoRequest(BaseModel):
    speed: float = 1.0
    color_by_fit_zone: bool = False
    show_hud: bool = False
    use_trim: bool = True


class SnapshotRequest(BaseModel):
    frame: int
    color_by_fit_zone: bool = False
    show_hud: bool = False
    label: str = "frame"
