// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维接口封装（系统设置 → 自动运维）
 *
 * 四组：作业概览/手动执行、执行计划自定义、孤儿图片安全清理、运维台账。
 * 门禁权限为 system.backup（PERM_SYSTEM_BACKUP）。
 */
import api from './client';
import { getFileToken } from '../utils/tokenStore';
import type {
  AutoOpsOverview, OpsHealth, OpsHistoryFilterOptions, OpsHistoryRow, OpsRunResult,
  OpsSchedule, OpsScheduleOverview, OrphanActionResult, OrphanBatch, OrphanIgnore, OrphanItem,
  ScheduleSaveResult,
} from '../types/ops';

// ── 一、作业概览与手动执行 ──────────────────────────────────────────

/** 自动运维作业清单 + 调度器状态 */
export const getAutoOpsJobs = () =>
  api.get<AutoOpsOverview>('/ops/auto-jobs').then((r) => r.data);

/** 手动执行一个运维作业（补跑） */
export const runAutoOpsJob = (jobId: string) =>
  api.post<OpsRunResult>(`/ops/auto-jobs/${jobId}/run`).then((r) => r.data);

/** 运行健康快照 */
export const getOpsHealth = () =>
  api.get<OpsHealth>('/ops/health').then((r) => r.data);

// ── 二、执行计划自定义 ──────────────────────────────────────────────

/** 各作业当前执行计划（默认值 + 自定义值 + 是否被改过） */
export const getOpsSchedules = () =>
  api.get<OpsScheduleOverview>('/ops/schedules').then((r) => r.data);

/** 保存执行计划（即时生效，无需重启） */
export const saveOpsSchedule = (jobId: string, schedule: OpsSchedule) =>
  api.put<ScheduleSaveResult>(`/ops/schedules/${jobId}`, schedule).then((r) => r.data);

/** 恢复默认执行计划 */
export const resetOpsSchedule = (jobId: string) =>
  api.post<ScheduleSaveResult>(`/ops/schedules/${jobId}/reset`).then((r) => r.data);

// ── 三、孤儿文件安全清理 ────────────────────────────────────────────

/** 扫描孤儿文件（只读：不删除、不移动任何文件） */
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

/** 排除候选（人工判定不是孤儿）；permanent=true 加入永久忽略清单 */
export const excludeOrphanItems = (
  batchId: number, itemIds: number[], permanent = false, reason?: string,
) => api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/exclude`, {
  item_ids: itemIds, permanent, reason,
}).then((r) => r.data);

/** 标记待清理（不移动文件，进入延迟期） */
export const markOrphanItems = (
  batchId: number, itemIds: number[] | null, includeSuspicious = false,
) => api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/mark`, {
  item_ids: itemIds, include_suspicious: includeSuspicious,
}).then((r) => r.data);

/** 撤销标记（零副作用） */
export const unmarkOrphanItems = (batchId: number, itemIds: number[] | null) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/unmark`, { item_ids: itemIds })
    .then((r) => r.data);

/** 立即执行（移入回收站，可回滚） */
export const executeOrphanBatch = (batchId: number) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/execute`).then((r) => r.data);

/** 回滚（撤销标记 / 从回收站恢复原位置） */
export const restoreOrphanItems = (batchId: number, itemIds: number[] | null) =>
  api.post<OrphanActionResult>(`/ops/orphan-batches/${batchId}/restore`, { item_ids: itemIds })
    .then((r) => r.data);

/** 导出批次清单（Excel） */
export const exportOrphanBatch = (batchId: number) =>
  api.get(`/ops/orphan-batches/${batchId}/export`, { responseType: 'blob' })
    .then((r) => r.data as Blob);

/**
 * 孤儿文件预览地址（审阅辅助：人工看图确认"是不是正常业务文件"）。
 *
 * [新增 2026-10-16] 预览图层是 <img>，无法携带 Authorization 头，
 * 与 /uploads 静态文件、任务附件一致，统一附带短期文件令牌 ?ftoken=；
 * 后端按明细状态定位文件（uploads 原位置 / 回收站），已彻底删除的返回 404。
 */
export const orphanItemPreviewUrl = (itemId: number): string => {
  const token = getFileToken();
  const base = `/api/ops/orphan-items/${itemId}/preview`;
  return token ? `${base}?ftoken=${encodeURIComponent(token)}` : base;
};

/**
 * [新增 2026-10-21] 孤儿文件下载地址（任意类型）。
 *
 * 与预览一致附带 ?ftoken=（<a>/新窗口无法带 Authorization 头）；
 * 后端 FileResponse 支持 Range，大文件由浏览器自行断点续传。
 */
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

// ── 四、运维台账（保留一年）─────────────────────────────────────────

export const getOpsHistory = (params: {
  page?: number; page_size?: number; source?: string; action?: string;
  success?: boolean; keyword?: string; days?: number;
}) => api.get<{ items: OpsHistoryRow[]; total: number; retention_days: number }>(
  '/ops/history', { params },
).then((r) => r.data);

export const getOpsHistoryOptions = () =>
  api.get<OpsHistoryFilterOptions>('/ops/history/sources').then((r) => r.data);
