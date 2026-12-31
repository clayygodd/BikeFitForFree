export async function fetchPresets() {
  const r = await fetch("/api/presets");
  if (!r.ok) throw new Error("Failed to load presets");
  return (await r.json()).presets;
}

export async function listSessions() {
  const r = await fetch("/api/sessions");
  if (!r.ok) throw new Error("Failed to list sessions");
  return (await r.json()).sessions;
}

export async function uploadSession(file, modelVariant = "heavy", onUploadProgress = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/sessions");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onUploadProgress) {
        onUploadProgress(e.loaded / e.total);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText).session);
      } else {
        try {
          const err = JSON.parse(xhr.responseText);
          reject(new Error(err.detail || "Upload failed"));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      }
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));

    const form = new FormData();
    form.append("file", file);
    form.append("model_variant", modelVariant);
    xhr.send(form);
  });
}

export async function getSessionStatus(sessionId) {
  const r = await fetch(`/api/sessions/${sessionId}/status`);
  if (!r.ok) throw new Error("Failed to get session status");
  return r.json();
}

export async function getSession(sessionId) {
  const r = await fetch(`/api/sessions/${sessionId}`);
  if (!r.ok) throw new Error("Failed to load session");
  return r.json();
}

export async function updateSession(sessionId, patch) {
  const r = await fetch(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error("Failed to save changes");
  return r.json();
}

export async function reanalyzeSession(sessionId, modelVariant) {
  const r = await fetch(`/api/sessions/${sessionId}/reanalyze?model_variant=${encodeURIComponent(modelVariant)}`, {
    method: "POST",
  });
  if (!r.ok) throw new Error("Failed to start re-analysis");
  return r.json();
}

export async function deleteSession(sessionId) {
  const r = await fetch(`/api/sessions/${sessionId}`, { method: "DELETE" });
  if (!r.ok) throw new Error("Failed to delete session");
  return r.json();
}

export async function startExportVideo(sessionId, opts) {
  const r = await fetch(`/api/sessions/${sessionId}/export/video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  if (!r.ok) throw new Error("Failed to start video export");
  return r.json();
}

export async function getExportStatus(jobId) {
  const r = await fetch(`/api/exports/${jobId}/status`);
  if (!r.ok) throw new Error("Failed to check export status");
  return r.json();
}

export async function downloadSnapshot(sessionId, payload) {
  const r = await fetch(`/api/sessions/${sessionId}/export/snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error("Failed to export snapshot");
  const blob = await r.blob();
  const disp = r.headers.get("content-disposition") || "";
  const match = disp.match(/filename="?([^"]+)"?/);
  const filename = match ? match[1] : `bikefit_${payload.label}.png`;
  triggerBlobDownload(blob, filename);
}

export async function compareSessions(a, b) {
  const r = await fetch(`/api/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.detail || "Comparison failed");
  }
  return r.json();
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
