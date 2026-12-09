import { AlertTriangle, CheckCircle2, X } from "lucide-react";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastState {
  id: number;
  tone: "success" | "error" | "info";
  message: string;
  action?: ToastAction;
  duration?: number;
}

export function Toast({ toast, onDismiss }: { toast: ToastState | null; onDismiss: () => void }) {
  if (!toast) return null;
  return (
    <div className={`toast toast-${toast.tone}`} role="status">
      {toast.tone === "error" ? (
        <AlertTriangle size={16} />
      ) : toast.tone === "success" ? (
        <CheckCircle2 size={16} />
      ) : null}
      <span>{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            onDismiss();
            toast.action?.onClick();
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" aria-label="关闭提示" onClick={onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}