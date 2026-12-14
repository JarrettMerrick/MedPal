

export interface TaskMember {
  user_id: string;
  name: string;
  member_role: string;
}

export interface PurchaseItem {
  id?: number;
  item_name: string;
  spec?: string | null;
  craft?: string | null;
  quantity?: number | null;
  remark?: string | null;
}

export interface InstallItem {
  id?: number;
  item_name: string;
  unit_price?: number | null;
  amount?: number | null;
  quantity?: number | null;
  remark?: string | null;
}

export interface TaskAttachment {
  id: number;
  file_name: string;
  file_path: string;
  file_size?: number | null;
  content_type?: string | null;
  uploader_id?: string | null;
  purpose?: string | null;
  source?: 'manual' | 'external' | string;
  external_uploader?: string | null;
  external_visible?: boolean;
  review_status?: 'pending' | 'approved' | 'rejected' | null;
  review_status_label?: string | null;
  review_remark?: string | null;
  review_round?: number | null;
  reviewed_at?: string | null;
  created_at?: string | null;
}

export interface DesignFileSummary {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
}

export interface TaskFileRef {
  id: number;
  file_id: number;
  note?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  name?: string | null;
  file_ext?: string | null;
  file_size?: number | null;
  is_standard?: boolean;
  category_name?: string | null;
  is_deleted?: boolean | null;
  missing?: boolean;
}

export interface TaskTimelineItem {
  id: number;
  from_status?: string | null;
  to_status: string;
  from_status_label?: string | null;
  to_status_label: string;
  operator_id?: string | null;
  operator_name?: string | null;
  remark?: string | null;
  created_at?: string | null;
}

export interface DesignTask {
  id: number;
  oa_no: string;
  source?: 'manual' | 'external' | string;
  external_no?: string | null;
  external_submitter?: string | null;
  external_visible?: boolean;
  title: string;
  task_type?: string | null;
  has_oa?: boolean;
  task_type_label?: string | null;
  need_production?: boolean;
  production_spec?: string | null;
  requirement?: string | null;
  status: string;
  status_label: string;
  urgency: string;
  urgency_label: string;
  is_overdue: boolean;
  seq?: number | null;
  queue_no?: string | null;
  queue_ahead?: number | null;
  demand_date?: string | null;
  workdays_left?: number | null;
  created_at?: string | null;
  planned_finish_date?: string | null;
  estimated_finish_date?: string | null;
  estimated: boolean;
  applicant_user_id?: string | null;
  applicant_name?: string | null;
  owner_user_id?: string | null;
  owner_name?: string | null;
  creator_user_id?: string | null;
  member_count?: number;
  remark?: string | null;
  purchase_no?: string | null;
  purchase_owner?: string | null;
  purchase_owner_name?: string | null;
  material_req_no?: string | null;
  pr_no?: string | null;
  supplier_name?: string | null;
  supplier_contact?: string | null;
  supplier_phone?: string | null;
  install_total?: number | null;
  cancel_reason?: string | null;
  cancelled_by?: string | null;
  updated_at?: string | null;

  file_refs?: TaskFileRef[];
  members?: TaskMember[];
  purchase_items?: PurchaseItem[];
  install_items?: InstallItem[];
  attachments?: TaskAttachment[];
  design_file_summary?: DesignFileSummary | null;
  timeline?: TaskTimelineItem[];
  status_times?: Record<string, string | null>;
}

export interface TaskListResponse {
  items: DesignTask[];
  total: number;
  page: number;
  page_size: number;
  estimate_hint?: string;
  amount_visible: boolean;
}

export interface TaskOverview {
  queued: number;
  active: number;
  purchasing: number;
  installed: number;
  critical: number;
  overdue: number;
  open_total: number;
}

export interface TaskDashboardResponse {
  mine: { items: DesignTask[]; total: number };
  overview: TaskOverview | null;
  estimate_hint?: string;
}

export interface MemberOption {
  employee_id: string;
  name: string;
  department?: string | null;
}

export interface MonthlyRow {
  month: number;
  task_count: number;
  item_count: number;
  install_total: number | null;
}

export interface MonthlyItemRow {
  item_name: string;
  quantity: number;
  amount: number | null;
  count: number;
}

export interface MonthlyReport {
  year: number;
  months: MonthlyRow[];
  total: { task_count: number; item_count: number; install_total: number | null };
  items: MonthlyItemRow[];
  amount_visible: boolean;
}
