

import type { ThemeConfig } from 'antd';

export const SPACING = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

export const RADIUS = {
  sm: 6, 
  base: 8, 
  lg: 10, 
  panel: 12, 
} as const;

export const BRAND = {
  primary: '#1C4A43',
  primaryHover: '#173D37',
  primaryActive: '#12312C',
  primaryBg: '#E7EDEA',
  primaryBgHover: '#DCE5E1',
  primaryBorder: '#A9C2BC',
} as const;

export const NEUTRAL = {
  bgLayout: '#F1EFE9',
  text: '#1A1815',
  textSecondary: '#565049',
  textTertiary: '#665F55',
  border: '#E2DED4',
  borderSecondary: '#EEEAE2',
} as const;

export const ROLE_TAG_COLOR: Record<string, string> = {
  admin_manager: 'red',
  dept_manager: 'orange',
  employee: 'default',
};

export const LAYOUT = {
  HEADER: { gap: 12, marginBottom: 24 },
  CARD_GAP: 16,
  WIDTH: { form: 800, detail: 960, profile: 560 },
  FORM_MAX_WIDTH: 480,
} as const;

export const PAGE_HEADER_MARGIN = LAYOUT.HEADER.marginBottom;

export const EXTRA_THEME: Partial<ThemeConfig> = {
  components: {
    Card: {
      borderRadiusLG: RADIUS.lg,
    },
    Typography: {
      titleMarginTop: 0,
    },
  },
};
