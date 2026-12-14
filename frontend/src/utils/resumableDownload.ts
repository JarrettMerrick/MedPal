
import api from '../api/client';

const DB_NAME = 'medpal-downloads';
const DB_VERSION = 1;
const STORE_NAME = 'chunks';
const INDEX_FILE_KEY = 'fileKey';

const CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_RETRY = 6;

interface ChunkRecord {
  id: string;
  fileKey: string;
  etag: string;
  start: number;
  end: number;
  blob: Blob;
}

export interface DownloadMeta {
  id: number;
  filename: string;
  size: number;
  etag: string;
}

export interface DownloadProgress {
  received: number;
  total: number;
  percent: number;
  speed: number;
  resumedFrom: number;
}

export interface ResumableDownloadOptions {
  url: string;
  metaUrl: string;
  fileKey: string;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}


function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex(INDEX_FILE_KEY, 'fileKey', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function listChunks(fileKey: string): Promise<ChunkRecord[]> {
  const db = await openDb();
  try {
    return await new Promise<ChunkRecord[]>((resolve, reject) => {
      const index = db.transaction(STORE_NAME, 'readonly')
        .objectStore(STORE_NAME).index(INDEX_FILE_KEY);
      const request = index.getAll(fileKey);
      request.onsuccess = () => resolve((request.result || []) as ChunkRecord[]);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function putChunk(record: ChunkRecord): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readwrite')
        .objectStore(STORE_NAME).put(record);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function clearDownloadCache(fileKey: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const index = tx.objectStore(STORE_NAME).index(INDEX_FILE_KEY);
      const cursorRequest = index.openCursor(fileKey);
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}


function isCanceled(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'ERR_CANCELED' || code === 'ECONNABORTED_CANCELED';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export async function fetchDownloadMeta(metaUrl: string): Promise<DownloadMeta> {
  const response = await api.get<DownloadMeta>(metaUrl);
  return response.data;
}

async function fetchRange(
  url: string,
  start: number,
  end: number,
  signal: AbortSignal | undefined,
  onLoaded: (loadedInChunk: number) => void,
): Promise<Blob> {
  let attempt = 0;
  for (;;) {
    try {
      const response = await api.get(url, {
        responseType: 'blob',
        timeout: 0,
        signal,
        headers: { Range: `bytes=${start}-${end}` },
        onDownloadProgress: (event) => {
          if (event.loaded) onLoaded(event.loaded);
        },
      });
      return response.data as Blob;
    } catch (error) {
      if (signal?.aborted || isCanceled(error)) throw error;
      attempt += 1;
      if (attempt > MAX_RETRY) throw error;
      await sleep(Math.min(15000, 800 * 2 ** (attempt - 1)));
    }
  }
}

export async function resumableDownload(
  options: ResumableDownloadOptions,
): Promise<{ blob: Blob; meta: DownloadMeta }> {
  const { url, metaUrl, fileKey, onProgress, signal } = options;
  const meta = await fetchDownloadMeta(metaUrl);
  const total = meta.size;

  const cached = await listChunks(fileKey);
  if (cached.some((chunk) => chunk.etag !== meta.etag)) {
    await clearDownloadCache(fileKey);
  }

  const usable = cached
    .filter((chunk) => chunk.etag === meta.etag)
    .sort((a, b) => a.start - b.start);
  let received = 0;
  for (const chunk of usable) {
    if (chunk.start !== received) break;
    received = chunk.end + 1;
  }
  const resumedFrom = received;

  let speed = 0;
  let lastTime = Date.now();
  let lastBytes = received;
  const emit = (bytes: number) => {
    const now = Date.now();
    const elapsed = (now - lastTime) / 1000;
    if (elapsed >= 0.5) {
      const delta = bytes - lastBytes;
      if (delta >= 0) speed = delta / elapsed;
      lastBytes = bytes;
      lastTime = now;
    }
    onProgress?.({
      received: bytes,
      total,
      percent: total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0,
      speed,
      resumedFrom,
    });
  };
  emit(received);

  if (total <= 0) {
    const response = await api.get(url, { responseType: 'blob', timeout: 0, signal });
    return { blob: response.data as Blob, meta };
  }

  while (received < total) {
    const start = received;
    const end = Math.min(start + CHUNK_SIZE - 1, total - 1);
    const blob = await fetchRange(url, start, end, signal, (loadedInChunk) => {
      emit(Math.min(start + loadedInChunk, total));
    });

    if (blob.size >= total) {
      await clearDownloadCache(fileKey);
      emit(total);
      return { blob, meta };
    }

    await putChunk({
      id: `${fileKey}|${meta.etag}|${start}`,
      fileKey,
      etag: meta.etag,
      start,
      end,
      blob,
    });
    received = end + 1;
    emit(received);
  }

  const parts = (await listChunks(fileKey))
    .filter((chunk) => chunk.etag === meta.etag)
    .sort((a, b) => a.start - b.start)
    .map((chunk) => chunk.blob);
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  await clearDownloadCache(fileKey);
  return { blob, meta };
}
