import type { ReactNode } from 'react';

/** 开关：开关一件事 */
export function Switch({
  on,
  onChange,
  disabled,
  title,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={on ? 'ui-switch is-on' : 'ui-switch'}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
    >
      <span className="ui-switch-track" />
      {children}
    </button>
  );
}
