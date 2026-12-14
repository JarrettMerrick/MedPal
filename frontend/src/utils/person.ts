// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 人员展示格式化。
 *
 * [新增 2026-12-11] 巡检提交人、文件版本上传人等字段后端同时给出「工号」与「姓名」，
 * 展示口径统一为「姓名（工号）」。此前各处直接渲染工号（如 905182），使用者需要
 * 另行查表才知道是谁；这里收敛成一处，避免每个页面各写一遍兜底逻辑。
 */

/**
 * 生成「姓名（工号）」展示文案。
 *
 * 兜底顺序：姓名 + 工号 → 只有姓名 → 只有工号 → fallback。
 * 姓名缺失（外网账号、账号已停用、历史数据未回填）时不会输出空括号。
 *
 * @param name 姓名，可能为空
 * @param employeeId 工号，可能为空
 * @param fallback 两者都为空时的占位文案
 */
export function formatPersonLabel(
  name?: string | null,
  employeeId?: string | null,
  fallback = '-',
): string {
  const trimmedName = (name || '').trim();
  const trimmedId = (employeeId || '').trim();
  if (trimmedName && trimmedId) return `${trimmedName}（${trimmedId}）`;
  return trimmedName || trimmedId || fallback;
}
