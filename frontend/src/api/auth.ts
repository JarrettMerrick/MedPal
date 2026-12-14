
import api from './client';
import type { LoginResponse, UserItem } from '../types/user';

export const login = (employee_id: string, password: string, remember_me: boolean = false) =>
  api.post<LoginResponse>('/auth/login', { employee_id, password, remember_me }).then((r) => r.data);

export interface DemoAccount {
  employee_id: string;
  name: string;
  role_label: string;
  description: string;
}

export const getDemoAccounts = () =>
  api
    .get<{ enabled: boolean; accounts: DemoAccount[] }>('/auth/demo-accounts')
    .then((r) => r.data);

export const demoLogin = (employee_id: string) =>
  api.post<LoginResponse>('/auth/demo-login', { employee_id }).then((r) => r.data);

export interface ChangePasswordResponse {
  message: string;
  access_token?: string;
  file_token?: string;
  token_type?: string;
}

export const changePassword = (old_password: string, new_password: string) =>
  api
    .post<ChangePasswordResponse>('/auth/change-password', { old_password, new_password })
    .then((r) => r.data);

export const getMe = () => api.get('/auth/me').then((r) => r.data);

export const updateProfile = (data: {
  name?: string;
  department?: string;
  education?: string;
  title?: string;
  position?: string;
  expertise_short?: string;
  expertise_standard?: string;
  social_appointments?: string;
  honors?: string;
  remarks?: string;
}) =>
  api.put<UserItem>('/auth/profile', data).then((r) => r.data);

export const logout = (refresh_token?: string, access_token?: string) =>
  api.post('/auth/logout', { refresh_token, access_token });
