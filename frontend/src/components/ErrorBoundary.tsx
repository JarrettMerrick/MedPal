
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary] 页面渲染异常', error, info.componentStack);
  }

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
