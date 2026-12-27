"use client";

import { useT } from "@/i18n/client/use-t";
import { Component, type ReactNode } from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";

export interface PanelErrorBoundaryProps {
  /** Human-readable panel name shown in the calm recovery card. */
  panelName: string;
  /** Stable identifier for diagnostics and tests across locale changes. */
  panelId?: string;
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
          data-panel-boundary={this.props.panelId ?? this.props.panelName}
        >
          {this.props.children}
        </div>
      ) : (
        this.props.children
      );
    }

    const { panelName, compact, onClose } = this.props;
    return (
      <PanelRecovery
        panelName={panelName}
        panelId={this.props.panelId}
        compact={compact}
        retry={this.handleRetry}
        onClose={
          onClose &&
          (() => {
            this.setState({ failed: false });
            onClose();
          })
        }
      />
    );
  }
}

function PanelRecovery({
  panelName,
  panelId,
  compact,
  onClose,
  retry,
}: Pick<
  PanelErrorBoundaryProps,
  "panelId" | "panelName" | "compact" | "onClose"
> & {
  retry: () => void;
}) {
  const tPanel = useT("core");
  return (
    <section
      role="alert"
      aria-live="polite"
      data-panel-error-boundary={panelId ?? panelName}
      className={
        compact ? "panel-boundary panel-boundary-compact" : "panel-boundary"
      }
    >
      <div className="panel-boundary-card">
        <div className="panel-boundary-icon" aria-hidden="true">
          <AlertTriangle size={18} />
        </div>
        <div className="panel-boundary-body">
          <strong className="panel-boundary-title">
            {tPanel("panelFailed", { name: panelName })}
          </strong>
          <p className="panel-boundary-desc">{tPanel("panelHelp")}</p>
          <div className="panel-boundary-actions">
            <button
              type="button"
              className="primary"
              data-panel-boundary-retry="true"
              onClick={retry}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>{tPanel("retryPanel")}</span>
            </button>
            {onClose && (
              <button
                type="button"
                className="secondary"
                data-panel-boundary-close="true"
                onClick={onClose}
              >
                <X size={13} aria-hidden="true" />
                <span>{tPanel("closePanel")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
