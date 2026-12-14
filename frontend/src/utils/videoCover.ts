

const CAPTURE_TIMEOUT_MS = 20000;
const MAX_WIDTH = 1280;

export interface CaptureOptions {
  source: File | string;
  atSecond?: number;
}

function waitEvent(target: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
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
  video.crossOrigin = 'anonymous';
  video.src = objectUrl || (source as string);

  try {
    await waitEvent(video, 'loadedmetadata', CAPTURE_TIMEOUT_MS);

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const target = duration > 0 ? Math.min(atSecond, duration / 10) : atSecond;
    video.currentTime = target;
    await waitEvent(video, 'seeked', CAPTURE_TIMEOUT_MS);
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
