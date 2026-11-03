// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 分块下载 + 断点续传（宣传物料等大文件）。
 *
 * [新增 2026-10-21] 背景：原先 `axios.get(url, { responseType: 'blob' })` 一次性把
 * 整个文件读进内存，带宽小时极易中途断开，且**只能从头重下**（500MB 视频重下代价极大）。
 *
 * 方案：
 * 1. 先取下载元信息（大小 + 强 ETag），确定文件未被替换；
 * 2. 按 4MB 分块发 `Range` 请求（后端 Starlette FileResponse 原生支持 206）；
 * 3. 每块落 **IndexedDB**（不是内存）：即使刷新页面/关闭浏览器，
 *    下次点击下载仍从已完成的字节处继续；
 * 4. 单块失败自动重试（指数退避），重试仍从该块起点继续，不会丢前面的进度；
 * 5. 全部完成后按顺序拼成 Blob 交给浏览器保存，并清理 IndexedDB。
 *
 * 局限：最终仍以 Blob 形式交给浏览器（约等于文件大小的内存占用）。
 * 若要完全避免内存峰值，需使用 File System Access API（仅 Chromium 支持），
 * 本项目为保证兼容性暂不采用。
 */
import api from '../api/client';

const DB_NAME = 'medpal-downloads';
const DB_VERSION = 1;
const STORE_NAME = 'chunks';
const INDEX_FILE_KEY = 'fileKey';

/** 分块大小：小带宽下断线最多重下 4MB；块太大则续传粒度粗、重试代价高 */
const CHUNK_SIZE = 4 * 1024 * 1024;
/** 单块最大重试次数（指数退避 0.8s → 1.6s → 3.2s …，上限 15s） */
const MAX_RETRY = 6;

interface ChunkRecord {
  /** 主键：fileKey|etag|start */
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
  /** 字节/秒（0.5s 采样窗口平滑） */
  speed: number;
  /** 本次下载开始时已有多少字节（>0 表示发生了续传） */
  resumedFrom: number;
}

export interface ResumableDownloadOptions {
  /** 下载地址（相对 /api，例如 /promo-materials/12/download） */
  url: string;
  /** 元信息地址（返回 size / etag / filename） */
  metaUrl: string;
  /** 续传缓存键（同一文件需稳定，如 promo-12） */
  fileKey: string;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

// ==================== IndexedDB ====================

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

/** 清空某个文件的全部缓存块（完成下载或文件已变更时调用） */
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

// ==================== 下载 ====================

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

/**
 * 取一个字节区间的数据（失败自动重试）。
 * 若服务端不支持 Range（返回 200 + 整份文件），调用方据 `size === total` 识别。
 */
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
        // 大文件不设超时：超时会直接中断本块，而慢速网络恰恰需要更久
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

/**
 * 分块下载并返回完整 Blob；断线/重试/刷新页面后再次调用会**自动续传**。
 */
export async function resumableDownload(
  options: ResumableDownloadOptions,
): Promise<{ blob: Blob; meta: DownloadMeta }> {
  const { url, metaUrl, fileKey, onProgress, signal } = options;
  const meta = await fetchDownloadMeta(metaUrl);
  const total = meta.size;

  // 文件被替换（ETag 变化）时，旧的缓存块全部作废，避免拼出损坏文件
  const cached = await listChunks(fileKey);
  if (cached.some((chunk) => chunk.etag !== meta.etag)) {
    await clearDownloadCache(fileKey);
  }

  // 计算「从 0 开始连续」的已完成字节数（只认连续块，防止中间缺块拼接错误）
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

    // 服务端未按 Range 返回（整份文件）：直接用它，不再分块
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
