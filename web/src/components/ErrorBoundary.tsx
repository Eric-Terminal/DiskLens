import React from 'react';

interface State {
  error: Error | null;
}

// 顶层渲染容错边界：防止任何意外数据异常导致整个页面白屏无响应
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="scan-overlay-backdrop">
          <div className="scan-lens-card">
            <h2 className="scan-heading">界面遇到异常并已保护拦截</h2>
            <p className="scan-root-label">{this.state.error.message}</p>
            <button
              type="button"
              className="modal-btn-primary"
              onClick={() => {
                this.setState({ error: null });
                window.location.reload();
              }}
            >
              重新加载界面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
