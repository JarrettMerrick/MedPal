

import type { RegulationFile } from '../types/regulation';

export function isPdfExt(ext?: string | null): boolean {
  if (!ext) return false;
  const normalized = ext.startsWith('.') ? ext : `.${ext}`;
  return normalized.toLowerCase() === '.pdf';
}

export function pickRegulationPdf(files?: RegulationFile[] | null): RegulationFile | null {
  return (files || []).find((item) => isPdfExt(item.file_ext) && !item.is_deleted) || null;
}
