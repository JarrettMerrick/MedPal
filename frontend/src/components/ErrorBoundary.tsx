// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * 兜底区域的标题，用于区分两种边界的语境：
   * 内容区边界（默认）与整站边界。
   */
  title?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 渲染期异常边界（`RCT-09`）。
 *
 * 背景：全站此前没有任何 ErrorBoundary。React 18 中渲染期抛出的异常会卸载
 * 整棵组件树，用户看到的是**纯白页面**且没有任何可操作提示 —— 表现为「点了菜单
 * 就没反应了」，而实际上只是一个字段取空导致的渲染异常。
 *
 * 放置位置（见 App.tsx）：
 * - 内容区边界：包住 Layout 内的二级路由，页面崩溃时侧边栏与顶栏仍然可用，
 *   用户可以切换到别的页面继续工作；
 * - 整站边界：包住一级路由，登录页/布局本身崩溃时至少给出可操作的兜底页，
 *   而不是白屏。
 *
 * 刻意不使用 antd 组件：崩溃可能正源于 antd 相关渲染，兜底 UI 必须自成一体，
 * 只依赖内联样式，避免兜底页跟着一起挂掉。
 */
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 崩溃边界是全站唯一保留 console 的位置：此处尚无日志封装可用，
    // 而组件栈是线上白屏唯一的定位线索（`OBS-07` 要求异常日志带上下文）。
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary] 页面渲染异常', error, info.componentStack);
  }

  /** 仅重置边界状态，用于「重试」；若异常是确定性的，会立刻再次进入兜底页 */
  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const title = this.props.title ?? '页面出了点问题';

    return (
      <div
        role="alert"
        style={{
          margin: '48px auto',
          maxWidth: 560,
          padding: '32px 28px',
          borderRadius: 12,
          border: '1px solid #e5e7eb',
          background: '#ffffff',
          textAlign: 'center',
          lineHeight: 1.7,
        }}
      >
        <div style={{ fontSize: 40, marginBottom: 8 }}>⚠️</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 18, color: '#111827' }}>{title}</h2>
        <p style={{ margin: '0 0 20px', fontSize: 13, color: '#6b7280' }}>
          这部分内容渲染失败，其余功能不受影响。你可以先重试；若反复出现，
          请把下面的错误信息连同页面地址反馈给管理员。
        </p>

        <details style={{ textAlign: 'left', marginBottom: 20, fontSize: 12, color: '#6b7280' }}>
          <summary style={{ cursor: 'pointer', marginBottom: 6 }}>错误详情</summary>
          <code
            style={{
              display: 'block',
              padding: '10px 12px',
              borderRadius: 8,
              background: '#f9fafb',
              wordBreak: 'break-all',
              whiteSpace: 'pre-wrap',
            }}
          >
            {error.name}: {error.message}
          </code>
        </details>

        <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
          <button
            type="button"
            onClick={this.handleRetry}
            style={{
              padding: '6px 18px',
              borderRadius: 8,
              border: '1px solid #d1d5db',
              background: '#ffffff',
              color: '#374151',
              cursor: 'pointer',
            }}
          >
            重试
          </button>
          <button
            type="button"
            onClick={this.handleReload}
            style={{
              padding: '6px 18px',
              borderRadius: 8,
              border: '1px solid #1677ff',
              background: '#1677ff',
              color: '#ffffff',
              cursor: 'pointer',
            }}
          >
            刷新页面
          </button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
