
export interface RoleBrief {
  id: number;
  name: string;
  display_name: string;
}

export interface UserInfo {
  employee_id: string;
  name: string;
  role: string;
  roles: RoleBrief[];
  department: string | null;
  user_type: string;
  must_change_password: boolean;
  permissions: string[];
  managed_departments: string[];
  work_type_scope: string;
  department_scope: string;
  has_staff_record?: boolean;
  review_status?: 'pending' | 'approved' | 'rejected';
}

export interface UserItem {
  employee_id: string;
  name: string;
  role: string;
  roles?: RoleBrief[];
  role_id?: number | null;
  department: string | null;
  user_type: string;
  is_active: boolean;
  must_change_password: boolean;
  is_last_super_admin?: boolean;
}

export interface UserListResponse {
  total: number;
  items: UserItem[];
  page: number;
  page_size: number;
}

export interface LoginResponse {
  access_token: string;
  refresh_token?: string;
  file_token: string;
  token_type: string;
  user: UserInfo;
}
