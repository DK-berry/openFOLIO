"use client";

import { Component, type ReactNode } from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";

export interface PanelErrorBoundaryProps {
  /** Human-readable panel name shown in the calm recovery card. */
  panelName: string;
  /** Optional key; changing this key automatically resets a captured error. */
  resetKey?: string | number | null;
  /** Optional compact styling for narrow drawers or sidebars. */
  compact?: boolean;
  /** Optional callback to dismiss the failing panel (e.g. drawer/lightbox/parallel pane). */
  onClose?: () => void;
  /** Optional callback invoked when the user clicks retry. */
  onReset?: () => void;
  children: ReactNode;
}

type State = {
  failed: boolean;
  retryCount: number;
};

/**
 * Isolated sub-panel React Error Boundary.
 * Ensures a malformed PDF, broken lightbox clip, Steward card, or 2D board
 * never tears down the surrounding workspace or reader.
 */
export class PanelErrorBoundary extends Component<
  PanelErrorBoundaryProps,
  State
> {
  state: State = { failed: false, retryCount: 0 };

  // Exceptions can contain file names, document text or private API details.
  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidUpdate(prevProps: PanelErrorBoundaryProps) {
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  handleRetry = () => {
    this.setState((prev) => ({
      failed: false,
      retryCount: prev.retryCount + 1,
    }));
    this.props.onReset?.();
  };

  render() {
    const { failed, retryCount } = this.state;
    if (!failed) {
      return retryCount > 0 ? (
        <div
          key={retryCount}
          style={{ display: "contents" }}
          data-panel-boundary={this.props.panelName}
        >
          {this.props.children}
        </div>
      ) : (
        this.props.children
      );
    }

    const { panelName, compact, onClose } = this.props;
    return (
      <section
        role="alert"
        aria-live="polite"
        data-panel-error-boundary={panelName}
        className={compact ? "panel-boundary panel-boundary-compact" : "panel-boundary"}
      >
        <div className="panel-boundary-card">
          <div className="panel-boundary-icon" aria-hidden="true">
            <AlertTriangle size={18} />
          </div>
          <div className="panel-boundary-body">
            <strong className="panel-boundary-title">
              「{panelName}」暂时遇到渲染异常
            </strong>
            <p className="panel-boundary-desc">
              其余工作区与已保存数据不受影响，可点击重试局部恢复该面板。
            </p>
            <div className="panel-boundary-actions">
              <button
                type="button"
                className="primary"
                data-panel-boundary-retry="true"
                onClick={this.handleRetry}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>重试加载</span>
              </button>
              {onClose && (
                <button
                  type="button"
                  className="secondary"
                  data-panel-boundary-close="true"
                  onClick={() => {
                    this.setState({ failed: false });
                    onClose();
                  }}
                >
                  <X size={13} aria-hidden="true" />
                  <span>关闭面板</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }
}
