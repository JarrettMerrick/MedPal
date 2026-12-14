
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
  status_group?: 'all' | 'active' | 'completed' | 'cancelled';
  urgency?: string;
  overdue?: boolean;
  applicant?: string;
  owner?: string;
  task_type?: string;
  keyword?: string;
  demand_from?: string;
  demand_to?: string;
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

export const getOwnerOptions = (keyword?: string, limit = 200) =>
  api.get<MemberOption[]>('/tasks/owner-options', { params: { keyword, limit } }).then((r) => r.data);

export const getPurchaserOptions = (keyword?: string, limit = 200) =>
  api.get<MemberOption[]>('/tasks/purchaser-options', { params: { keyword, limit } }).then((r) => r.data);

export interface TaskCreatePayload {
  oa_no?: string | null;
  title: string;
  task_type?: string | null;
  requirement?: string | null;
  need_production?: boolean;
  production_spec?: string | null;
  applicant_user_id?: string | null;
  owner_user_id?: string | null;
  member_ids?: string[];
  demand_date?: string | null;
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
  material_req_no?: string | null;
  purchase_owner?: string | null;
  items: PurchaseItem[];
}

export interface DesignFileReviewDecision {
  attachment_id: number;
  result: 'approved' | 'rejected';
  remark?: string | null;
}

export const changeTaskStatus = (
  id: number,
  toStatus: string,
  options?: {
    remark?: string | null;
    purchase?: PurchasePayload;
    install?: { items: InstallItem[] };
    pr_no?: string | null;
    supplier_name?: string | null;
    skip_review?: boolean;
    design_file_reviews?: DesignFileReviewDecision[];
  },
) =>
  api.post<{ message: string }>(`/tasks/${id}/status`, { to_status: toStatus, ...(options || {}) })
    .then((r) => r.data);


export const saveInstall = (id: number, items: InstallItem[]) =>
  api.put<{ message: string }>(`/tasks/${id}/install`, { items }).then((r) => r.data);


export const addTaskFileRefs = (id: number, fileIds: number[], note?: string | null) =>
  api.post<{ message: string; added: number }>(`/tasks/${id}/file-refs`, { file_ids: fileIds, note })
    .then((r) => r.data);

export const deleteTaskFileRef = (taskId: number, refId: number) =>
  api.delete<{ message: string }>(`/tasks/${taskId}/file-refs/${refId}`).then((r) => r.data);

export const uploadTaskAttachment = (
  id: number,
  file: File,
  purpose: 'attachment' | 'review_shot' | 'design_file' | 'acceptance_image' = 'attachment',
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


export interface TaskUploadInit {
  upload_id: string;
  chunk_size: number;
  total_chunks: number;
  received_chunks: number[];
}

export interface TaskUploadStatus {
  upload_id: string;
  chunk_size: number;
  total_chunks: number;
  received_chunks: number[];
  progress: number;
  status: string;
}

export const initTaskAttachmentUpload = (
  taskId: number, fileName: string, fileSize: number, purpose: string,
) => {
  const form = new FormData();
  form.append('file_name', fileName);
  form.append('file_size', String(fileSize));
  form.append('purpose', purpose);
  return uploadApi.post<TaskUploadInit>(`/tasks/${taskId}/attachments/init`, form).then((r) => r.data);
};

export const getTaskAttachmentUploadStatus = (taskId: number, uploadId: string) =>
  uploadApi
    .get<TaskUploadStatus>(`/tasks/${taskId}/attachments/upload/${uploadId}`)
    .then((r) => r.data);

export const uploadTaskAttachmentChunk = (
  taskId: number, uploadId: string, chunkIndex: number, chunk: Blob,
  onChunkProgress?: (loadedInChunk: number, totalInChunk: number) => void,
) => {
  const form = new FormData();
  form.append('file', chunk, `chunk_${chunkIndex}`);
  return uploadApi
    .post(`/tasks/${taskId}/attachments/upload/${uploadId}/chunk/${chunkIndex}`, form, {
      onUploadProgress: onChunkProgress
        ? (event) => onChunkProgress(event.loaded, event.total || chunk.size)
        : undefined,
    })
    .then((r) => r.data);
};

export const completeTaskAttachmentUpload = (taskId: number, uploadId: string) =>
  uploadApi
    .post<{ id: number; file_name: string; file_path: string; purpose?: string }>(
      `/tasks/${taskId}/attachments/upload/${uploadId}/complete`,
    )
    .then((r) => r.data);


export const getMonthlyReport = (year: number) =>
  api.get<MonthlyReport>('/tasks/report/monthly', { params: { year } }).then((r) => r.data);

export async function exportTasks(params: TaskQuery & { filename?: string }): Promise<void> {
  const { filename, ...query } = params;
  const response = await api.get('/tasks/export', { params: query, responseType: 'blob' });
  downloadBlob(await ensureBlobIsFile(response.data as Blob), filename || '协作需求清单.xlsx');
}

export async function exportMonthlyReport(year: number): Promise<void> {
  const response = await api.get('/tasks/report/monthly/export', {
    params: { year }, responseType: 'blob',
  });
  downloadBlob(
    await ensureBlobIsFile(response.data as Blob),
    `协作需求月度汇总_${year}.xlsx`,
  );
}

export const taskAttachmentUrl = (filePath: string): string => {
  const token = getFileToken();
  return token ? `${filePath}?ftoken=${encodeURIComponent(token)}` : filePath;
};
