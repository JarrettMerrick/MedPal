// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 公开认证页（登录 / 注册）的统一布局。
 *
 * [改造 2026-12-11] 由"左品牌面板 + 右表单"的分栏改为**单列窄卡**：
 *   一屏只有一个 400px（注册 560px）的卡片居中，卡片头部是 Logo 与单位/系统名，
 *   卡片体内是表单，标语在卡片下方。
 *
 * 为什么去掉品牌面板与装饰层：
 *   1) 内网系统每天要登录多次，用户要的是"一眼找到输入框"，不是"看一张海报"；
 *   2) 原来的五个装饰形状（圆盘 / 点阵 / 浮动十字 / 凹陷圆 / 胶囊）与产品无关，
 *      还带一个 14 秒无限浮动动画，在初始化页面上纯属噪音；
 *   3) 单列后表单水平居中，视线不需要在左右两栏之间来回移动。
 *
 * 品牌信息仍完整保留：单位名、系统名、英文名、Logo、宣传标语，只是从"占半屏"变为"卡片头部一行"。
 */
import React from 'react';

import { useBranding } from '../contexts/BrandingContext';
import BrandLogo from './BrandLogo';

interface AuthLayoutProps {
  children: React.ReactNode;
  /** 卡片最大宽度（px）：登录 400，注册表单较宽用 560 */
  formWidth?: number;
}

const AuthLayout: React.FC<AuthLayoutProps> = ({ children, formWidth = 400 }) => {
  const branding = useBranding();

  return (
    <div className="auth">
      <div className="auth__panel" style={{ maxWidth: formWidth }}>
        {/* 卡片头部：Logo + 单位 / 系统名（未配置 Logo 时 BrandLogo 自带默认样式） */}
        <div className="auth__brand">
          <BrandLogo height={32} style={{ flexShrink: 0, maxWidth: 96 }} />
          <div className="auth__brand-text">
            <div className="auth__org" title={branding.orgNameCn}>{branding.orgNameCn}</div>
            <div className="auth__system">{branding.systemName}</div>
            {branding.orgNameEn && <div className="auth__org-en">{branding.orgNameEn}</div>}
          </div>
        </div>

        {children}
      </div>

      {/* 宣传标语：单位未配置时不渲染，不留空位 */}
      {branding.slogan && <p className="auth__slogan">{branding.slogan}</p>}
    </div>
  );
};

export default AuthLayout;
