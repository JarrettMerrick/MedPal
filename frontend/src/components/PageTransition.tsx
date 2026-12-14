// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 页面切换过渡
 * ==========
 * [新增 2026-12-11] 路由切换时给内容区一个 180ms 的淡入 + 6px 上移，
 * 让"点击菜单 → 页面出现"有明确的因果感；此前后台是硬切，切换瞬间像刷新。
 *
 * 设计约束：
 *   - 只对 pathname 变化生效（分页、筛选等 query 变化不重放动画，
 *     否则每翻一页整屏闪一下）；
 *   - 位移只有 6px、时长 180ms：过渡是提示"换了内容"，不是表演；
 *   - 尊重 prefers-reduced-motion，系统开启减少动效时直接不播放。
 */
import React from 'react';
import { useLocation } from 'react-router-dom';

interface PageTransitionProps {
  children: React.ReactNode;
}

const PageTransition: React.FC<PageTransitionProps> = ({ children }) => {
  const { pathname } = useLocation();
  // key 变化 → 容器重建 → CSS 动画重新播放
  return (
    <div key={pathname} className="page-transition">
      {children}
    </div>
  );
};

export default PageTransition;
