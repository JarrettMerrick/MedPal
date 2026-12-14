// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 应用入口文件。负责：
 * 1. 挂载 React 根组件到 DOM
 * 2. 注入界面偏好上下文（浅色 / 深色）
 * 3. 依据偏好动态构造并注入 Ant Design 主题（ConfigProvider + 中文国际化）
 * 4. 加载全局样式（设计令牌 → Tailwind 基础 → Ant Design 覆盖）
 *
 * [改造 2026-12-11] 删除新拟物皮肤：样式层由三层收敛为两层 ——
 *   tokens.css（唯一变量源）→ styles/index.css（基础排版）→ global.css（组件微调）。
 *   主题仍随明暗模式动态生成，UiPrefsProvider 同时驱动 CSS 变量与 antd token，
 *   两者同源，避免出现「组件样式变了、页面底色没变」的割裂。
 *
 * 数据流向：
 *   main.tsx → UiPrefsProvider → AppShell（读偏好 → getAntdTheme）
 *   → ConfigProvider(theme) → App → 路由 → 页面组件
 */

import React, { useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider, App } from 'antd';
import zhCN from 'antd/locale/zh_CN'; // [改进] Ant Design 中文国际化
import AppRoot from './App';
// [改造 2026-12-11] 设计令牌层：全站唯一视觉数值来源，必须最先导入，
// 供 styles / global 引用（原 neu-tokens.css 已并入本文件）
import './theme/tokens.css';
import './styles/index.css';
import './theme/global.css'; // [改进] Ant Design 全局样式覆盖
import './theme/shell.css'; // [新增 2026-12-11] 应用外壳样式（侧栏 / 顶栏 / 用户区）
import './theme/auth.css'; // [改造 2026-12-11] 登录 / 注册页（单列窄卡）
import './theme/patterns.css'; // [新增 2026-12-11] 通用页面模式（指标条 / 队列 / 筛选条 / 人员卡）
import { getAntdTheme } from './theme/antd-theme'; // [改造] 由 getAntdTheme 动态构造
import { UiPrefsProvider, useUiPrefs } from './contexts/UiPrefsContext';

/**
 * 应用外壳：读取明暗偏好并构造主题。
 * 必须是 UiPrefsProvider 的子组件才能使用 useUiPrefs。
 */
const AppShell: React.FC = () => {
  const { colorMode } = useUiPrefs();
  // 偏好变化时重建主题对象；antd 内部按 token 值做差异处理，切换开销可控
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

/**
 * 启动画面收尾（与 index.html 的 #mp-splash 配对）
 * ==================================================================
 * [新增 2026-11-30] 启动画面写在 index.html 里，因为跨洋拉取主包期间 React
 * 还不存在，任何 React 组件都来不及渲染。此处负责在首帧就绪后把它淡出。

 * 三个时序决策：
 *   1. **双 rAF**：等 React 首次提交并完成绘制后再淡出，避免"启动屏先消失、
 *      内容还没画出来"的空白帧；
 *   2. **最小停留 420ms**：命中缓存时 JS 秒开，若启动屏一闪而过反而像是画面
 *      抽搐；短暂停留让动画成立，超过阈值（慢网）则立即淡出，不多等一毫秒；
 *   3. **本次会话只播一次**：sessionStorage 记录后，同一标签页内的刷新直接
 *      跳过，避免高频使用者每次按 F5 都看一遍开场动画。
 */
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
    // 隐私模式下 sessionStorage 可能抛异常：按"首次"处理，动画照常播放
  }

  const finish = () => {
    splash.remove();
    document.body.classList.remove('mp-booting');
  };

  if (alreadySeen) {
    finish();
    return;
  }

  // 模块执行时刻距页面导航的时间：慢网下已远超阈值，此处直接淡出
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
