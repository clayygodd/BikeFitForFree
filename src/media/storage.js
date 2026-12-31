/**
 * Local IndexedDB session storage (100% on-device, zero server required).
 * Stores session state, raw MediaPipe poses, and original video Blob cleanly.
 */
const DB_NAME = "bikefit_studio_db";
const DB_VERSION = 1;
const STORE_SESSIONS = "sessions";
const STORE_VIDEOS = "videos";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: "session_id" });
      }
      if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
        db.createObjectStore(STORE_VIDEOS, { keyPath: "session_id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSessionRecord({ state, poses, videoBlob }) {
  const db = await openDB();
  const stores = videoBlob ? [STORE_SESSIONS, STORE_VIDEOS] : [STORE_SESSIONS];
  const tx = db.transaction(stores, "readwrite");
  tx.objectStore(STORE_SESSIONS).put({
    session_id: state.session_id,
    state,
    poses: poses || [],
  });
  if (videoBlob) {
    tx.objectStore(STORE_VIDEOS).put({
      session_id: state.session_id,
      blob: videoBlob,
    });
  }
  await txPromise(tx);
  db.close();
}

export async function updateSessionState(sessionId, state, poses = null) {
  const db = await openDB();
  const tx = db.transaction([STORE_SESSIONS], "readwrite");
  const store = tx.objectStore(STORE_SESSIONS);
  const existing = await reqPromise(store.get(sessionId));
  store.put({
    session_id: sessionId,
    state,
    poses: poses !== null ? poses : (existing?.poses || []),
  });
  await txPromise(tx);
  db.close();
}

export async function loadSessionRecord(sessionId) {
  const db = await openDB();
  const tx = db.transaction([STORE_SESSIONS, STORE_VIDEOS], "readonly");
  const rec = await reqPromise(tx.objectStore(STORE_SESSIONS).get(sessionId));
  const vid = await reqPromise(tx.objectStore(STORE_VIDEOS).get(sessionId));
  db.close();
  if (!rec) return null;
  return {
    state: rec.state,
    poses: rec.poses || [],
    videoBlob: vid?.blob || null,
  };
}

export async function listSessionRecords() {
  const db = await openDB();
  const tx = db.transaction([STORE_SESSIONS], "readonly");
  const all = await reqPromise(tx.objectStore(STORE_SESSIONS).getAll());
  db.close();
  all.sort((a, b) => (b.state.created_at || "").localeCompare(a.state.created_at || ""));
  return all;
}

export async function deleteSessionRecord(sessionId) {
  const db = await openDB();
  const tx = db.transaction([STORE_SESSIONS, STORE_VIDEOS], "readwrite");
  tx.objectStore(STORE_SESSIONS).delete(sessionId);
  tx.objectStore(STORE_VIDEOS).delete(sessionId);
  await txPromise(tx);
  db.close();
}
