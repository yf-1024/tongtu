import type { ReactNode } from 'react';

/** 开关：开关一件事 */
export function Switch({
  on,
  onChange,
  disabled,
  title,
  forceHover,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={['ui-switch', on ? 'is-on' : '', forceHover ? 'is-hover' : ''].filter(Boolean).join(' ')}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
    >
      <span className="ui-switch-track" />
      {children}
    </button>
  );
}
