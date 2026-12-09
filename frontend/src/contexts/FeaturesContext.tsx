// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 全局功能开关 Provider（系统设置 → 功能开关）。
 *
 * 设计：
 * - 单一数据源：菜单、页面入口、顶部铃铛等统一消费本 context，避免各处重复请求；
 * - 走**公开**接口（免登录），登录页与强制改密阶段同样可用；
 * - 拉取失败时保持「与后端一致的默认值」：网络异常不改变各功能默认可见性；
 * - 设置页保存后调用 `refresh()` 立即全局生效。
 */
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getFeatureFlags, type FeatureFlags, type FeatureKey } from '../api/features';

/**
 * 与后端 FEATURE_DEFAULT_ENABLED 保持一致，同时作为接口失败时的兜底。
 * [调整 2026-11-30] 标识平面与标识设置 / 协作需求 / 文件管理 / 系统公告 /
 * 宣传物料 默认关闭；站内信 / 制度牌默认开启。
 */
// [新增 2026-09-30] 追加 tasks（协作需求排期）
// [新增 2026-10-17] 追加 file（文件管理，独立开关）
// [新增 2026-10-21] 追加 announcement（系统公告）/ promo（宣传物料）
// [移除 2026-11-30] mfrp（MFRP服务）：外网协作站同步与采集包导入已下线
const DEFAULT_FLAGS: FeatureFlags = {
  messages: true, signage: false, regulation: true, tasks: false, file: false,
  announcement: false, promo: false,
};

interface FeaturesState {
  /** 各功能是否启用 */
  flags: FeatureFlags;
  /** 是否正在加载（首屏为默认值，不阻塞渲染） */
  loading: boolean;
  /** 便捷判断：显式为 true 才算启用（部分功能默认关闭） */
  isEnabled: (key: FeatureKey) => boolean;
  /** 重新拉取（设置页保存后调用，立即全局生效） */
  refresh: () => Promise<void>;
}

const FeaturesContext = createContext<FeaturesState>(null!);

export const useFeatures = () => useContext(FeaturesContext);

export const FeaturesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [flags, setFlags] = useState<FeatureFlags>(DEFAULT_FLAGS);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await getFeatureFlags();
      // 合并默认值：后端新增功能时，前端不会因缺字段而判为关闭
      setFlags({ ...DEFAULT_FLAGS, ...data });
    } catch (err) {
      // 拉取失败不阻塞页面：保持上面的默认值，仅记录错误便于排查
      console.error('[features] 获取功能开关失败:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const value: FeaturesState = {
    flags,
    loading,
    isEnabled: (key: FeatureKey) => flags[key] === true,
    refresh,
  };

  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
};
