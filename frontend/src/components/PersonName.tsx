// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 人员姓名（统一展示组件）
 * ====================
 * [新增 2026-12-11] 全站统一口径：**姓名（工号）**，且姓名可点击弹出人员简介。
 *
 * 用法：
 *   <PersonName name={task.applicant_name} employeeId={task.applicant_user_id} />
 *
 * 规则：
 *   - 有工号：渲染为按钮样式的文字链接，点击打开全局人员简介弹窗；
 *   - 只有姓名（历史数据没有工号）：只显示姓名，不做成链接，避免点了没反应；
 *   - 都没有：显示 "-"。
 * 点击时阻止冒泡，避免触发所在表格行 / 卡片的跳转。
 */
import React from 'react';

import { useStaffProfile } from '../contexts/StaffProfileContext';

interface PersonNameProps {
  name?: string | null;
  employeeId?: string | null;
  /** 仅显示姓名，不带工号（用于空间极窄的位置） */
  hideId?: boolean;
  className?: string;
}

const PersonName: React.FC<PersonNameProps> = ({ name, employeeId, hideId, className }) => {
  const { openStaffProfile } = useStaffProfile();
  const displayName = (name || '').trim();
  const displayId = (employeeId || '').trim();

  if (!displayName && !displayId) return <span>-</span>;

  // 没有工号 → 无法定位人员，退化为纯文本
  if (!displayId) return <span className={className}>{displayName}</span>;

  return (
    <button
      type="button"
      className={`person-name${className ? ` ${className}` : ''}`}
      title="点击查看人员简介"
      onClick={(event) => {
        event.stopPropagation();
        openStaffProfile(displayId);
      }}
    >
      {displayName || displayId}
      {!hideId && <span className="person-name__id">（{displayId}）</span>}
    </button>
  );
};

export default PersonName;
