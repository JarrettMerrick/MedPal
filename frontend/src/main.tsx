

import React, { useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider, App } from 'antd';
import zhCN from 'antd/locale/zh_CN'; 
import AppRoot from './App';
import './theme/tokens.css';
import './styles/index.css';
import './theme/global.css'; 
import './theme/shell.css'; 
import './theme/auth.css'; 
import './theme/patterns.css'; 
import { getAntdTheme } from './theme/antd-theme'; 
import { UiPrefsProvider, useUiPrefs } from './contexts/UiPrefsContext';

try {
  const cachedSystemName = localStorage.getItem('mp-system-name');
  if (cachedSystemName) {
    const splashName = document.querySelector('.mp-splash__name');
    if (splashName) splashName.textContent = cachedSystemName;
  }
} catch {
}

const AppShell: React.FC = () => {
  const { colorMode } = useUiPrefs();
  const theme = useMemo(() => getAntdTheme({ colorMode }), [colorMode]);

  return (
    <ConfigProvider theme={theme} locale={zhCN}>
      <App>
        <AppRoot />
      </App>
    </ConfigProvider>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <UiPrefsProvider>
      <AppShell />
    </UiPrefsProvider>
  </React.StrictMode>
);

const SPLASH_MIN_VISIBLE_MS = 420;
const SPLASH_FADE_MS = 460;
const SPLASH_SEEN_KEY = 'mp-splash-seen';

function dismissBootSplash(): void {
  const splash = document.getElementById('mp-splash');
  if (!splash) {
    document.body.classList.remove('mp-booting');
    return;
  }

  let alreadySeen = false;
  try {
    alreadySeen = sessionStorage.getItem(SPLASH_SEEN_KEY) === '1';
    sessionStorage.setItem(SPLASH_SEEN_KEY, '1');
  } catch {
  }

  const finish = () => {
    splash.remove();
    document.body.classList.remove('mp-booting');
  };

  if (alreadySeen) {
    finish();
    return;
  }

  const elapsedMs = performance.now();

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.setTimeout(() => {
        splash.classList.add('is-hidden');
        window.setTimeout(finish, SPLASH_FADE_MS);
      }, Math.max(0, SPLASH_MIN_VISIBLE_MS - elapsedMs));
    });
  });
}

dismissBootSplash();
