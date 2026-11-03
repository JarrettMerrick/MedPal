// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 视频首帧截取（宣传物料封面）。
 *
 * [新增 2026-10-21] 后端部署环境不引入 ffmpeg，无法在服务端解码视频，
 * 因此改由浏览器取首帧：
 *   1. 用 `<video>` 加载视频（本地文件用 objectURL，已上传的用带 ftoken 的直链）；
 *   2. 等元数据就绪后跳到 0.1s（避免纯黑首帧），绘制到 `<canvas>`；
 *   3. 导出 JPEG Blob 交给后端保存为 cover_ 文件。
 *
 * 失败（编解码不支持、跨域、超时）时抛错，由调用方静默降级为格式图标。
 */

/** 截帧超时：视频元数据加载 + seek 通常 < 3s，慢网/大文件留足余量 */
const CAPTURE_TIMEOUT_MS = 20000;
/** 输出封面最大宽度（与后端 COVER_MAX_SIZE 一致，后端还会再压缩一次） */
const MAX_WIDTH = 1280;

export interface CaptureOptions {
  /** 本地 File（上传流程用），或可直接访问的视频 URL */
  source: File | string;
  /** 截取时间点（秒），默认 0.1s */
  atSecond?: number;
}

function waitEvent(target: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    // 先声明回调，再启动超时：cleanup 里引用 timer 时它已完成初始化（避免 TDZ）
    const onOk = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('视频加载失败')); };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('视频截帧超时'));
    }, timeoutMs);
    function cleanup() {
      target.removeEventListener(event, onOk);
      target.removeEventListener('error', onError);
      window.clearTimeout(timer);
    }
    target.addEventListener(event, onOk, { once: true });
    target.addEventListener('error', onError, { once: true });
  });
}

export async function captureVideoFrame(options: CaptureOptions): Promise<Blob> {
  const { source, atSecond = 0.1 } = options;
  const objectUrl = typeof source === 'string' ? '' : URL.createObjectURL(source);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  // 同源直链可正常截帧；显式声明避免部分浏览器因元数据缺失而污染画布
  video.crossOrigin = 'anonymous';
  video.src = objectUrl || (source as string);

  try {
    await waitEvent(video, 'loadedmetadata', CAPTURE_TIMEOUT_MS);

    // 取 0.1s 或时长的 10%（很短的视频避免 seek 越界）
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const target = duration > 0 ? Math.min(atSecond, duration / 10) : atSecond;
    video.currentTime = target;
    await waitEvent(video, 'seeked', CAPTURE_TIMEOUT_MS);
    // 某些浏览器 seeked 后首帧尚未绘制，等一帧更稳
    await new Promise((resolve) => { requestAnimationFrame(() => resolve(null)); });

    const width = video.videoWidth || MAX_WIDTH;
    const height = video.videoHeight || Math.round(MAX_WIDTH * 9 / 16);
    const scale = width > MAX_WIDTH ? MAX_WIDTH / width : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器不支持 canvas');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => { if (blob) resolve(blob); else reject(new Error('封面导出失败')); },
        'image/jpeg',
        0.85,
      );
    });
  } finally {
    video.removeAttribute('src');
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
