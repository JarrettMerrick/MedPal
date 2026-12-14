// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 界面偏好上下文（明暗模式）
 * ========================
 * 职责：
 *   1) 全站唯一的状态源：colorMode（浅色 / 深色）；
 *   2) 持久化到 localStorage，刷新与重开浏览器后保持；
 *   3) 同步写入 <html> 的 data-color-mode 属性，供 tokens.css 消费；
 *   4) **首屏防闪烁**：在模块加载阶段（早于 React 渲染）就把已保存的模式写入属性。
 *
 * [改造 2026-12-11] 删除"新拟物 / 经典"双皮肤：
 *   原上下文同时管理 uiStyle 与 colorMode，组合出 4 套外观。皮肤收敛为一套后，
 *   uiStyle 及其 setter / toggle / reset 一并移除，属性 data-ui-style 也不再写入；
 *   历史遗留的 'medpal.ui.uiStyle' 存储键在启动时清理一次，避免与新逻辑混淆。
 *
 * 为什么仍用 <html> 属性而不是 class：
 *   属性优先级稳定、不依赖样式书写顺序；也便于在 devtools 中直接切换调试。
 *
 * 数据流向：
 *   localStorage ──读取──▶ 模块顶层（防闪烁首屏应用）
 *   UiPrefsProvider 状态 ──▶ <html data-color-mode> ──▶ CSS 变量 ──▶ 全站样式
 *                        └─▶ getAntdTheme ──▶ ConfigProvider ──▶ antd 组件
 */

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

/** 明暗模式 */
export type ColorMode = 'light' | 'dark';

/** [调整 2026-12-11] 历史双皮肤存储键，仅用于启动时清理，不再读取 */
const LEGACY_KEY_STYLE = 'medpal.ui.uiStyle';
// [调整 2026-09-22] 明暗模式存储键 v2，保留不变：用户已做的明暗选择继续生效。
const STORAGE_KEY_COLOR = 'medpal.ui.colorMode.v2';

/**
 * 默认明暗模式：白天（浅色）。
 * 不跟随系统深色偏好 —— 本系统以"浅色工作区"为主场景，深色由用户自行选择并记忆。
 */
export const DEFAULT_COLOR_MODE: ColorMode = 'light';

const COLOR_MODES: readonly ColorMode[] = ['light', 'dark'];

/**
 * 读取本地存储的偏好值。
 * 存储被禁用（隐私模式 / 策略限制）或值非法时静默回落到兜底值 ——
 * 外观偏好不应成为功能可用性的阻塞点。
 */
function readStored<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch (err) {
    console.warn('[UI 偏好] 读取本地存储失败，使用默认值:', err);
  }
  return fallback;
}

/**
 * 把明暗模式写入根元素属性。
 * 同时设置 color-scheme，让滚动条、原生表单控件、系统 UI 跟随切换
 * （否则深色下会出现刺眼的白色滚动条）。
 */
export function applyColorMode(mode: ColorMode): void {
  const root = document.documentElement;
  root.setAttribute('data-color-mode', mode);
  root.style.colorScheme = mode;
}

/** 清理已废弃的双皮肤存储键：失败不影响任何功能，静默忽略 */
function clearLegacyStyleKey(): void {
  try {
    localStorage.removeItem(LEGACY_KEY_STYLE);
  } catch {
    // 本地存储不可用时无需处理
  }
}

// ── 首屏防闪烁：模块加载即应用（早于 ReactDOM 渲染）────────────────
const initialColor = readStored(STORAGE_KEY_COLOR, COLOR_MODES, DEFAULT_COLOR_MODE);
applyColorMode(initialColor);
clearLegacyStyleKey();

interface UiPrefsValue {
  /** 当前明暗模式 */
  colorMode: ColorMode;
  /** 便捷判断：是否为深色 */
  isDark: boolean;
  setColorMode: (mode: ColorMode) => void;
  /** 在浅色 / 深色之间切换 */
  toggleColorMode: () => void;
  /** 恢复默认外观（浅色） */
  resetUiPrefs: () => void;
}

const UiPrefsContext = createContext<UiPrefsValue>(null!);

/** 读取界面偏好；必须在 UiPrefsProvider 内使用 */
export const useUiPrefs = () => useContext(UiPrefsContext);

export const UiPrefsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [colorMode, setColorModeState] = useState<ColorMode>(initialColor);

  // 状态变化 → 同步根属性与本地存储
  useEffect(() => {
    applyColorMode(colorMode);
    try {
      localStorage.setItem(STORAGE_KEY_COLOR, colorMode);
    } catch (err) {
      // 写入失败不影响本次会话的显示效果，仅无法记忆
      console.warn('[UI 偏好] 持久化失败（本地存储不可用）:', err);
    }
  }, [colorMode]);

  const value = useMemo<UiPrefsValue>(
    () => ({
      colorMode,
      isDark: colorMode === 'dark',
      setColorMode: setColorModeState,
      toggleColorMode: () => setColorModeState((m) => (m === 'light' ? 'dark' : 'light')),
      resetUiPrefs: () => setColorModeState(DEFAULT_COLOR_MODE),
    }),
    [colorMode],
  );

  return <UiPrefsContext.Provider value={value}>{children}</UiPrefsContext.Provider>;
};
