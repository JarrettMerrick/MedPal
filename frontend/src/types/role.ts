// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

export interface Permission {
  id: number;
  name: string;
  display_name: string;
  category: string;
  description: string | null;
}

export interface Role {
  id: number;
  name: string;
  display_name: string;
  description: string | null;
  is_system: boolean;
  department_scope: string;   // own / managed / all
  work_type_scope: string;     // all 或 "doctor,nurse" 等
  permissions: Permission[];
  created_at: string | null;
  updated_at: string | null;
}

export interface RoleListResponse {
  total: number;
  items: Role[];
  page: number;
  page_size: number;
}

export interface PermissionCategory {
  category: string;
  category_label: string;
  permissions: Permission[];
}

export interface RoleOption {
  id: number;
  name: string;
  display_name: string;
}

/** 账号权限现状盘点的一行（后端 role_report_service 产出） */
export interface AccountPermissionItem {
  employee_id: string;
  name: string;
  department: string;
  is_active: boolean;
  primary_role: string;
  role_names: string[];
  role_display_names: string[];
  permission_count: number;
  permission_names: string[];
  department_scope: string;
  department_scope_label: string;
  has_portal_account: boolean;
  portal_username: string;
  portal_roles: string;
  portal_active: boolean;
  issues: string[];
  issue_labels: string[];
}

export interface AccountPermissionSummary {
  total: number;
  inactive: number;
  with_portal_account: number;
  issue_counts: Record<string, number>;
}

export interface AccountPermissionReport {
  summary: AccountPermissionSummary;
  items: AccountPermissionItem[];
}
