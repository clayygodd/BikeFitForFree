from __future__ import annotations

import csv
import io
import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from backend.analytics import FIT_PRESETS, compute_session_analytics
from backend.models import (
    ExportVideoRequest,
    ModelVariant,
    SessionState,
    SessionUpdatePayload,
    SnapshotRequest,
)
from backend.pose_tracker import analyze_video_poses, normalize_video_for_analysis
from backend.renderer import export_annotated_video, export_snapshot_png
from backend.smoothing import build_processed_tracks, detect_facing_side
from backend.storage import SessionStorage

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"

# In-memory progress tracking for background analysis & video export jobs
_ANALYSIS_MESSAGES: Dict[str, str] = {}
_EXPORT_JOBS: Dict[str, Dict[str, Any]] = {}


def _serialize_tracks(tracks: Dict[str, Any]) -> Dict[str, List[List[float]]]:
    return {
        joint: [[round(float(x), 5), round(float(y), 5)] for x, y in arr]
        for joint, arr in tracks.items()
    }


def _compute_bundle(storage: SessionStorage, state: SessionState) -> Dict[str, Any]:
    """Compute smoothed base tracks, user-corrected tracks, and full pedal-stroke analytics."""
    poses = storage.load_poses(state.session_id)
    if not poses:
        return {
            "state": state.model_dump(),
            "base_tracks": {},
            "tracks": {},
            "analytics": None,
        }

    base_tracks, corrected_tracks = build_processed_tracks(
        frames=poses,
        side=state.side,
        smoothing=state.smoothing,
        fps=state.video.fps,
        global_offsets=state.global_offsets,
        keyframes=state.keyframes,
    )
    analytics = compute_session_analytics(
        corrected_tracks=corrected_tracks,
        width=state.video.width,
        height=state.video.height,
        fps=state.video.fps,
        side=state.side,
        horizon_deg=state.horizon.angle_deg,
        trim_start=state.trim_start,
        trim_end=state.trim_end,
        preset=state.preset,
    )
    return {
        "state": state.model_dump(),
        "base_tracks": _serialize_tracks(base_tracks),
        "tracks": _serialize_tracks(corrected_tracks),
        "analytics": analytics,
    }


def create_app(storage: Optional[SessionStorage] = None) -> FastAPI:
    app = FastAPI(title="BikeFit Studio", version="0.1.0")
    store = storage or SessionStorage()

    def _run_analysis_worker(session_id: str, variant: ModelVariant) -> None:
        try:
            state = store.load_state(session_id)
            state.status = "analyzing"
            state.progress = 0.01
            state.error_message = None
            state.model_variant = variant
            store.save_state(state)
            _ANALYSIS_MESSAGES[session_id] = "Preparing pose landmarker..."

            def on_prog(pct: float, msg: str) -> None:
                _ANALYSIS_MESSAGES[session_id] = msg
                try:
                    st = store.load_state(session_id)
                    st.progress = round(pct, 3)
                    store.save_state(st)
                except Exception:
                    pass

            poses = analyze_video_poses(
                video_path=store.video_path(session_id),
                variant=variant,
                on_progress=on_prog,
            )
            store.save_poses(session_id, poses)

            detected_side = detect_facing_side(poses)
            st = store.load_state(session_id)
            st.detected_side = detected_side
            st.side = detected_side
            st.status = "ready"
            st.progress = 1.0
            if st.trim_end <= 0 or st.trim_end >= len(poses):
                st.trim_end = max(0, len(poses) - 1)
            store.save_state(st)
            _ANALYSIS_MESSAGES[session_id] = "Analysis complete."
        except Exception as exc:
            _ANALYSIS_MESSAGES[session_id] = f"Error: {exc}"
            try:
                st = store.load_state(session_id)
                st.status = "error"
                st.error_message = str(exc)
                store.save_state(st)
            except Exception:
                pass

    @app.get("/api/presets")
    def get_presets() -> Dict[str, Any]:
        return {"presets": FIT_PRESETS}

    @app.get("/api/sessions")
    def list_sessions() -> Dict[str, Any]:
        items: List[Dict[str, Any]] = []
        for st in store.list_states():
            headline = None
            if st.status == "ready":
                try:
                    poses = store.load_poses(st.session_id)
                    if poses:
                        _, corrected = build_processed_tracks(
                            poses,
                            st.side,
                            st.smoothing,
                            st.video.fps,
                            st.global_offsets,
                            st.keyframes,
                        )
                        an = compute_session_analytics(
                            corrected,
                            st.video.width,
                            st.video.height,
                            st.video.fps,
                            st.side,
                            st.horizon.angle_deg,
                            st.trim_start,
                            st.trim_end,
                            st.preset,
                        )
                        headline = {
                            "bdc_knee": an["summary"]["bdc_knee"]["mean"],
                            "tdc_hip": an["summary"]["tdc_hip"]["mean"],
                            "torso": an["summary"]["torso"]["mean"],
                            "shoulder": an["summary"]["shoulder"]["mean"],
                            "bdc_foot": an["summary"]["bdc_foot"]["mean"],
                            "cadence_rpm": an["cadence_rpm"],
                            "stroke_count": an["stroke_count"],
                        }
                except Exception:
                    headline = None
            items.append({**st.model_dump(), "headline": headline})
        return {"sessions": items}

    @app.post("/api/sessions")
    async def create_session(
        file: UploadFile = File(...),
        name: Optional[str] = Form(None),
        model_variant: ModelVariant = Form("heavy"),
    ) -> Dict[str, Any]:
        if not file.filename:
            raise HTTPException(status_code=400, detail="Missing uploaded filename.")

        session_id = uuid.uuid4().hex[:10]
        sdir = store.session_dir(session_id)
        sdir.mkdir(parents=True, exist_ok=True)

        suffix = Path(file.filename).suffix or ".mp4"
        raw_path = sdir / f"raw{suffix}"
        with raw_path.open("wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out_f.write(chunk)

        try:
            meta = normalize_video_for_analysis(
                input_path=raw_path,
                output_path=store.video_path(session_id),
                original_filename=file.filename,
            )
        except Exception as exc:
            store.delete_session(session_id)
            raise HTTPException(status_code=400, detail=f"Could not process video: {exc}") from exc

        # Remove raw upload once normalized CFR H.264 is ready to save disk space
        try:
            raw_path.unlink(missing_ok=True)
        except OSError:
            pass

        clean_name = (name or Path(file.filename).stem).strip() or f"Session {session_id}"
        state = SessionState(
            session_id=session_id,
            name=clean_name,
            created_at=datetime.now(timezone.utc).isoformat(),
            status="analyzing",
            progress=0.01,
            model_variant=model_variant,
            video=meta,
            trim_start=0,
            trim_end=max(0, meta.frame_count - 1),
        )
        store.save_state(state)

        t = threading.Thread(
            target=_run_analysis_worker,
            args=(session_id, model_variant),
            daemon=True,
        )
        t.start()

        return {"session": state.model_dump()}

    @app.get("/api/sessions/{session_id}/status")
    def get_session_status(session_id: str) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        return {
            "session_id": st.session_id,
            "status": st.status,
            "progress": st.progress,
            "message": _ANALYSIS_MESSAGES.get(session_id, ""),
            "error_message": st.error_message,
        }

    @app.get("/api/sessions/{session_id}")
    def get_session(session_id: str) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        return _compute_bundle(store, st)

    @app.patch("/api/sessions/{session_id}")
    def update_session(session_id: str, payload: SessionUpdatePayload) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        for field in payload.model_fields_set:
            val = getattr(payload, field)
            if val is not None:
                setattr(st, field, val)
        # Clamp trim bounds safely
        max_f = max(0, st.video.frame_count - 1)
        st.trim_start = max(0, min(max_f, st.trim_start))
        st.trim_end = max(st.trim_start, min(max_f, st.trim_end))
        st.smoothing = max(0, min(25, st.smoothing))
        store.save_state(st)
        return _compute_bundle(store, st)

    @app.post("/api/sessions/{session_id}/reanalyze")
    def reanalyze_session(
        session_id: str,
        model_variant: ModelVariant = Query("heavy"),
    ) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        st.status = "analyzing"
        st.progress = 0.01
        st.model_variant = model_variant
        store.save_state(st)
        t = threading.Thread(
            target=_run_analysis_worker,
            args=(session_id, model_variant),
            daemon=True,
        )
        t.start()
        return {"session": st.model_dump()}

    @app.delete("/api/sessions/{session_id}")
    def delete_session(session_id: str) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        store.delete_session(session_id)
        return {"deleted": session_id}

    @app.get("/api/sessions/{session_id}/video")
    def serve_video(session_id: str) -> FileResponse:
        vp = store.video_path(session_id)
        if not vp.exists():
            raise HTTPException(status_code=404, detail="Video not found.")
        return FileResponse(path=vp, media_type="video/mp4", filename=f"{session_id}.mp4")

    @app.post("/api/sessions/{session_id}/export/video")
    def start_export_video(session_id: str, req: ExportVideoRequest) -> Dict[str, Any]:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        if st.status != "ready":
            raise HTTPException(status_code=400, detail="Session analysis is not complete yet.")

        job_id = uuid.uuid4().hex[:10]
        speed_tag = str(req.speed).replace(".", "_")
        safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in st.name)[:40] or session_id
        out_file = store.exports_dir(session_id) / f"{safe_name}_bikefit_{speed_tag}x_{job_id}.mp4"

        _EXPORT_JOBS[job_id] = {
            "job_id": job_id,
            "session_id": session_id,
            "status": "running",
            "progress": 0.0,
            "file": str(out_file),
            "filename": out_file.name,
            "error": None,
        }

        def _worker() -> None:
            try:
                poses = store.load_poses(session_id)
                _, corrected = build_processed_tracks(
                    poses,
                    st.side,
                    st.smoothing,
                    st.video.fps,
                    st.global_offsets,
                    st.keyframes,
                )
                an = compute_session_analytics(
                    corrected,
                    st.video.width,
                    st.video.height,
                    st.video.fps,
                    st.side,
                    st.horizon.angle_deg,
                    st.trim_start,
                    st.trim_end,
                    st.preset,
                )
                t0 = st.trim_start if req.use_trim else 0
                t1 = st.trim_end if req.use_trim else max(0, len(poses) - 1)

                export_annotated_video(
                    video_path=store.video_path(session_id),
                    output_path=out_file,
                    corrected_tracks=corrected,
                    side=st.side,
                    horizon_deg=st.horizon.angle_deg,
                    display=st.display,
                    preset=st.preset,
                    trim_start=t0,
                    trim_end=t1,
                    speed=req.speed,
                    color_by_fit_zone=req.color_by_fit_zone,
                    show_hud=req.show_hud,
                    bdc_frames=set(an["bdc_frames"]),
                    tdc_frames=set(an["tdc_frames"]),
                    on_progress=lambda p: _EXPORT_JOBS[job_id].update({"progress": round(p, 3)}),
                )
                _EXPORT_JOBS[job_id]["status"] = "done"
                _EXPORT_JOBS[job_id]["progress"] = 1.0
            except Exception as exc:
                _EXPORT_JOBS[job_id]["status"] = "error"
                _EXPORT_JOBS[job_id]["error"] = str(exc)

        threading.Thread(target=_worker, daemon=True).start()
        return {"job_id": job_id}

    @app.get("/api/exports/{job_id}/status")
    def export_status(job_id: str) -> Dict[str, Any]:
        job = _EXPORT_JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Export job not found.")
        return {
            "job_id": job["job_id"],
            "status": job["status"],
            "progress": job["progress"],
            "filename": job["filename"],
            "error": job["error"],
        }

    @app.get("/api/exports/{job_id}/download")
    def download_export(job_id: str) -> FileResponse:
        job = _EXPORT_JOBS.get(job_id)
        if not job or job["status"] != "done":
            raise HTTPException(status_code=404, detail="Export file is not ready.")
        p = Path(job["file"])
        if not p.exists():
            raise HTTPException(status_code=404, detail="Export file missing on disk.")
        return FileResponse(path=p, media_type="video/mp4", filename=job["filename"])

    @app.post("/api/sessions/{session_id}/export/snapshot")
    def create_snapshot(session_id: str, req: SnapshotRequest) -> FileResponse:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        poses = store.load_poses(session_id)
        if not poses:
            raise HTTPException(status_code=400, detail="No pose data available.")
        _, corrected = build_processed_tracks(
            poses, st.side, st.smoothing, st.video.fps, st.global_offsets, st.keyframes
        )
        an = compute_session_analytics(
            corrected,
            st.video.width,
            st.video.height,
            st.video.fps,
            st.side,
            st.horizon.angle_deg,
            st.trim_start,
            st.trim_end,
            st.preset,
        )
        badge = None
        if any(abs(req.frame - b) <= 1 for b in an["bdc_frames"]):
            badge = "BDC"
        elif any(abs(req.frame - t) <= 1 for t in an["tdc_frames"]):
            badge = "TDC"

        safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in st.name)[:40] or session_id
        safe_lbl = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in req.label)[:20] or "frame"
        out_png = store.exports_dir(session_id) / f"{safe_name}_{safe_lbl}_f{req.frame}.png"
        export_snapshot_png(
            video_path=store.video_path(session_id),
            output_path=out_png,
            frame_idx=req.frame,
            corrected_tracks=corrected,
            side=st.side,
            horizon_deg=st.horizon.angle_deg,
            display=st.display,
            preset=st.preset,
            color_by_fit_zone=req.color_by_fit_zone,
            show_hud=req.show_hud,
            phase_badge=badge,
        )
        return FileResponse(path=out_png, media_type="image/png", filename=out_png.name)

    @app.get("/api/sessions/{session_id}/export/csv")
    def export_csv(session_id: str) -> StreamingResponse:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        bundle = _compute_bundle(store, st)
        an = bundle["analytics"]
        if not an:
            raise HTTPException(status_code=400, detail="No analytics data available.")

        bdc_set = set(an["bdc_frames"])
        tdc_set = set(an["tdc_frames"])
        buf = io.StringIO()
        cols = [
            "frame",
            "timestamp",
            "phase",
            "shoulder",
            "torso",
            "hip",
            "knee",
            "knee_flexion",
            "foot",
            "elbow",
            "ankle",
        ]
        writer = csv.DictWriter(buf, fieldnames=cols)
        writer.writeheader()
        for row in an["frames"]:
            f = row["frame"]
            if f < st.trim_start or f > st.trim_end:
                continue
            phase = "BDC" if f in bdc_set else ("TDC" if f in tdc_set else "")
            writer.writerow({**{k: row.get(k) for k in cols if k != "phase"}, "phase": phase})

        safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in st.name)[:40] or session_id
        return StreamingResponse(
            iter([buf.getvalue()]),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}_angles.csv"'},
        )

    @app.get("/api/sessions/{session_id}/export/json")
    def export_json(session_id: str) -> JSONResponse:
        if not store.exists(session_id):
            raise HTTPException(status_code=404, detail="Session not found.")
        st = store.load_state(session_id)
        bundle = _compute_bundle(store, st)
        safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in st.name)[:40] or session_id
        return JSONResponse(
            content={
                "session": bundle["state"],
                "analytics": bundle["analytics"],
            },
            headers={"Content-Disposition": f'attachment; filename="{safe_name}_report.json"'},
        )

    @app.get("/api/compare")
    def compare_sessions(a: str = Query(...), b: str = Query(...)) -> Dict[str, Any]:
        if not store.exists(a) or not store.exists(b):
            raise HTTPException(status_code=404, detail="One or both sessions not found.")
        ba = _compute_bundle(store, store.load_state(a))
        bb = _compute_bundle(store, store.load_state(b))
        if not ba["analytics"] or not bb["analytics"]:
            raise HTTPException(status_code=400, detail="Both sessions must be analyzed first.")

        metrics = [
            ("bdc_knee", "BDC Knee (Ext)", "°"),
            ("bdc_knee_flexion", "BDC Knee (Flex)", "°"),
            ("tdc_hip", "TDC Hip (Closed)", "°"),
            ("bdc_hip", "BDC Hip (Open)", "°"),
            ("torso", "Torso Angle", "°"),
            ("shoulder", "Shoulder Angle", "°"),
            ("elbow", "Elbow Angle", "°"),
            ("bdc_foot", "BDC Foot Pitch", "°"),
            ("bdc_ankle", "BDC Ankle Angle", "°"),
        ]
        rows = []
        sa = ba["analytics"]["summary"]
        sb = bb["analytics"]["summary"]
        for key, label, unit in metrics:
            va = sa.get(key, {}).get("mean")
            vb = sb.get(key, {}).get("mean")
            delta = round(vb - va, 1) if (va is not None and vb is not None) else None
            rows.append(
                {
                    "key": key,
                    "label": label,
                    "unit": unit,
                    "before": va,
                    "after": vb,
                    "delta": delta,
                }
            )
        return {
            "before": {"session_id": a, "name": ba["state"]["name"], "cadence_rpm": ba["analytics"]["cadence_rpm"]},
            "after": {"session_id": b, "name": bb["state"]["name"], "cadence_rpm": bb["analytics"]["cadence_rpm"]},
            "rows": rows,
        }

    # Serve static frontend
    if FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

        @app.get("/")
        def serve_index() -> FileResponse:
            return FileResponse(FRONTEND_DIR / "index.html")

    return app


app = create_app()
