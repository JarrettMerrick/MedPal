// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 标识维修待处理数量 Provider（左侧「标识维修」菜单红点）。
 *
 * [新增 2026-10-20] 需求：「标识维修」菜单要有红点提醒，避免破损标识长期没人处理。
 * 口径与「标识维修」页的待办完全一致（后端 /signage-repairs/pending-count）：
 *   待维修（破损未发起） + 维修处理中（未完成）。
 *
 * 设计要点（与 ReviewBadgeContext / MessageUnreadContext 保持一致）：
 * - **单一数据源**：菜单红点只在这里取数，避免各处重复请求、数字不一致；
 * - **权限对齐**：仅 signage.repair + 功能开关 signage 同时可用时才轮询，不做无效请求；
 * - **刷新时机**：登录态就绪首拉、60s 轮询、窗口重新聚焦、维修页操作成功后主动 refresh；
 * - **失败静默**：角标属辅助信息，接口失败保留上一次数值，不打断主流程；
 * - **退出清零**：登出后归零，避免下一个账号看到上一个账号的待办数。
 */
import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';

import { useAuth } from './AuthContext';
import { useFeatures } from './FeaturesContext';
import { hasPermission, PERM_SIGNAGE_REPAIR } from '../utils/permissions';
import { getSignageRepairPendingCount } from '../api/signage';

/** 轮询间隔：维修记录变更频率低，60s 足够，且比站内信更省请求 */
const POLL_INTERVAL = 60000;

interface SignageRepairBadgeState {
  /** 待处理总数（待维修 + 维修处理中） */
  pending: number;
  /** 立即重新拉取（发起/完成维修后调用，红点即时消失） */
  refresh: () => Promise<void>;
}

const SignageRepairBadgeContext = createContext<SignageRepairBadgeState>({
  pending: 0,
  refresh: async () => {},
});

export const useSignageRepairBadge = () => useContext(SignageRepairBadgeContext);

export const SignageRepairBadgeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated, isPendingReview } = useAuth();
  const { isEnabled } = useFeatures();
  const [pending, setPending] = useState(0);

  // 角色权限（signage.repair）+ 单位级开关（signage）+ 非待审核账号，三者都通过才请求
  const canViewRepairs = hasPermission(user, PERM_SIGNAGE_REPAIR)
    && !isPendingReview
    && isEnabled('signage');

  // 防重入：轮询与聚焦可能同时触发，避免并发请求交错写入
  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!isAuthenticated || !canViewRepairs) return;
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const { total } = await getSignageRepairPendingCount();
      setPending(total);
    } catch {
      // 失败静默：保留上一次数值
    } finally {
      inFlightRef.current = false;
    }
  }, [isAuthenticated, canViewRepairs]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) {
      setPending(0);
      return;
    }
    refresh();
  }, [isAuthenticated, canViewRepairs, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) return;
    const timer = setInterval(() => { refresh(); }, POLL_INTERVAL);
    return () => clearInterval(timer);
  }, [isAuthenticated, canViewRepairs, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) return;
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isAuthenticated, canViewRepairs, refresh]);

  return (
    <SignageRepairBadgeContext.Provider value={{ pending, refresh }}>
      {children}
    </SignageRepairBadgeContext.Provider>
  );
};

export default SignageRepairBadgeProvider;
