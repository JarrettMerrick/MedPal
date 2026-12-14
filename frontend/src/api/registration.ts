
import client from './client';

export interface WorkTypeOption {
  value: string;
  label: string;
}

export interface RegistrationOptions {
  enabled: boolean;
  work_types: WorkTypeOption[];
  departments: string[];
}

export interface RegistrationPayload {
  employee_id: string;
  name: string;
  password: string;
  work_type: string;
  department: string;
}

export interface RegistrationSubmitResult {
  status: string;
  id: number;
  can_login?: boolean;
  last_reject_reason: string | null;
}

export type RegistrationStatus = 'pending' | 'approved' | 'rejected';

export interface RegistrationRequestItem {
  id: number;
  employee_id: string;
  name: string;
  work_type: string;
  department: string;
  status: RegistrationStatus;
  reject_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string | null;
}

export async function getRegistrationOptions(): Promise<RegistrationOptions> {
  const res = await client.get('/public/registration/options');
  return res.data;
}

export async function submitRegistration(payload: RegistrationPayload): Promise<RegistrationSubmitResult> {
  const res = await client.post('/public/registration', payload);
  return res.data;
}

export async function listRegistrationRequests(params: {
  status?: string;
  page?: number;
  page_size?: number;
}): Promise<{ total: number; page: number; page_size: number; items: RegistrationRequestItem[] }> {
  const res = await client.get('/registration-requests', { params });
  return res.data;
}

export async function approveRegistration(id: number): Promise<{ message: string; employee_id: string }> {
  const res = await client.post(`/registration-requests/${id}/approve`);
  return res.data;
}

export async function rejectRegistration(id: number, reason: string): Promise<{ message: string }> {
  const res = await client.post(`/registration-requests/${id}/reject`, { reason });
  return res.data;
}

export async function getRegistrationPendingCount(): Promise<number> {
  const res = await client.get('/registration-requests/pending-count');
  return res.data?.count ?? 0;
}
