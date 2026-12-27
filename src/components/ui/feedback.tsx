"use client";
import { useT } from "@/i18n/client/use-t";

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
  const t = useT("core");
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
            aria-label={t("close")}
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
  const t = useT("core");
  const [pending, setPending] = useState(false);
  return (
    <Dialog title={t("confirmDelete")} close={close}>
      <p className="muted">{t("deletePrompt", { name })}</p>
      <footer>
        <button type="button" className="secondary" onClick={close}>
          {t("cancel")}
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
          {t("remove")}
        </button>
      </footer>
    </Dialog>
  );
}
export function Loading() {
  const t = useT("core");
  return (
    <div role="status" className="center">
      <LoaderCircle className="animate-spin" />
      {t("busy")}
    </div>
  );
}
export function LoadError({ retry }: { retry: () => void }) {
  const t = useT("core");
  return (
    <div role="alert" className="center">
      <CircleAlert />
      <h2>{t("loadFailed")}</h2>
      <p className="muted">{t("loadHelp")}</p>
      <button type="button" className="secondary" onClick={retry}>
        {t("retry")}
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
