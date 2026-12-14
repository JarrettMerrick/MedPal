
import api, { uploadApi } from './client';


export interface FileTag {
  id: number;
  name: string;
  group_name: string;
  color?: string | null;
  file_count: number;
  created_at?: string | null;
}

export interface FileCategoryItem {
  id: number;
  name: string;
  code: string;
  color?: string | null;
  description?: string | null;
  is_active: boolean;
  file_count: number;
}

export type FilePreviewType = 'image' | 'pdf' | 'none';

export interface DesignFileItem {
  id: number;
  name: string;
  stored_path: string;
  file_ext?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  is_standard: boolean;
  category_id?: number | null;
  category_name?: string | null;
  tags: FileTag[];
  remark?: string | null;
  uploader_id?: string | null;
  uploader_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  current_version: number;
  version_count: number;
  ref_count: number;
  is_deleted: boolean;
  deleted_at?: string | null;
  deleted_by?: string | null;
  preview_type: FilePreviewType;
  thumbnail_path?: string | null;
}

export interface DesignFileVersion {
  id: number;
  version: number;
  stored_path: string;
  file_ext?: string | null;
  file_size?: number | null;
  note?: string | null;
  uploaded_by?: string | null;
  uploaded_by_name?: string | null;
  created_at?: string | null;
}

export interface DesignFileReference {
  signage_id: number;
  code?: string | null;
  name?: string | null;
  status?: string | null;
}

export interface DesignFileDetail extends DesignFileItem {
  versions: DesignFileVersion[];
  references: DesignFileReference[];
}

export interface DesignFileListParams {
  page?: number;
  page_size?: number;
  keyword?: string;
  category_id?: number;
  include_subcategory?: boolean;
  tag_ids?: number[];
  start_date?: string;
  end_date?: string;
  is_standard?: boolean;
  uncategorized?: boolean;
  only_deleted?: boolean;
}

export interface DesignFileListResponse {
  total: number;
  page: number;
  page_size: number;
  items: DesignFileItem[];
}

export interface DesignFileSummary {
  total: number;
  standard: number;
  trashed: number;
  uncategorized: number;
  total_size: number;
}

export interface StandardFileOption {
  id: number;
  name: string;
  stored_path: string;
  file_ext?: string | null;
  category_name?: string | null;
  tags: FileTag[];
  preview_type: FilePreviewType;
  thumbnail_path?: string | null;
  ref_count: number;
}

export interface BatchBlockedItem {
  id: number;
  name: string;
  ref_count: number;
}


export const listDesignFiles = (params: DesignFileListParams): Promise<DesignFileListResponse> =>
  api.get('/files', {
    params: {
      ...params,
      tag_ids: params.tag_ids?.length ? params.tag_ids.join(',') : undefined,
    },
  }).then((r) => r.data);

export const getDesignFileSummary = (): Promise<DesignFileSummary> =>
  api.get('/files/summary').then((r) => r.data);

export const getStandardFileOptions = (params?: {
  keyword?: string; category_id?: number; category_name?: string;
}): Promise<{ items: StandardFileOption[] }> =>
  api.get('/files/standard-options', { params }).then((r) => r.data);

export const getDesignFile = (id: number): Promise<DesignFileDetail> =>
  api.get(`/files/${id}`).then((r) => r.data);

export const uploadDesignFiles = (
  files: File[],
  options?: {
    category_id?: number;
    is_standard?: boolean;
    remark?: string;
    onProgress?: (percent: number) => void;
  },
): Promise<{ created: { id: number; name: string; file_ext?: string }[]; errors: { filename?: string; detail: string }[]; total: number }> => {
  const formData = new FormData();
  files.forEach((file) => formData.append('files', file));
  if (options?.category_id) formData.append('category_id', String(options.category_id));
  if (options?.is_standard) formData.append('is_standard', 'true');
  if (options?.remark) formData.append('remark', options.remark);
  return uploadApi
    .post('/files/upload', formData, {
      onUploadProgress: options?.onProgress
        ? (event) => {
          if (!event.total) return;
          options.onProgress!(Math.round((event.loaded / event.total) * 100));
        }
        : undefined,
    })
    .then((r) => r.data);
};

export const updateDesignFile = (
  id: number,
  payload: {
    name?: string;
    category_id?: number | null;
    is_standard?: boolean;
    remark?: string;
    tag_ids?: number[];
  },
): Promise<DesignFileDetail> => api.patch(`/files/${id}`, payload).then((r) => r.data);

export const deleteDesignFile = (id: number): Promise<{ ok: boolean; deleted: number }> =>
  api.delete(`/files/${id}`).then((r) => r.data);

export const restoreDesignFile = (id: number): Promise<{ ok: boolean; restored: number }> =>
  api.post(`/files/${id}/restore`).then((r) => r.data);

export const purgeDesignFile = (id: number): Promise<{ ok: boolean; purged: number }> =>
  api.delete(`/files/${id}/purge`).then((r) => r.data);

export const uploadDesignFileVersion = (
  id: number, file: File, note?: string,
): Promise<DesignFileDetail> => {
  const formData = new FormData();
  formData.append('file', file);
  if (note) formData.append('note', note);
  return uploadApi.post(`/files/${id}/versions`, formData).then((r) => r.data);
};

export const restoreDesignFileVersion = (id: number, versionId: number): Promise<DesignFileDetail> =>
  api.post(`/files/${id}/versions/${versionId}/restore`).then((r) => r.data);

export const designFilePreviewPath = (id: number): string => `/files/${id}/preview`;

export const designFileDownloadPath = (id: number): string => `/files/${id}/download`;


export const batchSetCategory = (ids: number[], categoryId: number | null):
Promise<{ ok: boolean; updated: number }> =>
  api.post('/files/batch/category', { ids, category_id: categoryId }).then((r) => r.data);

export const batchSetStandard = (ids: number[], isStandard: boolean):
Promise<{ ok: boolean; updated: number }> =>
  api.post('/files/batch/standard', { ids, is_standard: isStandard }).then((r) => r.data);

export const batchSetTags = (ids: number[], addTagIds: number[], removeTagIds: number[]):
Promise<{ ok: boolean; added: number; removed: number }> =>
  api.post('/files/batch/tags', { ids, add_tag_ids: addTagIds, remove_tag_ids: removeTagIds })
    .then((r) => r.data);

export const batchDeleteFiles = (ids: number[]):
Promise<{ ok: boolean; deleted: number; blocked: BatchBlockedItem[] }> =>
  api.post('/files/batch/delete', { ids }).then((r) => r.data);

export const batchRestoreFiles = (ids: number[]): Promise<{ ok: boolean; restored: number }> =>
  api.post('/files/batch/restore', { ids }).then((r) => r.data);

export const batchPurgeFiles = (ids: number[]):
Promise<{ ok: boolean; purged: number; blocked: BatchBlockedItem[] }> =>
  api.post('/files/batch/purge', { ids }).then((r) => r.data);

function parseDispositionFilename(disposition?: string): string {
  if (!disposition) return '';
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain?.[1] || '';
}

export const downloadFilesZip = (
  ids: number[],
): Promise<{ blob: Blob; packed: number; skipped: number; filename: string }> =>
  api.post('/files/batch/download', { ids }, { responseType: 'blob' }).then((r) => ({
    blob: r.data as Blob,
    packed: Number(r.headers['x-packed-count'] ?? 0),
    skipped: Number(r.headers['x-skipped-count'] ?? 0),
    filename: parseDispositionFilename(r.headers['content-disposition']) || '文件库.zip',
  }));


export const listFileCategories = (): Promise<{ items: FileCategoryItem[] }> =>
  api.get('/file-categories').then((r) => r.data);

export const createFileCategory = (payload: {
  name: string; code: string; description?: string; color?: string; is_active?: boolean;
}): Promise<{ id: number; name: string; code: string }> =>
  api.post('/file-categories', payload).then((r) => r.data);

export const updateFileCategory = (
  id: number,
  payload: {
    name?: string; code?: string; description?: string; color?: string; is_active?: boolean;
  },
): Promise<{ id: number; name: string; code: string }> =>
  api.put(`/file-categories/${id}`, payload).then((r) => r.data);

export const deleteFileCategory = (id: number): Promise<{ ok: boolean }> =>
  api.delete(`/file-categories/${id}`).then((r) => r.data);


export const listFileTags = (groupName?: string): Promise<{ items: FileTag[] }> =>
  api.get('/file-tags', { params: groupName ? { group_name: groupName } : undefined })
    .then((r) => r.data);

export const createFileTag = (payload: {
  name: string; group_name?: string; color?: string;
}): Promise<FileTag> => api.post('/file-tags', payload).then((r) => r.data);

export const updateFileTag = (
  id: number, payload: { name?: string; group_name?: string; color?: string },
): Promise<FileTag> => api.patch(`/file-tags/${id}`, payload).then((r) => r.data);

export const deleteFileTag = (id: number): Promise<{ ok: boolean }> =>
  api.delete(`/file-tags/${id}`).then((r) => r.data);
