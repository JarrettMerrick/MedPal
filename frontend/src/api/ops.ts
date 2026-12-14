
import api from './client';
import { getFileToken } from '../utils/tokenStore';
import type {
  AutoOpsOverview, OpsHealth, OpsHistoryFilterOptions, OpsHistoryRow, OpsRunResult,
  OpsSchedule, OpsScheduleOverview, OrphanActionResult, OrphanBatch, OrphanIgnore, OrphanItem,
  ScheduleSaveResult,
} from '../types/ops';


export const getAutoOpsJobs = () =>
  api.get<AutoOpsOverview>('/ops/auto-jobs').then((r) => r.data);

export const runAutoOpsJob = (jobId: string) =>
  api.post<OpsRunResult>(`/ops/auto-jobs/${jobId}/run`).then((r) => r.data);

export const getOpsHealth = () =>
  api.get<OpsHealth>('/ops/health').then((r) => r.data);


export const getOpsSchedules = () =>
  api.get<OpsScheduleOverview>('/ops/schedules').then((r) => r.data);

export const saveOpsSchedule = (jobId: string, schedule: OpsSchedule) =>
  api.put<ScheduleSaveResult>(`/ops/schedules/${jobId}`, schedule).then((r) => r.data);

export const resetOpsSchedule = (jobId: string) =>
  api.post<ScheduleSaveResult>(`/ops/schedules/${jobId}/reset`).then((r) => r.data);


export const scanOrphans = (includeIgnored = false) =>
  api.post<OrphanBatch>('/ops/orphan-scan', null, { params: { include_ignored: includeIgnored } })
    .then((r) => r.data);

export const getOrphanBatches = (params: { page?: number; page_size?: number; status?: string }) =>
  api.get<{ items: OrphanBatch[]; total: number }>('/ops/orphan-batches', { params })
    .then((r) => r.data);

export const getOrphanBatch = (batchId: number) =>
  api.get<OrphanBatch>(`/ops/orphan-batches/${batchId}`).then((r) => r.data);

export const getOrphanItems = (
  batchId: number,
  params: {
    page?: number; page_size?: number; status?: string;
    kind?: string; group_dir?: string; keyword?: string;
  },
) => api.get<{ items: OrphanItem[]; total: number }>(
  `/ops/orphan-batches/${batchId}/items`, { params },
).then((r) => r.data);

export const excludeOrphanItems = (
  batchId: number, itemIds: number[], permanent = false, reason?: string,
) => api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/exclude`, {
  item_ids: itemIds, permanent, reason,
}).then((r) => r.data);

export const markOrphanItems = (
  batchId: number, itemIds: number[] | null, includeSuspicious = false,
) => api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/mark`, {
  item_ids: itemIds, include_suspicious: includeSuspicious,
}).then((r) => r.data);

export const unmarkOrphanItems = (batchId: number, itemIds: number[] | null) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/unmark`, { item_ids: itemIds })
    .then((r) => r.data);

export const executeOrphanBatch = (batchId: number) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/execute`).then((r) => r.data);

export const restoreOrphanItems = (batchId: number, itemIds: number[] | null) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/restore`, { item_ids: itemIds })
    .then((r) => r.data);

export const exportOrphanBatch = (batchId: number) =>
  api.get(`/ops/orphan-batches/${batchId}/export`, { responseType: 'blob' })
    .then((r) => r.data as Blob);

export const orphanItemPreviewUrl = (itemId: number): string => {
  const token = getFileToken();
  const base = `/api/ops/orphan-items/${itemId}/preview`;
  return token ? `${base}?ftoken=${encodeURIComponent(token)}` : base;
};

export const orphanItemDownloadUrl = (itemId: number): string => {
  const token = getFileToken();
  const base = `/api/ops/orphan-items/${itemId}/download`;
  return token ? `${base}?ftoken=${encodeURIComponent(token)}` : base;
};

export const getOrphanIgnores = (params: { page?: number; page_size?: number; keyword?: string }) =>
  api.get<{ items: OrphanIgnore[]; total: number }>('/ops/orphan-ignores', { params })
    .then((r) => r.data);

export const deleteOrphanIgnore = (ignoreId: number) =>
  api.delete(`/ops/orphan-ignores/${ignoreId}`).then((r) => r.data);


export const getOpsHistory = (params: {
  page?: number; page_size?: number; source?: string; action?: string;
  success?: boolean; keyword?: string; days?: number;
}) => api.get<{ items: OpsHistoryRow[]; total: number; retention_days: number }>(
  '/ops/history', { params },
).then((r) => r.data);

export const getOpsHistoryOptions = () =>
  api.get<OpsHistoryFilterOptions>('/ops/history/sources').then((r) => r.data);
