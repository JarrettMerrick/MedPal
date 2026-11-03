// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

import api, { uploadApi } from './client';
import { downloadBlob } from '../utils/fileUtils';

export interface PortalBaselineItem {
  id: number;
  baseline_version: string;
  package_name: string;
  package_bytes: number;
  dict_version: string | null;
  generated_at: string | null;
  expires_at: string | null;
  operator: string;
  task_count: number;
  target_count: number;
  user_count: number;
  attachment_count: number;
  status: string;
}

export interface PortalPreview {
  preview_token: string;
  package_name: string;
  package_type: string;
  package_hash: string;
  schema_version: string;
  baseline_version: string;
  base_known: boolean;
  dict_version: string;
  expected_dict_version: string;
  dict_version_match: boolean;
  counts: {
    new_tasks: number;
    task_files: number;
    inspections: number;
    photos: number;
    out_of_scope: number;
  };
  duplicated_package: boolean;
  duplicated_records: number;
  unmapped_accounts: { account: string; display_name: string; scope: string }[];
  unknown_signage: { code: string; count: number }[];
  dept_denied: { code: string; employee_id: string; department: string }[];
  stale_baseline_days: number | null;
  warnings: string[];
  samples: {
    tasks: { external_no: string; title: string }[];
    inspections: { code: string; result: string }[];
  };
}

export interface PortalBatchItem {
  id: number;
  package_name: string;
  package_type: string;
  package_bytes: number;
  status: string;
  progress: number;
  attempt: number;
  baseline_version: string | null;
  dict_version: string | null;
  total_tasks: number;
  created_tasks: number;
  skipped_tasks: number;
  failed_tasks: number;
  total_files: number;
  created_files: number;
  failed_files: number;
  total_inspections: number;
  created_inspections: number;
  skipped_inspections: number;
  failed_inspections: number;
  review_inspections: number;
  operator: string;
  error_detail: string | null;
  has_report: boolean;
  has_receipt: boolean;
  created_at: string | null;
  finished_at: string | null;
}

export interface PortalReviewItem {
  id: number;
  batch_id: number;
  signage_code: string;
  result: string;
  notes: string | null;
  photo: string | null;
  inspector: string | null;
  inspected_at: string | null;
  reason: string;
  status: string;
  baseline_version: string | null;
  created_at: string | null;
}

export interface PortalUserItem {
  id: number;
  username: string;
  employee_id: string | null;
  display_name: string | null;
  department: string | null;
  roles: string | null;
  /** [新增 2026-11-02] 对应内网账号的角色名（外协为空） */
  internal_roles?: string[];
  /** [新增 2026-11-02] 按内网角色映射出的建议公网协作角色 */
  suggested_roles?: string[];
  scope_json: string | null;
  is_active: boolean;
  updated_at: string | null;
}

export const createPortalBaseline = (payload: Record<string, unknown>) =>
  api.post<PortalBaselineItem>('/portal-sync/baselines', payload).then((r) => r.data);

export const getPortalBaselines = (page = 1, pageSize = 20) =>
  api.get<{ total: number; items: PortalBaselineItem[] }>('/portal-sync/baselines', {
    params: { page, page_size: pageSize },
  }).then((r) => r.data);

/** 删除历史基线（仅超级管理员；最新一条不可删除） */
export const deletePortalBaseline = (id: number) =>
  api.delete<{ message: string }>(`/portal-sync/baselines/${id}`).then((r) => r.data);

export const downloadPortalBaseline = (id: number) =>
  api.get(`/portal-sync/baselines/${id}/download`, { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, `portal_baseline_${id}.zip`);
  });

export const previewPortalPackage = (file: File, onProgress?: (percent: number) => void) => {
  const form = new FormData();
  form.append('file', file);
  return uploadApi.post<PortalPreview>('/portal-sync/preview', form, {
    onUploadProgress: (event) => {
      if (onProgress && event.total) onProgress(Math.round((event.loaded / event.total) * 100));
    },
  }).then((r) => r.data);
};

export const commitPortalPackage = (payload: {
  preview_token: string;
  time_mode: string;
  owner_mode: string;
  default_owner?: string | null;
  force_dict?: boolean;
  force_baseline?: boolean;
}) => api.post<{ batch_id: number; total: number }>('/portal-sync/commit', payload).then((r) => r.data);

export const getPortalImportTask = (batchId: number) =>
  api.get<PortalBatchItem>(`/portal-sync/tasks/${batchId}`).then((r) => r.data);

export const getPortalImportItems = (batchId: number, page = 1, pageSize = 50) =>
  api.get<{ total: number; items: { id: number; module: string; external_ref: string; business_key: string; action: string; reason: string }[] }>(
    `/portal-sync/tasks/${batchId}/items`, { params: { page, page_size: pageSize } },
  ).then((r) => r.data);

export const getPortalBatches = (page = 1, pageSize = 20) =>
  api.get<{ total: number; items: PortalBatchItem[] }>('/portal-sync/batches', {
    params: { page, page_size: pageSize },
  }).then((r) => r.data);

export const downloadPortalReport = (batchId: number) =>
  api.get(`/portal-sync/tasks/${batchId}/report`, { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, `外网导入结果_${batchId}.xlsx`);
  });

export const downloadPortalReceipt = (batchId: number) =>
  api.get(`/portal-sync/tasks/${batchId}/receipt`, { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, `portal_receipt_${batchId}.zip`);
  });

export const getPortalReviews = (status = 'pending', page = 1, pageSize = 20) =>
  api.get<{ total: number; items: PortalReviewItem[] }>('/portal-sync/reviews', {
    params: { status, page, page_size: pageSize },
  }).then((r) => r.data);

export const promotePortalReview = (id: number, payload: { signage_code?: string; result?: string }) =>
  api.post(`/portal-sync/reviews/${id}/promote`, payload).then((r) => r.data);

export const ignorePortalReview = (id: number) =>
  api.post(`/portal-sync/reviews/${id}/ignore`).then((r) => r.data);

export const getPortalUsers = () =>
  api.get<{ items: PortalUserItem[] }>('/portal-sync/users').then((r) => r.data);

export const createPortalUser = (payload: Record<string, unknown>) =>
  api.post<PortalUserItem>('/portal-sync/users', payload).then((r) => r.data);

export const updatePortalUser = (id: number, payload: Record<string, unknown>) =>
  api.patch<PortalUserItem>(`/portal-sync/users/${id}`, payload).then((r) => r.data);

export const deletePortalUser = (id: number) =>
  api.delete(`/portal-sync/users/${id}`).then((r) => r.data);
