"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CheckCircle2, CircleAlert, LoaderCircle, X } from "lucide-react";

const ToastContext = createContext<(text: string, error?: boolean) => void>(
  () => {},
);
export const useToast = () => useContext(ToastContext);
export function Feedback({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; error?: boolean }>();
  const toastRegionRef = useRef<HTMLDivElement>(null);
  const showToast = useCallback((text: string, error?: boolean) => {
    setToast(text ? { text, error } : undefined);
  }, []);
  useEffect(() => {
    const region = toastRegionRef.current;
    if (region && typeof region.showPopover === "function") {
      try {
        if (toast) {
          // Re-promote above any newly opened <dialog showModal()> in Top Layer.
          if (region.matches?.(":popover-open")) region.hidePopover();
          region.showPopover();
        } else if (region.matches?.(":popover-open")) {
          region.hidePopover();
        }
      } catch {
        // Fallback cleanly to fixed z-index positioning if popover API is unavailable.
      }
    }
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 3200);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <ToastContext.Provider value={showToast}>
      {children}
      <div
        ref={toastRegionRef}
        role="status"
        aria-live="polite"
        popover="manual"
        data-toast-top-layer="true"
        className="toast-region"
      >
        {toast && (
          <div className="toast">
            {toast.error ? <CircleAlert /> : <CheckCircle2 />}
            {toast.text}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            className="icon"
            aria-label="关闭"
            onClick={close}
          >
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
export function ConfirmDialog({
  name,
  close,
  confirm,
}: {
  name: string;
  close: () => void;
  confirm: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog title="确认删除" close={close}>
      <p className="muted">删除「{name}」后无法恢复。已收录的论文会保留。</p>
      <footer>
        <button type="button" className="secondary" onClick={close}>
          取消
        </button>
        <button
          type="button"
          disabled={pending}
          className="danger"
          onClick={async () => {
            setPending(true);
            try {
              await confirm();
            } finally {
              setPending(false);
            }
          }}
        >
          删除
        </button>
      </footer>
    </Dialog>
  );
}
export function Loading() {
  return (
    <div role="status" className="center">
      <LoaderCircle className="animate-spin" />
      正在载入…
    </div>
  );
}
export function LoadError({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="center">
      <CircleAlert />
      <h2>无法载入数据</h2>
      <p className="muted">
        本地数据暂时未能响应，请点击重试；若持续失败，可前往设置检查后台状态或重新打开应用。
      </p>
      <button type="button" className="secondary" onClick={retry}>
        重试
      </button>
    </div>
  );
}
export function Empty({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="center">
      {icon}
      <h2>{title}</h2>
      <p className="muted">{description}</p>
      {children}
    </div>
  );
}
