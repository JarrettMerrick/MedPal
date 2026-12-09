// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

import api from './client';
import { ensureBlobIsFile } from '../utils/fileUtils';
import type {
  Regulation, RegulationCategory, RegulationHistory, RegulationListResponse, RegulationSourceOption,
} from '../types/regulation';

// ==================== 类别管理 ====================

export const getCategories = () =>
  api.get<RegulationCategory[]>('/regulations/categories').then(r => r.data);

export const createCategory = (name: string, code: string) =>
  api.post<RegulationCategory>('/regulations/categories', { name, code }).then(r => r.data);

export const updateCategory = (id: number, data: { name?: string; code?: string }) =>
  api.put<RegulationCategory>(`/regulations/categories/${id}`, data).then(r => r.data);

export const deleteCategory = (id: number) =>
  api.delete(`/regulations/categories/${id}`).then(r => r.data);

// ==================== 制度管理 ====================

export const getRegulations = (params: { keyword?: string; category_id?: number; page?: number; page_size?: number }) =>
  api.get<RegulationListResponse>('/regulations', { params }).then(r => r.data);

export const getRegulation = (id: number) =>
  api.get<Regulation>(`/regulations/${id}`).then(r => r.data);

// ==================== [新增 2026-11-05] 制度来源与审核 ====================

/** 制度来源人下拉选项（在职账号，按工号/姓名搜索） */
export const getRegulationSourceOptions = (keyword?: string) =>
  api.get<{ items: RegulationSourceOption[] }>('/regulations/source-options', {
    params: keyword ? { keyword } : undefined,
  }).then(r => r.data.items);

/** 我的制度审核清单（来源人视角；超级管理员可见全部） */
export const listRegulationReviews = (params: { status?: string; page?: number; page_size?: number }) =>
  api.get<RegulationListResponse>('/regulations/review-items', { params }).then(r => r.data);

/** 待我确认的制度数量（信息审核菜单角标） */
export const getRegulationReviewPendingCount = () =>
  api.get<{ count: number }>('/regulations/review-items/pending-count').then(r => r.data.count);

/** 制度来源人审核：approve 通过并发布 / reject 驳回 */
export const reviewRegulation = (id: number, decision: 'approve' | 'reject', comment?: string) =>
  api.post<{ message: string; review_status: string }>(`/regulations/${id}/review`, {
    decision,
    comment: comment || null,
  }).then(r => r.data);

export const createRegulation = (data: Partial<Regulation>) =>
  api.post<Regulation>('/regulations', data).then(r => r.data);

export const updateRegulation = (id: number, data: Partial<Regulation>) =>
  api.put<Regulation>(`/regulations/${id}`, data).then(r => r.data);

export const deleteRegulation = (id: number) =>
  api.delete(`/regulations/${id}`).then(r => r.data);

// ==================== 历史版本管理 ====================

export const getRegulationHistory = (id: number) =>
  api.get<RegulationHistory[]>(`/regulations/${id}/history`).then(r => r.data);

export const getRegulationHistoryDetail = (regulationId: number, historyId: number) =>
  api.get<RegulationHistory>(`/regulations/${regulationId}/history/${historyId}`).then(r => r.data);

// ==================== [新增 2026-11-05] 制度文件预览 ====================

/**
 * 制度文件在线预览：以 blob 取回（走 Bearer 鉴权，不能直接用静态直链），
 * 返回 objectURL，调用方负责 revokeObjectURL。
 */
export async function previewRegulationFile(regulationId: number, fileId: number): Promise<string> {
  const response = await api.get(`/regulations/${regulationId}/files/${fileId}/preview`, {
    responseType: 'blob',
    // [修复 2026-11-05] 制度 PDF 动辄数十 MB，10s 默认超时会先于浏览器加载完成而中断
    timeout: 60000,
  });
  return URL.createObjectURL(await ensureBlobIsFile(response.data as Blob));
}

/** 制度 PDF 首页截图（详情页直接展示）：返回 objectURL，调用方负责释放。 */
export async function fetchRegulationFileCover(regulationId: number, fileId: number): Promise<string> {
  const response = await api.get(`/regulations/${regulationId}/files/${fileId}/cover`, {
    responseType: 'blob',
    // 服务端首次渲染大画幅 PDF 可能超过 10s，放宽超时避免误判为加载失败
    timeout: 60000,
  });
  return URL.createObjectURL(await ensureBlobIsFile(response.data as Blob));
}
