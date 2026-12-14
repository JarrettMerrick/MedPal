
import api from './client';
import type { Staff, StaffListResponse } from '../types/staff';

export const getStaffList = (params: {
  page?: number;
  page_size?: number;
  search?: string;
  department?: string;
  work_type?: string;
  status?: string;
}): Promise<StaffListResponse> =>
  api.get('/staff', { params }).then((r) => r.data);

export const getResignedStaff = (params: {
  page?: number;
  page_size?: number;
  search?: string;
  work_type?: string;
  scope?: 'active' | 'archived' | 'all';
}): Promise<StaffListResponse> =>
  api.get('/staff/resigned', { params }).then((r) => r.data);

export const getStaff = (employee_id: string): Promise<Staff> =>
  api.get(`/staff/${employee_id}`).then((r) => r.data);

export const createStaff = (data: Omit<Staff, 'status' | 'updated_by' | 'updated_at' | 'front_photo' | 'side_photo'>): Promise<Staff> =>
  api.post('/staff', data).then((r) => r.data);

export const updateStaff = (employee_id: string, data: Partial<Staff>): Promise<Staff> =>
  api.put(`/staff/${employee_id}`, data).then((r) => r.data);

export const deleteStaff = (employee_id: string): Promise<void> =>
  api.delete(`/staff/${employee_id}`).then((r) => r.data);

export const updateStaffStatus = (
  employee_id: string,
  status: 'active' | 'resigned',
  reason?: string,
): Promise<{ message: string; status: string }> =>
  api.put(`/staff/${employee_id}/status`, null, { params: { status, ...(reason ? { reason } : {}) } }).then((r) => r.data);

export const getDepartmentCategory = (work_type: string): Promise<{ category: string }> =>
  api.get('/staff/department-category', { params: { work_type } }).then((r) => r.data);
