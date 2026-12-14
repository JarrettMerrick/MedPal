

export const TASK_STATUS_ORDER = [
  'queued', 'copy_check', 'designing', 'reviewing', 'revising',
  'pending_purchase', 'purchasing', 'to_confirm', 'installed', 'cancelled',
] as const;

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

export const TASK_ACTIVE_STATUSES = [
  'copy_check', 'designing', 'reviewing', 'revising',
  'pending_purchase', 'purchasing', 'to_confirm',
];

export const TASK_FLOW_PRODUCTION = [
  'queued', 'copy_check', 'designing', 'reviewing', 'pending_purchase', 'purchasing', 'to_confirm', 'installed',
] as const;
export const TASK_FLOW_NO_PRODUCTION = [
  'queued', 'copy_check', 'designing', 'reviewing', 'to_confirm', 'installed',
] as const;

export interface TaskNextAction {
  to: string;
  label: string;
  needsPurchase?: boolean;
  needsInstall?: boolean;
}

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

export const TASK_ATTACHMENT_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.xlsx,.zip';
export const TASK_ATTACHMENT_TIP = '支持 jpg / png / webp / pdf / docx / xlsx / zip，单文件 ≤20MB，最多 20 个';
export const TASK_ATTACHMENT_MAX_COUNT = 20;
export const TASK_ATTACHMENT_MAX_SIZE_MB = 20;
export const TASK_DESIGN_FILE_MAX_SIZE_MB = 300;
export const TASK_DESIGN_FILE_TIP = '设计源文件单文件 ≤300MB，支持 jpg / png / webp / pdf / docx / xlsx / zip';

export const taskStatusLabel = (status?: string | null): string =>
  (status && TASK_STATUS_MAP[status]?.label) || status || '-';

export const TASK_TYPE_MAP: Record<string, { label: string; color: string }> = {
  signage: { label: '标识标牌', color: 'blue' },
  floorplan: { label: '平面设计', color: 'cyan' },
  photo: { label: '视频拍摄', color: 'purple' },
  promotion: { label: '文案发表', color: 'orange' },
};

export const TASK_TYPE_OPTIONS = Object.entries(TASK_TYPE_MAP).map(([value, meta]) => ({
  value,
  label: meta.label,
}));

export const taskTypeTag = (type?: string | null) =>
  (type && TASK_TYPE_MAP[type]) || { label: '未指定', color: 'default' };

export const taskUrgency = (urgency?: string | null) =>
  (urgency && TASK_URGENCY_MAP[urgency]) || { label: '普通', color: 'default' };

