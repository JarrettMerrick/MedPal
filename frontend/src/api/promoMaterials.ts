
import api, { uploadApi } from './client';
import { downloadBlob, ensureBlobIsFile } from '../utils/fileUtils';

export type PromoCategory = 'video' | 'fold' | 'handbook' | 'logo' | 'ppt' | 'photo' | 'other';
export type PromoPreviewType = 'image' | 'video' | 'pdf' | 'none';

export interface PromoMaterialItem {
  id: number;
  title: string;
  category: PromoCategory;
  category_label: string;
  description?: string | null;
  file_ext?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  file_format?: string | null;
  file_format_label?: string | null;
  file_ext_label?: string | null;
  preview_type: PromoPreviewType;
  has_thumbnail: boolean;
  has_cover?: boolean;
  static_cover_path?: string | null;
  is_expired: boolean;
  expired_at?: string | null;
  expired_by?: string | null;
  is_hidden: boolean;
  hidden_at?: string | null;
  download_count: number;
  uploader_id?: string | null;
  uploader_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  can_manage: boolean;
  can_download: boolean;
  static_thumb_path?: string | null;
  static_preview_path?: string | null;
  source_file_id?: number | null;
}

export interface PromoCategoryOption {
  value: PromoCategory;
  label: string;
}

export interface PromoMaterialListParams {
  category?: string;
  keyword?: string;
  include_expired?: boolean;
  page?: number;
  page_size?: number;
}

export interface PromoMaterialListResult {
  items: PromoMaterialItem[];
  total: number;
  categories: PromoCategoryOption[];
}

export interface PromoUploadPayload {
  file: File;
  title: string;
  category: PromoCategory;
  description?: string;
}

export interface PromoUpdatePayload {
  title: string;
  category: PromoCategory;
  description?: string;
}

export const listPromoMaterials = (params: PromoMaterialListParams) =>
  api.get<PromoMaterialListResult>('/promo-materials', { params }).then((r) => r.data);

export const createPromoMaterial = (
  payload: PromoUploadPayload,
  onProgress?: (loaded: number, total: number) => void,
) => {
  const form = new FormData();
  form.append('file', payload.file);
  form.append('title', payload.title);
  form.append('category', payload.category);
  if (payload.description) form.append('description', payload.description);
  return uploadApi.post<PromoMaterialItem>('/promo-materials', form, {
    timeout: 0,
    onUploadProgress: (event) => {
      if (!onProgress) return;
      onProgress(event.loaded ?? 0, event.total ?? 0);
    },
  }).then((r) => r.data);
};

export interface PromoFromLibraryPayload {
  file_id: number;
  title?: string;
  category: PromoCategory;
  description?: string;
}

export const createPromoMaterialFromLibrary = (payload: PromoFromLibraryPayload) =>
  api.post<PromoMaterialItem>('/promo-materials/from-library', payload).then((r) => r.data);

export const updatePromoMaterial = (id: number, payload: PromoUpdatePayload) =>
  api.put<PromoMaterialItem>(`/promo-materials/${id}`, payload).then((r) => r.data);

export interface PromoMaterialHistoryItem {
  id: number;
  summary: string;
  operator: string;
  operator_name: string;
  at: string;
}

export const getPromoMaterialHistory = (id: number) =>
  api.get<{ items: PromoMaterialHistoryItem[] }>(`/promo-materials/${id}/history`)
    .then((r) => r.data.items);

export const uploadPromoCover = (id: number, blob: Blob) => {
  const form = new FormData();
  form.append('file', blob, `cover-${id}.jpg`);
  return uploadApi.post<PromoMaterialItem>(`/promo-materials/${id}/cover`, form, {
    timeout: 60000,
  }).then((r) => r.data);
};

export const setPromoMaterialExpired = (id: number, expired: boolean) =>
  api.post<PromoMaterialItem>(`/promo-materials/${id}/expire`, { expired }).then((r) => r.data);

export const setPromoMaterialHidden = (id: number, hidden: boolean) =>
  api.post<PromoMaterialItem>(`/promo-materials/${id}/hide`, { hidden }).then((r) => r.data);

export const deletePromoMaterial = (id: number) =>
  api.delete(`/promo-materials/${id}`).then((r) => r.data);

export async function fetchPromoThumbnailUrl(id: number): Promise<string> {
  const res = await api.get(`/promo-materials/${id}/thumbnail`, { responseType: 'blob' });
  return URL.createObjectURL(res.data as Blob);
}

export async function fetchPromoPreviewUrl(id: number): Promise<string> {
  const res = await api.get(`/promo-materials/${id}/preview`, {
    responseType: 'blob', timeout: 0,
  });
  return URL.createObjectURL(res.data as Blob);
}

export async function downloadPromoMaterial(id: number, filename: string): Promise<void> {
  const res = await api.get(`/promo-materials/${id}/download`, {
    responseType: 'blob', timeout: 0,
  });
  downloadBlob(await ensureBlobIsFile(res.data as Blob), filename);
}
