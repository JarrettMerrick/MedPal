
export const ROLE_SUPER_ADMIN = 'admin_manager';  
export const ROLE_ADMIN_MANAGER = 'admin_manager';
export const ROLE_DEPT_MANAGER = 'dept_manager';
export const ROLE_EMPLOYEE = 'employee';
export const ROLE_BRAND_STAFF = 'brand_staff';

export const ROLE_LABELS: Record<string, string> = {
  admin_manager: '超级管理员',
  dept_manager: '科室管理员',
  employee: '职员',
  brand_staff: '品牌部员工',
};

export const ROLE_COLORS: Record<string, string> = {
  admin_manager: 'bg-red-50 text-red-600',
  dept_manager: 'bg-[#ED7B2F]/10 text-[#ED7B2F]',
  employee: 'bg-gray-100 text-gray-600',
  brand_staff: 'bg-[#1677FF]/10 text-[#1677FF]',
};

export function getRoleLabel(role: string): string {
  return ROLE_LABELS[role] || role;
}

export function getRoleColor(role: string): string {
  return ROLE_COLORS[role] || 'bg-gray-100 text-gray-600';
}
