
import api from './client';

export interface UserDepartmentScopeItem {
  id: number;
  employee_id: string;
  department_id: number;
  department_name: string;
  created_at: string;
}

export interface UserDepartmentScopeListResponse {
  items: UserDepartmentScopeItem[];
  total: number;
}

export const getUserDepartmentScope = (employeeId: string) =>
  api.get<UserDepartmentScopeListResponse>(`/user-department-scope/${employeeId}`).then((r) => r.data);

export const addUserDepartmentScope = (employeeId: string, departmentId: number) =>
  api.post<UserDepartmentScopeItem>(`/user-department-scope/${employeeId}`, { department_id: departmentId }).then((r) => r.data);

export const deleteUserDepartmentScope = (employeeId: string, scopeId: number) =>
  api.delete(`/user-department-scope/${employeeId}/${scopeId}`).then((r) => r.data);

export const updateUserDepartmentScope = (employeeId: string, departmentIds: number[]) =>
  api.put<UserDepartmentScopeListResponse>(`/user-department-scope/${employeeId}`, { department_ids: departmentIds }).then((r) => r.data);

export const getManagedDepartments = () =>
  api.get<string[]>('/user-department-scope/managed-by-me').then((r) => r.data);