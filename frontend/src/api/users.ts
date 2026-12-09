// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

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
  /** 服务端随机生成的明文新密码，管理员需转告使用者 */
  password: string;
}

export const resetPassword = (employee_id: string) =>
  api.post<ResetPasswordResult>(`/users/${employee_id}/reset-password`).then((r) => r.data);

export const deleteUser = (employee_id: string) =>
  api.delete(`/users/${employee_id}`).then((r) => r.data);

// [移除 2026-11-30] updateUserPortalAccess / PortalAccessResult：
// MFRP 外网协作站下线，后端 /users/{id}/portal-access 端点已删除。

export const batchCreateFromStaff = () =>
  api.post<{ created: number; skipped: number; message: string }>('/users/batch-create-from-staff').then((r) => r.data);
