from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import List, Optional

from backend.models import RawFramePose, SessionState

ROOT_DIR = Path(__file__).resolve().parent.parent
SESSIONS_DIR = ROOT_DIR / "sessions"


class SessionStorage:
    """Manages local JSON + video storage under sessions/<session_id>/."""

    def __init__(self, base_dir: Optional[Path] = None) -> None:
        self.base_dir = base_dir or SESSIONS_DIR
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def session_dir(self, session_id: str) -> Path:
        safe = "".join(ch for ch in session_id if ch.isalnum() or ch in ("-", "_"))
        if not safe or safe != session_id:
            raise ValueError(f"Invalid session_id: {session_id}")
        return self.base_dir / safe

    def state_path(self, session_id: str) -> Path:
        return self.session_dir(session_id) / "state.json"

    def pose_path(self, session_id: str) -> Path:
        return self.session_dir(session_id) / "pose.json"

    def video_path(self, session_id: str) -> Path:
        return self.session_dir(session_id) / "normalized.mp4"

    def exports_dir(self, session_id: str) -> Path:
        d = self.session_dir(session_id) / "exports"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def exists(self, session_id: str) -> bool:
        try:
            return self.state_path(session_id).exists()
        except ValueError:
            return False

    def save_state(self, state: SessionState) -> None:
        d = self.session_dir(state.session_id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path(state.session_id).with_suffix(".json.tmp")
        tmp.write_text(state.model_dump_json(indent=2), encoding="utf-8")
        tmp.replace(self.state_path(state.session_id))

    def load_state(self, session_id: str) -> SessionState:
        p = self.state_path(session_id)
        if not p.exists():
            raise FileNotFoundError(f"Session not found: {session_id}")
        return SessionState.model_validate_json(p.read_text(encoding="utf-8"))

    def save_poses(self, session_id: str, poses: List[RawFramePose]) -> None:
        d = self.session_dir(session_id)
        d.mkdir(parents=True, exist_ok=True)
        payload = [fp.model_dump() for fp in poses]
        tmp = self.pose_path(session_id).with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        tmp.replace(self.pose_path(session_id))

    def load_poses(self, session_id: str) -> List[RawFramePose]:
        p = self.pose_path(session_id)
        if not p.exists():
            return []
        data = json.loads(p.read_text(encoding="utf-8"))
        return [RawFramePose.model_validate(item) for item in data]

    def list_states(self) -> List[SessionState]:
        states: List[SessionState] = []
        if not self.base_dir.exists():
            return states
        for entry in self.base_dir.iterdir():
            if not entry.is_dir():
                continue
            sp = entry / "state.json"
            if sp.exists():
                try:
                    states.append(SessionState.model_validate_json(sp.read_text(encoding="utf-8")))
                except Exception:
                    continue
        states.sort(key=lambda s: s.created_at, reverse=True)
        return states

    def delete_session(self, session_id: str) -> None:
        d = self.session_dir(session_id)
        if d.exists():
            shutil.rmtree(d)
