

import api from './client';
import { downloadBlob, ensureBlobIsFile } from '../utils/fileUtils';

export interface SystemLogItem {
  id: number;
  timestamp: string;
  level: string;
  level_label: string;
  category: string;
  category_label: string;
  operator: string | null;
  operator_name: string;
  content: string;
  ip_address: string;
  details: string | null;
}

export interface SystemLogParams {
  page?: number;
  page_size?: number;
  category?: string;
  level?: string;
  keyword?: string;
  start_date?: string;
  end_date?: string;
}

export const getSystemLogs = (params: SystemLogParams) =>
  api.get<{ items: SystemLogItem[]; total: number; page: number; page_size: number }>(
    '/audit/system-logs', { params }
  ).then((r) => r.data);

export const exportSystemLogs = async (
  params: Omit<SystemLogParams, 'page' | 'page_size'>,
): Promise<void> => {
  const r = await api.get('/audit/system-logs/export', { params, responseType: 'blob' });
  const blob = await ensureBlobIsFile(r.data as Blob);
  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  downloadBlob(blob, `系统日志_${datePart}.xlsx`);
};

export const cleanupSystemLogs = (days: number = 90) =>
  api.delete<{ message: string; deleted: number }>('/audit/system-logs/cleanup', { params: { days } }).then((r) => r.data);
