import { getFileToken } from './tokenStore';

function withFileToken(url: string): string {
  const ftoken = getFileToken();
  if (!ftoken) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}ftoken=${encodeURIComponent(ftoken)}`;
}

export function isImageFile(nameOrPath: string | null | undefined): boolean {
  if (!nameOrPath) return false;
  return /\.(jpe?g|png|webp|gif|bmp|svg)$/i.test(nameOrPath.split('?')[0]);
}

export function toUploadsRelativePath(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.split('?')[0].replace(/^\/?uploads\//, '');
}

export function getThumbnailUrl(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  if (path.toLowerCase().endsWith('.svg')) return null;
  const idx = path.lastIndexOf('/');
  let url: string;
  if (idx === -1) url = `/uploads/thumb_${path}`;
  else {
    const dir = path.substring(0, idx);
    const file = path.substring(idx + 1);
    url = `/uploads/${dir}/thumb_${file}`;
  }
  return withFileToken(url);
}

export function getOriginalUrl(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return withFileToken(`/uploads/${path}`);
}

export function getOriginalPreferredCandidates(path: string | null): string[] {
  if (!path) return [];
  if (path.startsWith('http')) return [path];
  const idx = path.lastIndexOf('/');
  const dir = idx === -1 ? '' : path.substring(0, idx);
  const file = idx === -1 ? path : path.substring(idx + 1);
  const dot = file.lastIndexOf('.');
  const stem = dot === -1 ? file : file.substring(0, dot);
  const origExt = dot === -1 ? '' : file.substring(dot + 1).toLowerCase();
  const base = idx === -1 ? '/uploads/' : `/uploads/${dir}/`;
  const exts = Array.from(new Set([origExt, 'png', 'webp', 'jpg'].filter(Boolean)));
  return exts.map((e) => withFileToken(`${base}orig_${stem}.${e}`));
}

export function compressImageFile(file: File, target = 400 * 1024): Promise<File> {
  const encode = (quality: number): Promise<Blob | null> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new window.Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) { reject(new Error('无法创建画布')); return; }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
        };
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = reader.result as string;
      };
      reader.onerror = () => reject(new Error('图片读取失败'));
      reader.readAsDataURL(file);
    });

  return (async () => {
    const qualities = [0.8, 0.6, 0.45, 0.3];
    let smallest: { blob: Blob; quality: number } | null = null;
    for (const q of qualities) {
      const blob = await encode(q);
      if (!blob) continue;
      if (!smallest || blob.size < smallest.blob.size) smallest = { blob, quality: q };
      if (blob.size <= target) break;
    }
    if (!smallest) throw new Error('图片压缩失败');
    const name = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
    return new File([smallest.blob], name, { type: 'image/jpeg' });
  })();
}
