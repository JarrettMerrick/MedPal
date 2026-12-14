// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * Ant Design 5.x 全局主题配置工厂，通过 ConfigProvider 注入整个应用。
 *
 * [改造 2026-12-11] 由"新拟物 / 经典 × 浅色 / 深色"四种组合收敛为**两种**：
 *   删除新拟物皮肤后，本函数只依据明暗模式返回一套 token。
 *   CSS 变量层（tokens.css）与这里必须同源，否则会出现
 *   「组件样式换了、页面底色没换」的割裂 —— 两者都以 tokens.css 的取值为准。
 *
 * 设计立场：
 *   - 主色 #0B656E（深墨青）只承担"态度"：主操作、当前选中、关键状态点。
 *     不做大面积底色、不做渐变，让内容本身承担视觉重量。
 *   - 层级靠"底色差 + 一根发丝线"表达；阴影只留给真正浮起的弹层。
 *   - 正文 14px（中文在 13px 下笔画容易粘连），表格 13px 保持一屏信息量。
 */

import { theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import type { ColorMode } from '../contexts/UiPrefsContext';

export interface AntdThemeOptions {
  /** 明暗模式 */
  colorMode: ColorMode;
}

/** 中文优先的字体栈：与 tokens.css 的 --font-sans 保持一致 */
const FONT_SANS = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", '
  + '"Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", "Noto Sans SC", sans-serif';

/**
 * 构建 Ant Design 主题配置。
 *
 * [调整 2026-12-11] 移除 uiStyle 入参：皮肤只剩一套，明暗是唯一变量。
 */
export function getAntdTheme({ colorMode }: AntdThemeOptions): ThemeConfig {
  const isDark = colorMode === 'dark';

  // ── 品牌色：深色下提亮成浅松绿，深色文字压在按钮上，对比度足够 ──
  const primary = isDark ? '#7FB8AC' : '#1C4A43';
  const primaryHover = isDark ? '#93C8BD' : '#173D37';
  const primaryActive = isDark ? '#6AA79B' : '#12312C';
  const primaryBg = isDark ? 'rgba(127,184,172,0.14)' : '#E7EDEA';
  const primaryBgHover = isDark ? 'rgba(127,184,172,0.20)' : '#DCE5E1';
  const primaryBorder = isDark ? 'rgba(127,184,172,0.38)' : '#A9C2BC';
  /** 主色按钮上的文字：浅色下白字；深色下用暗字（亮松绿底白字对比度不足 3:1） */
  const textOnPrimary = isDark ? '#08201C' : '#FFFFFF';

  // ── 中性色（全暖灰，不再混冷灰） ──
  const pageBg = isDark ? '#121110' : '#F3F2ED';
  const surfaceBg = isDark ? '#191714' : '#FFFFFF';
  const chromeBg = isDark ? '#171512' : '#FBFAF6';
  const subtleBg = isDark ? '#1E1C18' : '#F0EEE8';
  const hoverBg = isDark ? '#24211D' : '#ECE9E2';
  const borderColor = isDark ? '#2B2722' : '#E2DED4';
  const borderSecondary = isDark ? '#221F1B' : '#EEEAE2';

  const textPrimary = isDark ? '#EDE9E1' : '#1A1815';
  const textSecondary = isDark ? '#B4ADA1' : '#565049';
  const textTertiary = isDark ? '#8C857A' : '#665F55';
  const textPlaceholder = isDark ? '#77706A' : '#9A9286';

  // 阴影只在浮层上出现；深色下阴影不可见，改用更亮的表面色分层
  const shadow = isDark ? '0 1px 2px rgba(0,0,0,0.40)' : '0 1px 2px rgba(26,24,21,0.06)';
  const shadowSecondary = isDark
    ? '0 12px 32px rgba(0,0,0,0.55)'
    : '0 12px 32px rgba(26,24,21,0.14)';

  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,

    token: {
      // ========== 品牌主色 ==========
      colorPrimary: primary,
      colorPrimaryHover: primaryHover,
      colorPrimaryActive: primaryActive,
      colorPrimaryBg: primaryBg,
      colorPrimaryBgHover: primaryBgHover,
      colorPrimaryBorder: primaryBorder,
      colorLink: primary,
      colorLinkHover: primaryHover,
      colorTextLightSolid: textOnPrimary,

      // ========== 功能色（只表达状态） ==========
      colorSuccess: isDark ? '#5FA977' : '#2E6B4F',
      colorWarning: isDark ? '#D09A4E' : '#8A5A18',
      colorError: isDark ? '#D97A6F' : '#9B2C25',
      colorInfo: primary,

      // ========== 中性色 ==========
      colorBgLayout: pageBg,
      colorBgContainer: surfaceBg,
      colorBgElevated: surfaceBg,
      colorBorder: borderColor,
      colorBorderSecondary: borderSecondary,
      colorText: textPrimary,
      colorTextSecondary: textSecondary,
      colorTextTertiary: textTertiary,
      colorTextPlaceholder: textPlaceholder,
      colorFillQuaternary: isDark ? 'rgba(255,255,255,0.05)' : '#F3F2ED',

      // ========== 字体 ==========
      fontFamily: FONT_SANS,
      // [调整 2026-12-11] 13 → 14：中文在 13px 微软雅黑下笔画粘连，
      // 14px 也是当前主流后台的正文档；表格另行保持 13px 以维持一屏信息量。
      fontSize: 14,
      fontSizeSM: 12,
      fontSizeLG: 16,
      fontSizeXL: 18,
      fontSizeHeading1: 28,
      fontSizeHeading2: 24,
      fontSizeHeading3: 20,
      fontSizeHeading4: 18,
      fontSizeHeading5: 16,

      // ========== 形状与阴影 ==========
      borderRadius: 8,
      borderRadiusLG: 10,
      borderRadiusSM: 6,
      boxShadow: shadow,
      boxShadowSecondary: shadowSecondary,

      controlHeight: 32,
      controlHeightSM: 28,
      padding: 16,
      margin: 16,
    },

    components: {
      Layout: {
        /** 侧栏与顶栏用表面色，与内容区页面底色形成一格差，靠发丝线分界 */
        siderBg: chromeBg,
        headerBg: chromeBg,
        headerHeight: 64,
        bodyBg: pageBg,
      },
      Menu: {
        itemBg: 'transparent',
        itemSelectedBg: primaryBg,
        itemSelectedColor: isDark ? '#9AD3C7' : primary,
        itemHoverBg: hoverBg,
        itemBorderRadius: 8,
        // [调整 2026-12-12] 菜单节奏对齐 Ant Design Pro / TDesign 通行规格：
        // 行高 40（标准点击域）、项间距 4、圆角 8；原先 36/2/6 偏挤
        itemHeight: 40,
        itemMarginBlock: 4,
        iconMarginInlineEnd: 10,
        iconSize: 16,
        subMenuItemBg: 'transparent',
        groupTitleColor: textTertiary,
        groupTitleFontSize: 12,
        groupTitleLineHeight: 1.6,
      },
      Table: {
        headerBg: subtleBg,
        headerColor: textSecondary,
        headerSplitColor: 'transparent',
        rowHoverBg: hoverBg,
        borderColor: borderSecondary,
        cellFontSize: 13,
        cellFontSizeMD: 13,
        cellPaddingBlock: 12,
        cellPaddingInline: 12,
      },
      Statistic: {
        contentFontSize: 24,
        titleFontSize: 12,
      },
      Button: {
        /** 按钮不再投阴影：层级由底色与边框表达，避免"每个按钮都在发光" */
        primaryShadow: 'none',
        defaultShadow: 'none',
        dangerShadow: 'none',
        borderColorDisabled: 'transparent',
        fontWeight: 500,
      },
      Card: {
        paddingLG: 20,
        borderRadiusLG: 10,
        headerBg: 'transparent',
        headerFontSize: 15,
        headerHeight: 48,
        colorBorderSecondary: borderSecondary,
      },
      Form: {
        itemMarginBottom: 20,
        verticalLabelPadding: '0 0 6px',
        labelColor: textSecondary,
      },
      Typography: {
        titleMarginTop: 0,
        titleMarginBottom: 0,
      },
      Modal: {
        contentBg: surfaceBg,
        headerBg: 'transparent',
        borderRadiusLG: 12,
      },
      Drawer: {
        colorBgElevated: surfaceBg,
      },
      Input: {
        colorBgContainer: surfaceBg,
        activeBorderColor: primary,
        hoverBorderColor: primaryBorder,
        activeShadow: isDark
          ? '0 0 0 3px rgba(127,184,172,0.22)'
          : '0 0 0 3px rgba(28,74,67,0.14)',
      },
      Select: {
        colorBgContainer: surfaceBg,
        optionSelectedBg: primaryBg,
        optionSelectedColor: isDark ? '#9AD3C7' : primary,
      },
      Pagination: {
        itemActiveBg: primaryBg,
      },
      Tabs: {
        itemSelectedColor: primary,
        inkBarColor: primary,
        titleFontSize: 14,
      },
      Tag: {
        defaultBg: subtleBg,
        defaultColor: textSecondary,
      },
    },
  };
}

export default getAntdTheme;
