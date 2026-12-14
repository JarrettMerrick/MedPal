
import api from './client';
import type { UserListResponse } from '../types/user';

export const getUsers = (params: { page?: number; page_size?: number; search?: string; role?: string; has_profile?: string }) =>
  api.get<UserListResponse>('/users', { params }).then((r) => r.data);

export const createUser = (data: Record<string, unknown>) =>
  api.post('/users', data).then((r) => r.data);

export const updateUser = (employee_id: string, data: Record<string, unknown>) =>
  api.put(`/users/${employee_id}`, data).then((r) => r.data);

export interface ResetPasswordResult {
  message: string;
  password: string;
}

export const resetPassword = (employee_id: string) =>
  api.post<ResetPasswordResult>(`/users/${employee_id}/reset-password`).then((r) => r.data);

export const deleteUser = (employee_id: string) =>
  api.delete(`/users/${employee_id}`).then((r) => r.data);


export const batchCreateFromStaff = () =>
  api.post<{ created: number; skipped: number; message: string }>('/users/batch-create-from-staff').then((r) => r.data);
