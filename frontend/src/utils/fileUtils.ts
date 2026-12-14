
import api from '../api/client';

export function formatFileSize(size?: number | null): string {
  if (size === null || size === undefined || Number.isNaN(size)) return '-';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export async function fetchPreviewObjectUrl(fileId: number): Promise<string> {
  const response = await api.get(`/files/${fileId}/preview`, { responseType: 'blob' });
  return URL.createObjectURL(response.data as Blob);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function ensureBlobIsFile(blob: Blob): Promise<Blob> {
  const type = (blob.type || '').toLowerCase();
  if (type.includes('application/json') || type.includes('text/plain')) {
    let detail = '';
    try {
      const text = await blob.text();
      const parsed = JSON.parse(text) as { detail?: unknown };
      if (typeof parsed?.detail === 'string') detail = parsed.detail;
    } catch {
      return blob;
    }
    if (detail) throw new Error(detail);
  }
  return blob;
}

export async function downloadDesignFile(fileId: number, name: string): Promise<void> {
  const response = await api.get(`/files/${fileId}/download`, { responseType: 'blob' });
  downloadBlob(await ensureBlobIsFile(response.data as Blob), name);
}

export function fileExtLabel(ext?: string | null): string {
  return (ext || '').replace(/^\./, '').toUpperCase() || '文件';
}
