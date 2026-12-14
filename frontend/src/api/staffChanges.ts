
import client from './client';

export type StaffChangeStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface StaffChangeItem {
  id: number;
  employee_id: string;
  staff_name: string | null;
  department: string | null;
  change_summary: string | null;
  changed_fields: string[];
  changed_labels: string[];
  review_level: 'none' | 'dept' | 'admin';
  level_label: string;
  status: StaffChangeStatus;
  source: 'self' | 'admin' | 'photo';
  submitted_by: string;
  submitted_by_name: string | null;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  reject_reason: string | null;
  review_note: string | null;
  rolled_back: boolean;
  rollback_note: string | null;
  conflict_fields: string[];
  reminded_at: string | null;
  escalated_at: string | null;
  can_review: boolean;
}

export interface StaffChangeListResult {
  total: number;
  page: number;
  page_size: number;
  items: StaffChangeItem[];
}

export async function listStaffChanges(params: {
  status?: string;
  page?: number;
  page_size?: number;
}): Promise<StaffChangeListResult> {
  const res = await client.get('/staff-changes', { params });
  return res.data;
}

export async function getStaffChangePendingCount(): Promise<number> {
  const res = await client.get('/staff-changes/pending-count');
  return res.data?.count ?? 0;
}

export async function listMyStaffChanges(params: {
  status?: string;
  page?: number;
  page_size?: number;
}): Promise<StaffChangeListResult> {
  const res = await client.get('/staff-changes/mine', { params });
  return res.data;
}

export async function approveStaffChange(id: number): Promise<{
  message: string;
  applied_deferred: string[];
  conflict_fields: string[];
}> {
  const res = await client.post(`/staff-changes/${id}/approve`);
  return res.data;
}

export async function rejectStaffChange(id: number, reason: string): Promise<{
  message: string;
  rolled_back: string[];
  conflict_fields: string[];
}> {
  const res = await client.post(`/staff-changes/${id}/reject`, { reason });
  return res.data;
}

export async function cancelStaffChange(id: number): Promise<{ message: string; rolled_back: string[] }> {
  const res = await client.post(`/staff-changes/${id}/cancel`);
  return res.data;
}

export async function listStaffChangesByStaff(employeeId: string): Promise<{
  total: number;
  items: StaffChangeItem[];
}> {
  const res = await client.get(`/staff-changes/by-staff/${employeeId}`);
  return res.data;
}
