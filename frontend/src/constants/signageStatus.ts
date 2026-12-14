
export interface SignageStatusOption {
  value: string;
  label: string;
  tagColor: string;
  color: string;
  className: string;
}

export const SIGNAGE_STATUS_OPTIONS: SignageStatusOption[] = [
  {
    value: 'normal', label: '正常',
    tagColor: 'green', color: '#1F7A4B', className: 'status-ok',
  },
  {
    value: 'damaged', label: '轻微破损',
    tagColor: 'gold', color: '#A16207', className: 'status-damaged',
  },
  {
    value: 'severely_damaged', label: '严重损坏',
    tagColor: 'red', color: 'var(--danger)', className: 'status-severe',
  },
  {
    value: 'repair_in_progress', label: '维修处理中',
    tagColor: 'processing', color: '#1677FF', className: 'status-repair',
  },
  {
    value: 'removed', label: '已拆除',
    tagColor: 'default', color: '#6B7280', className: 'status-removed',
  },
];

export const SIGNAGE_STATUS_MAP: Record<string, SignageStatusOption> =
  SIGNAGE_STATUS_OPTIONS.reduce(
    (acc, s) => ({ ...acc, [s.value]: s }),
    {} as Record<string, SignageStatusOption>,
  );

export const SIGNAGE_STATUS_SELECT_OPTIONS: { value: string; label: string }[] =
  SIGNAGE_STATUS_OPTIONS.map((s) => ({ value: s.value, label: s.label }));

export function getSignageStatusLabel(value: string | null | undefined): string {
  if (!value) return '-';
  return SIGNAGE_STATUS_MAP[value]?.label ?? value;
}
