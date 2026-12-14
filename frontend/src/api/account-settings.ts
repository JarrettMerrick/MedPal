
import client from './client';

export interface DepartmentResetOption {
  name: string;
  resettable_user_count: number;
}

export interface AccountSettings {
  default_password_template: string;
  default_password_template_effective: string;
  password_preview: string;
  registration_enabled: boolean;
  resettable_user_count: number;
  super_admin_count: number;
  departments: DepartmentResetOption[];
  unassigned_user_count: number;
}

export interface ResetTask {
  task_id: number;
  status: 'running' | 'completed' | 'failed';
  total: number;
  processed: number;
  inactive_count: number;
  super_admin_excluded: number;
  unassigned_excluded: number;
  departments: string[];
  is_all_departments: boolean;
  password_rule: string;
  is_uniform: boolean;
  uniform_password: string | null;
  self_included: boolean;
  message: string | null;
  error: string | null;
  created_at: string | null;
  finished_at: string | null;
}

export async function getAccountSettings(): Promise<AccountSettings> {
  const res = await client.get('/account-settings');
  return res.data;
}

export async function resetAllPasswords(
  password: string,
  departments: string[] = [],
): Promise<ResetTask> {
  const res = await client.post('/account-settings/reset-all-passwords', {
    password,
    departments,
  });
  return res.data;
}

export async function getResetTask(taskId: number): Promise<ResetTask> {
  const res = await client.get(`/account-settings/reset-all-passwords/status/${taskId}`);
  return res.data.task;
}

export async function getLatestResetTask(): Promise<ResetTask | null> {
  const res = await client.get('/account-settings/reset-all-passwords/status');
  return res.data.task ?? null;
}
