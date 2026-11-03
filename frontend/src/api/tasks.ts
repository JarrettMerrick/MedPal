// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求排期接口封装
 *
 * [新增 2026-09-30]
 * - 附件上传走 uploadApi（5 分钟超时）；
 * - 导出走 blob + downloadBlob（后端需 Bearer 鉴权，不能直接 window.open）；
 * - 附件下载/预览通过 ?ftoken= 短期文件令牌访问（<a>/<img> 无法携带 Authorization 头）。
 */
import api, { uploadApi } from './client';
import { downloadBlob, ensureBlobIsFile } from '../utils/fileUtils';
import { getFileToken } from '../utils/tokenStore';
import type {
  DesignTask, InstallItem, MemberOption, MonthlyReport, PurchaseItem,
  TaskDashboardResponse, TaskListResponse,
} from '../types/task';

export interface TaskQuery {
  page?: number;
  page_size?: number;
  status?: string;
  /**
   * [新增 2026-10-20] 状态分组（列表页顶部页签）：
   * all 全部 / active 未完成 / completed 已完成 / cancelled 已作废。
   */
  status_group?: 'all' | 'active' | 'completed' | 'cancelled';
  urgency?: string;
  overdue?: boolean;
  applicant?: string;
  /** 按项目负责人筛选 */
  owner?: string;
  /** [新增 2026-10-05] 按任务类型筛选 */
  task_type?: string;
  keyword?: string;
  /** 需求时间区间（YYYY-MM-DD，含截止当天） */
  demand_from?: string;
  demand_to?: string;
  /** [新增 2026-10-20] 生成时间区间（YYYY-MM-DD，北京时间、含截止当天），用于导出筛选 */
  created_from?: string;
  created_to?: string;
}

export const getTasks = (params: TaskQuery) =>
  api.get<TaskListResponse>('/tasks', { params }).then((r) => r.data);

export const getTask = (id: number) =>
  api.get<DesignTask>(`/tasks/${id}`).then((r) => r.data);

export const getTaskDashboard = () =>
  api.get<TaskDashboardResponse>('/tasks/dashboard').then((r) => r.data);

export const getMemberOptions = (keyword?: string, limit = 50) =>
  api.get<MemberOption[]>('/tasks/member-options', { params: { keyword, limit } }).then((r) => r.data);

/**
 * [新增 2026-10-05] 项目负责人候选。
 * [调整 2026-10-05] 不限角色，返回全部启用账号；候选范围变大后改为服务端搜索。
 */
export const getOwnerOptions = (keyword?: string, limit = 200) =>
  api.get<MemberOption[]>('/tasks/owner-options', { params: { keyword, limit } }).then((r) => r.data);

/**
 * [新增 2026-10-17] 采购负责人候选：仅返回拥有「采购职能」角色的账号。
 * 与项目负责人（全员）不同，采购负责人是明确岗位，候选由角色决定。
 */
export const getPurchaserOptions = (keyword?: string, limit = 200) =>
  api.get<MemberOption[]>('/tasks/purchaser-options', { params: { keyword, limit } }).then((r) => r.data);

export interface TaskCreatePayload {
  /** 需求编号：有 OA 申请填写 OA 编号；留空由系统自动生成（REQ-YYYYMMDD-NNN） */
  oa_no?: string | null;
  title: string;
  /** [新增 2026-10-05] 任务类型 */
  task_type?: string | null;
  requirement?: string | null;
  /** [新增 2026-10-17] 是否需要制作（需要时 production_spec 必填） */
  need_production?: boolean;
  /** 制作规格要求（需要制作时填写） */
  production_spec?: string | null;
  applicant_user_id?: string | null;
  /** 项目负责人（不限角色；留空则默认为录入人自己） */
  owner_user_id?: string | null;
  member_ids?: string[];
  demand_date?: string | null;
  /** 关联的文件库文件 ID（详情页文件关联管理使用） */
  file_ids?: number[];
  remark?: string | null;
}

export const createTask = (data: TaskCreatePayload) =>
  api.post<{ id: number; oa_no: string; message: string }>('/tasks', data).then((r) => r.data);

export const updateTask = (id: number, data: Partial<TaskCreatePayload>) =>
  api.put<{ message: string }>(`/tasks/${id}`, data).then((r) => r.data);

export const deleteTask = (id: number) =>
  api.delete<{ message: string }>(`/tasks/${id}`).then((r) => r.data);

export interface PurchasePayload {
  purchase_no?: string | null;
  purchase_owner?: string | null;
  items: PurchaseItem[];
}

export const changeTaskStatus = (
  id: number,
  toStatus: string,
  options?: { remark?: string | null; purchase?: PurchasePayload; install?: { items: InstallItem[] } },
) =>
  api.post<{ message: string }>(`/tasks/${id}/status`, { to_status: toStatus, ...(options || {}) })
    .then((r) => r.data);

export const savePurchase = (id: number, data: PurchasePayload) =>
  api.put<{ message: string }>(`/tasks/${id}/purchase`, data).then((r) => r.data);

export const saveInstall = (id: number, items: InstallItem[]) =>
  api.put<{ message: string }>(`/tasks/${id}/install`, { items }).then((r) => r.data);

// ==================== 关联文件库文件（"关联附件"） ====================

/** 关联文件库已有文件（幂等：已关联的会被忽略） */
export const addTaskFileRefs = (id: number, fileIds: number[], note?: string | null) =>
  api.post<{ message: string; added: number }>(`/tasks/${id}/file-refs`, { file_ids: fileIds, note })
    .then((r) => r.data);

/** 解除文件关联（不影响文件库里的文件本身） */
export const deleteTaskFileRef = (taskId: number, refId: number) =>
  api.delete<{ message: string }>(`/tasks/${taskId}/file-refs/${refId}`).then((r) => r.data);

/**
 * 上传任务附件。
 * [新增 2026-10-20] purpose='review_shot' 表示「审核聊天截图」（提交审核时可选上传），
 * 默认 'attachment' 为普通附件；两者落盘与鉴权一致，仅用途不同。
 */
export const uploadTaskAttachment = (
  id: number,
  file: File,
  purpose: 'attachment' | 'review_shot' = 'attachment',
) => {
  const form = new FormData();
  form.append('file', file);
  if (purpose !== 'attachment') form.append('purpose', purpose);
  return uploadApi
    .post<{ id: number; file_name: string; file_path: string; purpose?: string }>(
      `/tasks/${id}/attachments`, form,
    )
    .then((r) => r.data);
};

export const deleteTaskAttachment = (taskId: number, attachmentId: number) =>
  api.delete<{ message: string }>(`/tasks/${taskId}/attachments/${attachmentId}`).then((r) => r.data);

/** [新增 2026-10-30] 需求是否随 baseline 共享到外网 */
export const setTaskExternalVisible = (taskId: number, visible: boolean) =>
  api.patch<{ id: number; external_visible: boolean }>(
    `/tasks/${taskId}/external-visible`, { visible },
  ).then((r) => r.data);

/** [新增 2026-10-30] 附件是否允许随 baseline 下发到外网 */
export const setTaskAttachmentExternalVisible = (taskId: number, attachmentId: number, visible: boolean) =>
  api.patch<{ id: number; external_visible: boolean }>(
    `/tasks/${taskId}/attachments/${attachmentId}/external-visible`,
    { visible },
  ).then((r) => r.data);

export const getMonthlyReport = (year: number) =>
  api.get<MonthlyReport>('/tasks/report/monthly', { params: { year } }).then((r) => r.data);

/** 导出任务清单（含采购/安装明细；金额列按权限由后端决定） */
export async function exportTasks(params: TaskQuery & { filename?: string }): Promise<void> {
  const { filename, ...query } = params;
  const response = await api.get('/tasks/export', { params: query, responseType: 'blob' });
  downloadBlob(await ensureBlobIsFile(response.data as Blob), filename || '协作需求清单.xlsx');
}

/** 导出月度成本汇总表 */
export async function exportMonthlyReport(year: number): Promise<void> {
  const response = await api.get('/tasks/report/monthly/export', {
    params: { year }, responseType: 'blob',
  });
  downloadBlob(
    await ensureBlobIsFile(response.data as Blob),
    `协作需求月度汇总_${year}.xlsx`,
  );
}

/**
 * 附件访问地址：/uploads 由后端中间件校验，页面元素无法携带 Authorization 头，
 * 因此统一附带短期文件令牌 ?ftoken=（与人员照片、文件库的既有做法一致）。
 */
export const taskAttachmentUrl = (filePath: string): string => {
  const token = getFileToken();
  return token ? `${filePath}?ftoken=${encodeURIComponent(token)}` : filePath;
};
