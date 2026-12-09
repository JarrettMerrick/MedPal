// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求排期：展示口径常量
 *
 * [新增 2026-09-30] 状态、紧急度、关联角色的中文名与配色集中在此，
 * 避免列表、详情、工作台卡片、导出等多处各写一份导致口径不一致。
 * 取值与后端 app/models/task.py 的状态码一一对应。
 */

export const TASK_STATUS_ORDER = [
  'queued', 'copy_check', 'designing', 'reviewing', 'revising',
  'pending_purchase', 'purchasing', 'to_confirm', 'installed', 'cancelled',
] as const;

// [调整 2026-11-04] 与后端 models/task.py 的 STATUS_LABELS 对齐：
// 排队 / 核对文案 / 设计中 / 待审核 / 需修改 / 待下采购订单 / 采购处理中 / 待验收 / 任务完成
export const TASK_STATUS_MAP: Record<string, { label: string; color: string }> = {
  queued: { label: '排队', color: 'default' },
  copy_check: { label: '核对文案', color: 'processing' },
  designing: { label: '设计中', color: 'processing' },
  reviewing: { label: '待审核', color: 'warning' },
  revising: { label: '需修改', color: 'error' },
  pending_purchase: { label: '待下采购订单', color: 'orange' },
  purchasing: { label: '采购处理中', color: 'geekblue' },
  to_confirm: { label: '待验收', color: 'cyan' },
  installed: { label: '任务完成', color: 'success' },
  cancelled: { label: '已作废', color: 'default' },
};

/** 进行中状态（已离开队列但未终结），用于列表分组与筛选项 */
export const TASK_ACTIVE_STATUSES = [
  'copy_check', 'designing', 'reviewing', 'revising',
  'pending_purchase', 'purchasing', 'to_confirm',
];

/**
 * 主流程步骤（详情页 Steps 展示）。
 * [调整 2026-11-04] 新增「需修改」与「待验收」：
 * 需要制作：排队 → 核对文案 → 设计中 → 待审核 → 待下采购订单 → 采购处理中 → 待验收 → 任务完成
 * 不需要制作：跳过采购两环节，待审核通过后直接待验收。
 */
export const TASK_FLOW_PRODUCTION = [
  'queued', 'copy_check', 'designing', 'reviewing', 'pending_purchase', 'purchasing', 'to_confirm', 'installed',
] as const;
export const TASK_FLOW_NO_PRODUCTION = [
  'queued', 'copy_check', 'designing', 'reviewing', 'to_confirm', 'installed',
] as const;

/** 状态机里当前状态的「下一步」 */
export interface TaskNextAction {
  /** 目标状态 */
  to: string;
  /** 按钮文案（与需求流程用语一致） */
  label: string;
  /** 是否需要在弹窗里填写采购单 */
  needsPurchase?: boolean;
  /** 是否需要在弹窗里填写验收（安装结算）明细 */
  needsInstall?: boolean;
}

/**
 * 计算当前状态的下一步操作。
 *
 * 与后端 ALLOWED_TRANSITIONS 一一对应，前端只负责展示与收集必填信息；
 * 真正的合法性校验以后端为准（防止绕过界面直接调接口）。
 * 「需要制作」直接影响「待审核 → ？」的走向，因此必须传入 task.need_production。
 */
export const nextTaskAction = (
  status?: string | null,
  needProduction?: boolean,
): TaskNextAction | null => {
  switch (status) {
    case 'queued':
      return { to: 'copy_check', label: '开始任务' };
    case 'copy_check':
      return { to: 'designing', label: '文案核对完成' };
    case 'designing':
      return { to: 'reviewing', label: '提交审核' };
    case 'reviewing':
      return needProduction
        ? { to: 'pending_purchase', label: '审核完成' }
        : { to: 'to_confirm', label: '审核通过' };
    case 'revising':
      return { to: 'designing', label: '重新设计' };
    case 'pending_purchase':
      return { to: 'purchasing', label: '提交采购单', needsPurchase: true };
    case 'purchasing':
      return { to: 'to_confirm', label: '采购完成' };
    case 'to_confirm':
      return { to: 'installed', label: '验收确认', needsInstall: true };
    default:
      // 任务完成 / 已作废没有下一步
      return null;
  }
};

export const TASK_URGENCY_MAP: Record<string, { label: string; color: string }> = {
  critical: { label: '十分紧急', color: 'red' },
  urgent: { label: '紧急', color: 'orange' },
  normal: { label: '普通', color: 'default' },
};

export const TASK_MEMBER_ROLE_LABEL: Record<string, string> = {
  applicant: '申请人',
  related: '相关人',
};

/** 任务附件：与后端 models/task.py 的白名单保持一致 */
export const TASK_ATTACHMENT_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.xlsx,.zip';
export const TASK_ATTACHMENT_TIP = '支持 jpg / png / webp / pdf / docx / xlsx / zip，单文件 ≤20MB，最多 20 个';
/** [新增 2026-10-17] 单需求附件数量上限（与后端 TASK_ATTACHMENT_MAX_COUNT 一致） */
export const TASK_ATTACHMENT_MAX_COUNT = 20;
/** 单文件大小上限（20MB，与后端校验一致） */
export const TASK_ATTACHMENT_MAX_SIZE_MB = 20;
/** [新增 2026-11-04] 设计文件单文件上限（300MB，与后端 task_design_file_max_size_mb 一致） */
export const TASK_DESIGN_FILE_MAX_SIZE_MB = 300;
export const TASK_DESIGN_FILE_TIP = '设计源文件单文件 ≤300MB，支持 jpg / png / webp / pdf / docx / xlsx / zip';

/** 状态名（找不到时原样返回，避免界面上出现空白） */
export const taskStatusLabel = (status?: string | null): string =>
  (status && TASK_STATUS_MAP[status]?.label) || status || '-';

// [新增 2026-10-05] 需求类型（原「任务类型」）：标识标牌 / 平面设计 / 视频拍摄 / 文案发表
// [调整 2026-11-04] 选项中文名改为完整表述；英文短码不变，存量数据无需迁移
export const TASK_TYPE_MAP: Record<string, { label: string; color: string }> = {
  signage: { label: '标识标牌', color: 'blue' },
  floorplan: { label: '平面设计', color: 'cyan' },
  photo: { label: '视频拍摄', color: 'purple' },
  promotion: { label: '文案发表', color: 'orange' },
};

/** 表单下拉与筛选项 */
export const TASK_TYPE_OPTIONS = Object.entries(TASK_TYPE_MAP).map(([value, meta]) => ({
  value,
  label: meta.label,
}));

/** 类型标签（未指定时返回灰色「未指定」） */
export const taskTypeTag = (type?: string | null) =>
  (type && TASK_TYPE_MAP[type]) || { label: '未指定', color: 'default' };

/** 紧急度（找不到时按「普通」展示） */
export const taskUrgency = (urgency?: string | null) =>
  (urgency && TASK_URGENCY_MAP[urgency]) || { label: '普通', color: 'default' };

/**
 * [删除 2026-10-17] TASK_STATUS_ACTION_LABEL 已由 nextTaskAction 取代。
 * 原表按「目标状态」给按钮文案，无法表达"待审核 → 待采购 / 任务完成"这种
 * 依赖「是否制作」的分支；改为按当前状态计算下一步后，按钮文案与状态机一一对应。
 */
