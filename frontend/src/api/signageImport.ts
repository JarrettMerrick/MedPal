// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * [新增 2026-10-23] 标识采集包导入接口封装
 *
 * 流程：preview（解析预检） → commit（创建后台任务） → 轮询 task → 下载报告。
 */

import api, { uploadApi } from './client';

export interface FloorDistribution {
  building: string;
  floor: string;
  count: number;
  existing: number;
  code_range: [string, string];
}

export interface CapturePackageSummary {
  preview_token: string;
  package_name: string;
  file_hash: string;
  total: number;
  image_count: number;
  missing_images: number;
  unknown_categories: string[];
  unknown_floors: string[];
  /** [新增 2026-10-23] 分类改名后按编码自动对齐的明细 */
  remapped_categories: Array<{ from: string; to: string; count: number }>;
  /** [新增 2026-10-23] 楼栋/楼层改名后按编号自动对齐的明细 */
  remapped_locations: Array<{ from: string; to: string; count: number }>;
  dict_version: string;
  expected_dict_version: string;
  dict_version_match: boolean;
  duplicated: number;
  floor_distribution: FloorDistribution[];
  samples: Array<{
    name: string;
    category: string;
    material: string;
    size_spec: string;
    building: string;
    floor: string;
    photo: string;
  }>;
  record_errors: string[];
  warnings: string[];
  /** [P3] 与本层已录入标识同名的记录（疑似重复拍摄，仅供人工确认） */
  suspected_duplicates: Array<{
    name: string;
    building: string;
    floor: string;
    code: string;
  }>;
  suspected_duplicate_count: number;
  /** [P3] 包内同名重复条数 */
  within_package_duplicates: number;
}

export interface CaptureImportTask {
  id: number;
  package_name: string;
  status: 'pending' | 'running' | 'success' | 'partial' | 'failed';
  progress: number;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  error_detail?: string | null;
  created_at?: string | null;
  finished_at?: string | null;
  has_report: boolean;
}

export interface CaptureImportBatch {
  id: number;
  package_name: string;
  status: string;
  progress: number;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  operator?: string | null;
  created_at?: string | null;
  finished_at?: string | null;
}

/** 上传采集包并解析（不落库），支持上传进度回调 */
export const previewCapturePackage = (
  file: File,
  onProgress?: (percent: number) => void,
): Promise<CapturePackageSummary> => {
  const form = new FormData();
  form.append('file', file);
  return uploadApi
    .post<CapturePackageSummary>('/signage-import/preview', form, {
      onUploadProgress: (event) => {
        if (onProgress && event.total) {
          onProgress(Math.round((event.loaded * 100) / event.total));
        }
      },
    })
    .then((response) => response.data);
};

/** 凭预览 token 提交导入（后台执行） */
export const commitCapturePackage = (
  previewToken: string,
  onConflict: 'skip' | 'update' = 'skip',
  forceDict = false,
): Promise<{ batch_id: number; total: number }> =>
  api
    .post('/signage-import/commit', {
      preview_token: previewToken,
      on_conflict: onConflict,
      force_dict: forceDict,
    })
    .then((response) => response.data);

export interface CaptureProgressItem {
  building: string;
  floor: string;
  count: number;
  last_at?: string | null;
}

/** 按楼栋/楼层的采集进度 */
export const getCaptureProgress = (): Promise<{ total: number; items: CaptureProgressItem[] }> =>
  api.get('/signage-import/progress').then((response) => response.data);

export const getCaptureImportTask = (batchId: number): Promise<CaptureImportTask> =>
  api.get(`/signage-import/tasks/${batchId}`).then((response) => response.data);

export const listCaptureImportBatches = (
  page = 1,
  pageSize = 10,
): Promise<{ total: number; page: number; page_size: number; items: CaptureImportBatch[] }> =>
  api
    .get('/signage-import/batches', { params: { page, page_size: pageSize } })
    .then((response) => response.data);

/** 下载采集字典（带给外网 H5 使用） */
export const downloadCaptureDictionary = (): Promise<Blob> =>
  api.get('/signage-import/dict', { responseType: 'blob' }).then((response) => response.data);

/** 下载逐条导入结果报告 */
export const downloadCaptureImportReport = (batchId: number): Promise<Blob> =>
  api.get(`/signage-import/tasks/${batchId}/report`, { responseType: 'blob' })
    .then((response) => response.data);
