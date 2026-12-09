// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/** 协作需求排期：前端类型定义（与 backend/app/schemas/task.py 对齐） */

export interface TaskMember {
  user_id: string;
  name: string;
  /** applicant 申请人 / related 相关人 */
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
  /** 单价与金额仅在有 task.view_amount 权限时返回 */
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
  /**
   * [新增 2026-10-20] 附件用途：'attachment' 普通附件 / 'review_shot' 审核聊天截图。
   * 审核截图在详情页单独展示，不混入普通附件列表。
   */
  purpose?: string | null;
  /** [新增 2026-10-30] 是否允许随 baseline 下发到外网（审核截图恒为 false） */
  source?: 'manual' | 'external' | string;
  external_uploader?: string | null;
  external_visible?: boolean;
  /** [新增 2026-11-04] 设计文件逐份审核状态：pending / approved / rejected（非设计文件为 null） */
  review_status?: 'pending' | 'approved' | 'rejected' | null;
  review_status_label?: string | null;
  /** 退回原因 */
  review_remark?: string | null;
  /** 审核轮次（同一文件多轮退回时递增） */
  review_round?: number | null;
  reviewed_at?: string | null;
  created_at?: string | null;
}

/** [新增 2026-11-04] 设计文件审核汇总 */
export interface DesignFileSummary {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
}

/** 任务关联的文件库文件（"关联附件"：引用式，不复制文件） */
export interface TaskFileRef {
  id: number;
  file_id: number;
  note?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  /** 文件库中的显示名（missing=true 时为 null） */
  name?: string | null;
  file_ext?: string | null;
  file_size?: number | null;
  is_standard?: boolean;
  category_name?: string | null;
  /** 文件已进回收站（true）/ 仍在用（false）/ 文件已不存在（null） */
  is_deleted?: boolean | null;
  /** 文件记录已不存在（被彻底删除），仅剩关联空壳 */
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
  /** [新增 2026-10-30] 来源：manual 内网录入 / external 外网回传 */
  source?: 'manual' | 'external' | string;
  external_no?: string | null;
  external_submitter?: string | null;
  external_visible?: boolean;
  title: string;
  /** [调整 2026-11-04] 需求类型：signage 标识标牌 / floorplan 平面设计 / photo 视频拍摄 / promotion 文案发表 */
  task_type?: string | null;
  /** [新增 2026-11-03] 是否无 OA 申请单（true=无OA，false=有OA） */
  has_oa?: boolean;
  /** 中文名（后端下发，避免前端各处重复映射） */
  task_type_label?: string | null;
  /** [新增 2026-10-17] 是否需要制作（需要时 production_spec 必填） */
  need_production?: boolean;
  /** 制作规格要求（需要制作时填写） */
  production_spec?: string | null;
  requirement?: string | null;
  status: string;
  status_label: string;
  urgency: string;
  urgency_label: string;
  is_overdue: boolean;
  /** 排队序号（仅「排队中」的任务有值） */
  seq?: number | null;
  /**
   * [新增 2026-10-20] 排队号：YY + MM + 当月三位序号（如 2610041 = 26 年 10 月第 41 个任务）。
   * 仅排队中的任务返回；与动态的 seq 不同，它按创建月份编号，后续不会变化。
   */
  queue_no?: string | null;
  /** [新增 2026-10-20] 前方还有多少个任务正在排队（仅排队中的任务返回） */
  queue_ahead?: number | null;
  demand_date?: string | null;
  workdays_left?: number | null;
  created_at?: string | null;
  planned_finish_date?: string | null;
  estimated_finish_date?: string | null;
  /** true = 系统估算（前端需标注「系统估算」，实际以采购与安装进度为准） */
  estimated: boolean;
  applicant_user_id?: string | null;
  applicant_name?: string | null;
  /** [调整 2026-10-05] 项目负责人（不限角色，默认录入人） */
  owner_user_id?: string | null;
  owner_name?: string | null;
  creator_user_id?: string | null;
  member_count?: number;
  remark?: string | null;
  purchase_no?: string | null;
  purchase_owner?: string | null;
  purchase_owner_name?: string | null;
  /** [新增 2026-11-03] 物资需求单号（下单采购时填写） */
  material_req_no?: string | null;
  /** [新增 2026-11-03] 采购 PR 单号（采购完成时填写，可选） */
  pr_no?: string | null;
  /** [新增 2026-11-03] 供应商名称（从系统供应商中选取，可选） */
  supplier_name?: string | null;
  /** [新增 2026-11-03] 供应商联系人（选供应商时快照） */
  supplier_contact?: string | null;
  /** [新增 2026-11-03] 供应商电话（选供应商时快照） */
  supplier_phone?: string | null;
  install_total?: number | null;
  cancel_reason?: string | null;
  cancelled_by?: string | null;
  updated_at?: string | null;

  // 详情接口才返回
  file_refs?: TaskFileRef[];
  members?: TaskMember[];
  purchase_items?: PurchaseItem[];
  install_items?: InstallItem[];
  attachments?: TaskAttachment[];
  /** [新增 2026-11-04] 设计文件审核汇总 */
  design_file_summary?: DesignFileSummary | null;
  timeline?: TaskTimelineItem[];
  status_times?: Record<string, string | null>;
}

export interface TaskListResponse {
  items: DesignTask[];
  total: number;
  page: number;
  page_size: number;
  /** 预计完成日期的估算依据说明（样本量 / 日均产能） */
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
  /** 仅品牌部返回；普通员工为 null */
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
