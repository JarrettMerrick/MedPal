

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

export type ColorMode = 'light' | 'dark';

const LEGACY_KEY_STYLE = 'medpal.ui.uiStyle';
const STORAGE_KEY_COLOR = 'medpal.ui.colorMode.v2';

export const DEFAULT_COLOR_MODE: ColorMode = 'light';

const COLOR_MODES: readonly ColorMode[] = ['light', 'dark'];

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

export function applyColorMode(mode: ColorMode): void {
  const root = document.documentElement;
  root.setAttribute('data-color-mode', mode);
  root.style.colorScheme = mode;
}

function clearLegacyStyleKey(): void {
  try {
    localStorage.removeItem(LEGACY_KEY_STYLE);
  } catch {
  }
}

const initialColor = readStored(STORAGE_KEY_COLOR, COLOR_MODES, DEFAULT_COLOR_MODE);
applyColorMode(initialColor);
clearLegacyStyleKey();

interface UiPrefsValue {
  colorMode: ColorMode;
  isDark: boolean;
  setColorMode: (mode: ColorMode) => void;
  toggleColorMode: () => void;
  resetUiPrefs: () => void;
}

const UiPrefsContext = createContext<UiPrefsValue>(null!);

export const useUiPrefs = () => useContext(UiPrefsContext);

export const UiPrefsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [colorMode, setColorModeState] = useState<ColorMode>(initialColor);

  useEffect(() => {
    applyColorMode(colorMode);
    try {
      localStorage.setItem(STORAGE_KEY_COLOR, colorMode);
    } catch (err) {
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
