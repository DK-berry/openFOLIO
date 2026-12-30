"use client";
import { useDelayedLoading } from "./timing";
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
// Workspace and reader have separate toast regions. Carry a failure across
// that boundary once, without adding it to the URL or persisted history.
let nextError: { path: string; text: string; expires: number } | undefined;
export function showErrorOnArrival(path: string, text: string) {
  nextError = { path, text, expires: Date.now() + 15_000 };
}

export function Feedback({ children }: { children: ReactNode }) {
  const t = useT("core");
  const [toast, setToast] = useState<{ text: string; error?: boolean }>();
  const toastRegionRef = useRef<HTMLDivElement>(null);
  const showToast = useCallback((text: string, error?: boolean) => {
    setToast(text ? { text, error } : undefined);
  }, []);
  useEffect(() => {
    if (!nextError) return;
    const frame = requestAnimationFrame(() => {
      const error = nextError;
      nextError = undefined;
      if (error && error.path === window.location.pathname && Date.now() < error.expires)
        showToast(error.text, true);
    });
    return () => cancelAnimationFrame(frame);
  }, [showToast]);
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
    if (!toast || toast.error) return;
    const timer = setTimeout(() => setToast(undefined), 3000);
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
            <span>{toast.text}</span>
            {toast.error && (
              <button type="button" aria-label={t("close")} onClick={() => showToast("")}><X /></button>
            )}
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
export function Loading({ visible }: { visible?: boolean } = {}) {
  const delayed = useDelayedLoading(visible === undefined);
  const t = useT("core");
  return (
    <div role="status" className="center" style={{ visibility: (visible ?? delayed) ? "visible" : "hidden" }}>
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
export function ListSkeleton() {
  const t = useT("core");
  return (
    <div className="folio-skeleton" role="status" aria-label={t("busy")}>
      {[0, 1, 2, 3, 4].map((i) => <div key={i}><i /><i /></div>)}
    </div>
  );
}

export function InlineError({ message, retry, disabled }: {
  message: string;
  retry: () => void;
  disabled?: boolean;
}) {
  const t = useT("core");
  return (
    <div role="alert" className="folio-error">
      <CircleAlert size={15} aria-hidden />
      <span>{message} {t("savedSafe")}</span>
      <button type="button" disabled={disabled} onClick={retry}>{t("retry")}</button>
    </div>
  );
}

export function EmptyState({
  variant = "icon",
  icon,
  title,
  description,
  children,
}: {
  variant?: "preview" | "icon" | "compact" | "rows";
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="center folio-empty" data-empty-variant={variant}>
      {(variant === "preview" || variant === "rows") && (
        <div className="folio-preview" aria-hidden="true"><i /><i /><i /></div>
      )}
      <span className="folio-empty-symbol">{icon}</span>
      <h2>{title}</h2>
      <p className="muted">{description}</p>
      {children}
    </div>
  );
}

export { EmptyState as Empty };
