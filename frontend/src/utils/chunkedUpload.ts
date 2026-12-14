

import {
  completeTaskAttachmentUpload, getTaskAttachmentUploadStatus, initTaskAttachmentUpload,
  uploadTaskAttachmentChunk,
} from '../api/tasks';

const MAX_RETRY = 4;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const LS_PREFIX = 'medpal_task_upload_';

export interface ChunkedUploadResult {
  id: number;
  file_name: string;
  file_path: string;
  purpose?: string;
}

export interface ChunkedUploadOptions {
  taskId: number;
  file: File;
  purpose: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

interface ResumeRecord {
  uploadId: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  savedAt: number;
}

const recordKey = (taskId: number, purpose: string, file: File) =>
  `${LS_PREFIX}${taskId}_${purpose}_${file.name}_${file.size}_${file.lastModified}`;

function readRecord(key: string): ResumeRecord | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeRecord;
    if (!parsed.uploadId || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeRecord(key: string, record: ResumeRecord): void {
  try {
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
  }
}

function clearRecord(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadChunkWithRetry(
  taskId: number,
  uploadId: string,
  index: number,
  chunk: Blob,
  onLoaded: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw new Error('上传已取消');
    try {
      await uploadTaskAttachmentChunk(taskId, uploadId, index, chunk, (loaded) => {
        onLoaded(loaded);
      });
      return;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (attempt >= MAX_RETRY) throw err;
      await sleep(800 * 2 ** attempt);
    }
  }
}

export async function uploadTaskAttachmentChunked(
  options: ChunkedUploadOptions,
): Promise<ChunkedUploadResult> {
  const { taskId, file, purpose, onProgress, signal } = options;
  const key = recordKey(taskId, purpose, file);
  const report = (percent: number) => { onProgress?.(percent); };

  const session = await (async () => {
    const saved = readRecord(key);
    if (saved) {
      try {
        const status = await getTaskAttachmentUploadStatus(taskId, saved.uploadId);
        if (status.status === 'active') {
          return { uploadId: status.upload_id, chunkSize: status.chunk_size,
                   totalChunks: status.total_chunks,
                   received: new Set(status.received_chunks) };
        }
      } catch {
      }
      clearRecord(key);
    }
    const init = await initTaskAttachmentUpload(taskId, file.name, file.size, purpose);
    writeRecord(key, {
      uploadId: init.upload_id, fileName: file.name,
      fileSize: file.size, lastModified: file.lastModified, savedAt: Date.now(),
    });
    return { uploadId: init.upload_id, chunkSize: init.chunk_size,
             totalChunks: init.total_chunks, received: new Set(init.received_chunks) };
  })();

  const { uploadId, chunkSize, totalChunks } = session;
  const received: Set<number> = session.received;

  const uploadedBytes = () =>
    Array.from(received).reduce((sum, i) => {
      const start = i * chunkSize;
      return sum + Math.min(chunkSize, file.size - start);
    }, 0);

  report(Math.round((uploadedBytes() / file.size) * 100));

  for (let index = 0; index < totalChunks; index += 1) {
    if (received.has(index)) continue;
    const start = index * chunkSize;
    const end = Math.min(start + chunkSize, file.size);
    const chunk = file.slice(start, end);
    const baseBytes = uploadedBytes();
    await uploadChunkWithRetry(
      taskId, uploadId, index, chunk,
      (loaded) => {
        const percent = Math.min(99, Math.round(((baseBytes + loaded) / file.size) * 100));
        report(percent);
      },
      signal,
    );
    received.add(index);
    report(Math.min(99, Math.round((uploadedBytes() / file.size) * 100)));
  }

  const result = await completeTaskAttachmentUpload(taskId, uploadId);
  clearRecord(key);
  report(100);
  return result;
}

export function clearTaskUploadRecords(taskId: number): void {
  try {
    const prefix = `${LS_PREFIX}${taskId}_`;
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
  }
}
