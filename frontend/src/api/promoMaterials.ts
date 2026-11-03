// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 宣传物料 API（品牌协作 → 宣传物料）。
 *
 * [新增 2026-10-21] 对应后端 routers/promo_materials.py。
 *
 * 预览 / 缩略图 / 下载全部走后端鉴权接口（/api/promo-materials/{id}/...），
 * 不使用 /uploads 静态直链 —— 浏览器原生 <img>/<video> 无法携带 Authorization 头，
 * 因此统一用 blob 取回再转 objectURL（与文件库口径一致）。
 */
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
  /** [新增 2026-10-21] 自动识别的格式（image / video / pdf / ppt / word / excel / ai / psd / cdr / eps / zip） */
  file_format?: string | null;
  /** 格式中文名，如「视频」「PDF」 */
  file_format_label?: string | null;
  /** 扩展名标签，如 MP4 / PDF / PPTX */
  file_ext_label?: string | null;
  preview_type: PromoPreviewType;
  /** 有缩略图（图片的 thumb_，或 PDF/PPTX/视频的封面 cover_） */
  has_thumbnail: boolean;
  /** [新增 2026-10-21] 是否已有封面图 */
  has_cover?: boolean;
  /** 封面直连路径（仅未过期、未隐藏时有值） */
  static_cover_path?: string | null;
  is_expired: boolean;
  expired_at?: string | null;
  expired_by?: string | null;
  /** [新增 2026-10-21] 已隐藏：仅品牌部员工与超管可见（其余角色的列表不会返回） */
  is_hidden: boolean;
  hidden_at?: string | null;
  download_count: number;
  uploader_id?: string | null;
  uploader_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  /** 当前用户是否可维护（新增/修改/删除/标记过期） */
  can_manage: boolean;
  /** 当前用户是否可下载（过期物料仅品牌部与超管为 true） */
  can_download: boolean;
  /**
   * [新增 2026-10-21] 可直连的静态路径（相对 uploads，如 promo/thumb_xxx.jpg）。
   * 仅未过期、未隐藏的物料有值：前端拼 `?ftoken=` 后交给 <img>/<video>/<iframe>
   * 原生加载（支持 Range 流式播放与浏览器缓存）；为空时走带鉴权的接口。
   */
  static_thumb_path?: string | null;
  static_preview_path?: string | null;
  /** [新增 2026-10-21] 来源：从「文件管理」引用创建时的源文件 ID（本地上传为 null） */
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

/**
 * 上传物料（带上传进度回调）。
 *
 * [新增 2026-10-21] 宣传视频 / PPT 等大文件上传耗时长，页面据此展示进度条与速度：
 * `onProgress(loaded, total)` 中的 total 为 multipart 请求体总字节数（含表单开销），
 * 因此进度以它为准即可与浏览器实际上传量一致。
 */
export const createPromoMaterial = (
  payload: PromoUploadPayload,
  onProgress?: (loaded: number, total: number) => void,
) => {
  const form = new FormData();
  form.append('file', payload.file);
  form.append('title', payload.title);
  form.append('category', payload.category);
  if (payload.description) form.append('description', payload.description);
  // 大文件（视频/PPT）上传不设超时，避免 5 分钟默认超时误报失败
  return uploadApi.post<PromoMaterialItem>('/promo-materials', form, {
    timeout: 0,
    onUploadProgress: (event) => {
      if (!onProgress) return;
      onProgress(event.loaded ?? 0, event.total ?? 0);
    },
  }).then((r) => r.data);
};

/** [新增 2026-10-21] 从「文件管理」引用已有文件创建宣传物料（物理文件复制为独立副本） */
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

/** [新增 2026-10-21] 修改历史条目（含新建记录） */
export interface PromoMaterialHistoryItem {
  id: number;
  summary: string;
  operator: string;
  operator_name: string;
  at: string;
}

/** 物料修改历史（按时间倒序） */
export const getPromoMaterialHistory = (id: number) =>
  api.get<{ items: PromoMaterialHistoryItem[] }>(`/promo-materials/${id}/history`)
    .then((r) => r.data.items);

/** [新增 2026-10-21] 上传封面（视频首帧，由浏览器 canvas 截取） */
export const uploadPromoCover = (id: number, blob: Blob) => {
  const form = new FormData();
  form.append('file', blob, `cover-${id}.jpg`);
  return uploadApi.post<PromoMaterialItem>(`/promo-materials/${id}/cover`, form, {
    timeout: 60000,
  }).then((r) => r.data);
};

/** 标记 / 取消「过期物料」 */
export const setPromoMaterialExpired = (id: number, expired: boolean) =>
  api.post<PromoMaterialItem>(`/promo-materials/${id}/expire`, { expired }).then((r) => r.data);

/**
 * [新增 2026-10-21] 隐藏 / 取消隐藏物料。
 * 隐藏后除品牌部员工与超级管理员外均不可见（其余角色列表不返回，按 ID 访问 404）。
 */
export const setPromoMaterialHidden = (id: number, hidden: boolean) =>
  api.post<PromoMaterialItem>(`/promo-materials/${id}/hide`, { hidden }).then((r) => r.data);

export const deletePromoMaterial = (id: number) =>
  api.delete(`/promo-materials/${id}`).then((r) => r.data);

/** 缩略图 objectURL（调用方负责 revoke） */
export async function fetchPromoThumbnailUrl(id: number): Promise<string> {
  const res = await api.get(`/promo-materials/${id}/thumbnail`, { responseType: 'blob' });
  return URL.createObjectURL(res.data as Blob);
}

/** 预览 objectURL（图片 / 视频 / PDF；调用方负责 revoke） */
export async function fetchPromoPreviewUrl(id: number): Promise<string> {
  const res = await api.get(`/promo-materials/${id}/preview`, {
    responseType: 'blob', timeout: 0,
  });
  return URL.createObjectURL(res.data as Blob);
}

/** 下载物料（过期物料对无权限角色会返回 403，此处统一转成可读错误） */
export async function downloadPromoMaterial(id: number, filename: string): Promise<void> {
  const res = await api.get(`/promo-materials/${id}/download`, {
    responseType: 'blob', timeout: 0,
  });
  downloadBlob(await ensureBlobIsFile(res.data as Blob), filename);
}
