
export interface Staff {
  employee_id: string;
  name: string;
  work_type: 'doctor' | 'nurse' | 'technician' | 'admin';
  education: string | null;
  title: string | null;
  department: string | null;
  position: string | null;
  expertise_short: string | null;
  expertise_standard: string | null;
  social_appointments: string | null;
  honors: string | null;
  remarks: string | null;
  front_photo: string | null;
  side_photo: string | null;
  status: 'active' | 'resigned';
  resigned_at?: string | null;
  resign_reason?: string | null;
  resigned_by?: string | null;
  updated_by: string | null;
  updated_at: string | null;
  pending_change?: StaffPendingBadge | null;
}

export interface StaffPendingBadge {
  count: number;
  id: number;
  review_level: 'none' | 'dept' | 'admin';
  level_label: string;
  change_summary: string | null;
  changed_labels: string[];
  submitted_by_name: string | null;
  submitted_at: string | null;
  escalated: boolean;
}

export interface StaffListResponse {
  total: number;
  items: Staff[];
  page: number;
  page_size: number;
  stats?: {
    total: number;          
    in_archive: number;     
    archived: number;       
    retention_days: number; 
    cutoff: string;         
    scope: string;
  } | null;
}

export const WORK_TYPE_OPTIONS = [
  { value: 'doctor', label: '医生' },
  { value: 'nurse', label: '护士' },
  { value: 'technician', label: '技师' },
  { value: 'admin', label: '行政' },
] as const;

export const WORK_TYPE_LABELS: Record<string, string> = {
  doctor: '医生',
  nurse: '护士',
  technician: '技师',
  admin: '行政',
};

export const WORK_TYPE_COLOR: Record<string, string> = {
  doctor: 'blue',
  nurse: 'magenta',
  technician: 'purple',
  admin: 'gold',
};

export const WORK_TYPE_HEX: Record<string, string> = {
  doctor: '#1677ff',      
  nurse: '#eb2f96',       
  technician: '#722ed1',  
  admin: '#faad14',       
};

export const WORK_TYPE_DEPT_CATEGORY: Record<string, string> = {
  doctor: '临床专科',
  nurse: '护理病区',
  technician: '临床专科',
  admin: '行政科室',
};

export const DEPT_CATEGORY_HEX: Record<string, string> = {
  '临床专科': '#1677ff',  
  '护理病区': '#eb2f96',  
  '行政科室': '#faad14',  
};

export const TITLE_OPTIONS_BY_WORK_TYPE: Record<string, string[]> = {
  doctor: ['主任医师', '副主任医师', '主治医师', '住院医师'],
  technician: ['主任技师', '副主任技师', '主管技师', '技师', '技士'],
  nurse: ['主任护师', '副主任护师', '主管护师', '护师', '护士'],
  admin: ['高级行政专员', '行政专员', '行政助理'],
};
