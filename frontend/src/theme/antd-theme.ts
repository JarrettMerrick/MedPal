

import { theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import type { ColorMode } from '../contexts/UiPrefsContext';

export interface AntdThemeOptions {
  colorMode: ColorMode;
}

const FONT_SANS = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", '
  + '"Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", "Noto Sans SC", sans-serif';

export function getAntdTheme({ colorMode }: AntdThemeOptions): ThemeConfig {
  const isDark = colorMode === 'dark';

  const primary = isDark ? '#7FB8AC' : '#1C4A43';
  const primaryHover = isDark ? '#93C8BD' : '#173D37';
  const primaryActive = isDark ? '#6AA79B' : '#12312C';
  const primaryBg = isDark ? 'rgba(127,184,172,0.14)' : '#E7EDEA';
  const primaryBgHover = isDark ? 'rgba(127,184,172,0.20)' : '#DCE5E1';
  const primaryBorder = isDark ? 'rgba(127,184,172,0.38)' : '#A9C2BC';
  const textOnPrimary = isDark ? '#08201C' : '#FFFFFF';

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

  const shadow = isDark ? '0 1px 2px rgba(0,0,0,0.40)' : '0 1px 2px rgba(26,24,21,0.06)';
  const shadowSecondary = isDark
    ? '0 12px 32px rgba(0,0,0,0.55)'
    : '0 12px 32px rgba(26,24,21,0.14)';

  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,

    token: {
      colorPrimary: primary,
      colorPrimaryHover: primaryHover,
      colorPrimaryActive: primaryActive,
      colorPrimaryBg: primaryBg,
      colorPrimaryBgHover: primaryBgHover,
      colorPrimaryBorder: primaryBorder,
      colorLink: primary,
      colorLinkHover: primaryHover,
      colorTextLightSolid: textOnPrimary,

      colorSuccess: isDark ? '#5FA977' : '#2E6B4F',
      colorWarning: isDark ? '#D09A4E' : '#8A5A18',
      colorError: isDark ? '#D97A6F' : '#9B2C25',
      colorInfo: primary,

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

      fontFamily: FONT_SANS,
      fontSize: 14,
      fontSizeSM: 12,
      fontSizeLG: 16,
      fontSizeXL: 18,
      fontSizeHeading1: 28,
      fontSizeHeading2: 24,
      fontSizeHeading3: 20,
      fontSizeHeading4: 18,
      fontSizeHeading5: 16,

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
