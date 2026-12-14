
import api from './client';
import { ensureBlobIsFile } from '../utils/fileUtils';
import type {
  Regulation, RegulationCategory, RegulationHistory, RegulationListResponse, RegulationSourceOption,
} from '../types/regulation';


export const getCategories = () =>
  api.get<RegulationCategory[]>('/regulations/categories').then(r => r.data);

export const createCategory = (name: string, code: string) =>
  api.post<RegulationCategory>('/regulations/categories', { name, code }).then(r => r.data);

export const updateCategory = (id: number, data: { name?: string; code?: string }) =>
  api.put<RegulationCategory>(`/regulations/categories/${id}`, data).then(r => r.data);

export const deleteCategory = (id: number) =>
  api.delete(`/regulations/categories/${id}`).then(r => r.data);


export const getRegulations = (params: { keyword?: string; category_id?: number; page?: number; page_size?: number }) =>
  api.get<RegulationListResponse>('/regulations', { params }).then(r => r.data);

export const getRegulation = (id: number) =>
  api.get<Regulation>(`/regulations/${id}`).then(r => r.data);


export const getRegulationSourceOptions = (keyword?: string) =>
  api.get<{ items: RegulationSourceOption[] }>('/regulations/source-options', {
    params: keyword ? { keyword } : undefined,
  }).then(r => r.data.items);

export const listRegulationReviews = (params: { status?: string; page?: number; page_size?: number }) =>
  api.get<RegulationListResponse>('/regulations/review-items', { params }).then(r => r.data);

export const getRegulationReviewPendingCount = () =>
  api.get<{ count: number }>('/regulations/review-items/pending-count').then(r => r.data.count);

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


export const getRegulationHistory = (id: number) =>
  api.get<RegulationHistory[]>(`/regulations/${id}/history`).then(r => r.data);

export const getRegulationHistoryDetail = (regulationId: number, historyId: number) =>
  api.get<RegulationHistory>(`/regulations/${regulationId}/history/${historyId}`).then(r => r.data);


export async function previewRegulationFile(regulationId: number, fileId: number): Promise<string> {
  const response = await api.get(`/regulations/${regulationId}/files/${fileId}/preview`, {
    responseType: 'blob',
    timeout: 60000,
  });
  return URL.createObjectURL(await ensureBlobIsFile(response.data as Blob));
}

export async function fetchRegulationFileCover(regulationId: number, fileId: number): Promise<string> {
  const response = await api.get(`/regulations/${regulationId}/files/${fileId}/cover`, {
    responseType: 'blob',
    timeout: 60000,
  });
  return URL.createObjectURL(await ensureBlobIsFile(response.data as Blob));
}
