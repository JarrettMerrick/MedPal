// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求附件：分片上传 + 断点续传 + 进度回调
 *
 * [新增 2026-11-04] 背景：任务附件（设计源文件 / 视频 / 大 PDF）此前走一次性直传，
 * 网络抖动即整包重传，且界面上只有一个 loading，用户不知道传到哪一步。
 *
 * 方案：
 *   - 按 2MB 分片顺序上传，单片失败指数退避重试（最多 4 次）；
 *   - 上传会话（upload_id + 已收分片）落 localStorage，页面刷新 / 断网后可续传；
 *   - 续传前先向服务端确认会话仍有效，避免用过期 upload_id 空转；
 *   - 进度 = 已完成分片字节 + 当前分片已上传字节，回调给 UI 渲染进度条。
 *
 * 设计取舍：
 *   - 顺序上传而非并发：医院内网带宽有限，并发分片反而拉长总时长且更容易触发网关限流；
 *   - 会话按「任务 + 用途 + 文件名 + 大小 + 修改时间」隔离，同名不同版本不会互相覆盖断点。
 */

import {
  completeTaskAttachmentUpload, getTaskAttachmentUploadStatus, initTaskAttachmentUpload,
  uploadTaskAttachmentChunk,
} from '../api/tasks';

/** 单片重试次数上限 */
const MAX_RETRY = 4;
/** 断点记录有效期：7 天 */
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
  /** 进度回调（0~100），用于渲染进度条 */
  onProgress?: (percent: number) => void;
  /** 取消信号 */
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
    // 存储不可用（隐私模式 / 配额满）时降级为「不支持续传」，不影响正常上传
  }
}

function clearRecord(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 同 writeRecord：清理失败不阻断主流程
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 单分片上传（带指数退避重试） */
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
      // 0.8s → 1.6s → 3.2s → 6.4s
      await sleep(800 * 2 ** attempt);
    }
  }
}

/**
 * 上传单个任务附件（自动分片、断点续传、进度回调）。
 */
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
        // 会话过期 / 服务端已清理：走全新上传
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

/** 清理指定任务的残留断点记录（可选，用于「全部重新上传」场景） */
export function clearTaskUploadRecords(taskId: number): void {
  try {
    const prefix = `${LS_PREFIX}${taskId}_`;
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    // 忽略清理失败
  }
}
