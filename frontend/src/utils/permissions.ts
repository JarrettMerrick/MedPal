
import type { UserInfo } from '../types/user';

export const PERM_STAFF_VIEW = 'staff.view';
export const PERM_STAFF_CREATE = 'staff.create';
export const PERM_STAFF_EDIT = 'staff.edit';
export const PERM_STAFF_DELETE = 'staff.delete';
export const PERM_STAFF_STATUS = 'staff.status';
export const PERM_STAFF_APPROVE = 'staff.approve';
export const PERM_STAFF_PHOTO_UPLOAD = 'staff.photo_upload';
export const PERM_STAFF_VIEW_HISTORY = 'staff.view_history';
export const PERM_STAFF_COPY_DETAIL = 'staff.copy_detail';
export const PERM_DEPT_VIEW = 'department.view';
export const PERM_DEPT_CREATE = 'department.create';
export const PERM_DEPT_EDIT = 'department.edit';
export const PERM_DEPT_DELETE = 'department.delete';
export const PERM_DEPT_VIEW_HISTORY = 'department.view_history';
export const PERM_DEPT_COPY_DETAIL = 'department.copy_detail';
export const PERM_REGULATION_VIEW = 'regulation.view';
export const PERM_REGULATION_CREATE = 'regulation.create';
export const PERM_REGULATION_EDIT = 'regulation.edit';
export const PERM_REGULATION_DELETE = 'regulation.delete';
export const PERM_SIGNAGE_VIEW = 'signage.view';
export const PERM_SIGNAGE_OVERVIEW = 'signage.overview';
export const PERM_SIGNAGE_CREATE = 'signage.create';
export const PERM_SIGNAGE_EDIT = 'signage.edit';
export const PERM_SIGNAGE_DELETE = 'signage.delete';
export const PERM_SIGNAGE_EXPORT = 'signage.export';
export const PERM_SIGNAGE_FLOORPLAN = 'signage.floorplan';
export const PERM_SIGNAGE_MARKER = 'signage.marker';          
export const PERM_SIGNAGE_ALERT = 'signage.alert';            
export const PERM_SIGNAGE_INSPECTION = 'signage.inspection';  
export const PERM_SIGNAGE_REPAIR = 'signage.repair';          
export const PERM_SIGNAGE_CAMPUS = 'signage.campus';          
export const PERM_SIGNAGE_CATEGORY = 'signage.category';      
export const PERM_SIGNAGE_SUPPLIER = 'signage.supplier';      
export const PERM_FILE_VIEW = 'file.view';                    
export const PERM_FILE_UPLOAD = 'file.upload';                
export const PERM_FILE_EDIT = 'file.edit';                    
export const PERM_FILE_DELETE = 'file.delete';                
export const PERM_FILE_VIEW_ALL = 'file.view_all';            
export const PERM_USER_VIEW = 'user.view';
export const PERM_USER_CREATE = 'user.create';
export const PERM_USER_EDIT = 'user.edit';
export const PERM_USER_DELETE = 'user.delete';
export const PERM_USER_RESET_PWD = 'user.reset_password';
export const PERM_USER_APPROVE = 'user.approve';
export const PERM_ROLE_VIEW = 'role.view';
export const PERM_ROLE_CREATE = 'role.create';
export const PERM_ROLE_EDIT = 'role.edit';
export const PERM_ROLE_DELETE = 'role.delete';
export const PERM_DATA_EXPORT = 'data.export';
export const PERM_DATA_IMPORT = 'data.import';
export const PERM_SYSTEM_CONFIG = 'system.config';
export const PERM_SYSTEM_BACKUP = 'system.backup';
export const PERM_SYSTEM_AUDIT = 'system.audit';
export const PERM_CARD_UPLOAD = 'card.upload';
export const PERM_STAFF_VIEW_RESIGNED = 'staff.view_resigned';
export const PERM_MESSAGE_VIEW = 'message.view';
export const PERM_MESSAGE_SEND = 'message.send';
export const PERM_MESSAGE_BROADCAST = 'message.broadcast';
export const PERM_FEATURE_ACCESS = 'feature.access';
export const PERM_FEATURE_NOTIFICATION = 'feature.notification';
export const PERM_TASK_VIEW = 'task.view';                 
export const PERM_TASK_CREATE = 'task.create';             
export const PERM_TASK_EDIT = 'task.edit';                 
export const PERM_TASK_STATUS = 'task.status';             
export const PERM_TASK_PURCHASE = 'task.purchase';         
export const PERM_TASK_INSTALL = 'task.install';           
export const PERM_TASK_VIEW_AMOUNT = 'task.view_amount';   
export const PERM_TASK_DELETE = 'task.delete';             
export const PERM_TASK_VIEW_ALL = 'task.view_all';
export const PERM_PROMO_VIEW = 'promo.view';
export const PERM_PROMO_MANAGE = 'promo.manage';

export function isTaskManager(user: UserInfo | null): boolean {
  return hasPermission(user, PERM_TASK_VIEW_ALL);
}



export function hasPermission(user: UserInfo | null, permissionName: string): boolean {
  if (!user) return false;
  return user.permissions?.includes(permissionName) ?? false;
}

export function hasAnyPermission(user: UserInfo | null, ...permissionNames: string[]): boolean {
  if (!user) return false;
  return permissionNames.some((name) => hasPermission(user, name));
}

export function hasRoleOrPermission(user: UserInfo | null, roles: string[], ...permissionNames: string[]): boolean {
  if (!user) return false;
  const owned = user.roles?.length ? user.roles.map((r) => r.name) : [user.role];
  if (owned.some((name) => roles.includes(name))) return true;
  return hasAnyPermission(user, ...permissionNames);
}

export function hasAnyRole(user: UserInfo | null, ...roleNames: string[]): boolean {
  if (!user) return false;
  const owned = user.roles?.length ? user.roles.map((r) => r.name) : [user.role];
  return owned.some((name) => roleNames.includes(name));
}
