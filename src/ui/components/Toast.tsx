import type { ReactNode } from 'react';
import { CheckCircleIcon, CloseIcon, ErrorIcon, WarningIcon } from '../icons';

/** info：中性的说明（"请点击路段"），没有图标 */
export type ToastKind = 'info' | 'success' | 'warning' | 'error';

const ICONS = { info: null, success: CheckCircleIcon, warning: WarningIcon, error: ErrorIcon };

/** 提示条（通知）：用阴影，不用边框 */
export function Toast({ kind, onClose, title, children }: { kind: ToastKind; onClose?: () => void; title?: string; children: ReactNode }) {
  const Icon = ICONS[kind];
  return (
    <div className={`ui-toast ui-toast--${kind}`} role={kind === 'success' || kind === 'info' ? 'status' : 'alert'} title={title}>
      {Icon && <Icon />}
      <span>{children}</span>
      {onClose && (
        <button type="button" className="ui-toast-close" aria-label="关闭" onClick={onClose}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

/** 工具条上方的操作提示条：只说当前这一步要做什么，后面固定跟"按 ? 看快捷键" */
export function Hint({ children }: { children: ReactNode }) {
  return (
    <div className="ui-hint">
      <span>{children}</span>
      <span className="ui-hint-sep" />
      <span className="ui-hint-help">
        按 <kbd className="ui-kbd">?</kbd> 看快捷键
      </span>
    </div>
  );
}
