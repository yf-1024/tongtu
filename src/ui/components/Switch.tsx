import type { ReactNode } from 'react';

/** 开关：开关一件事 */
export function Switch({
  on,
  onChange,
  disabled,
  title,
  blocked,
  'aria-label': ariaLabel,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
  /** 不能点的原因：用 aria-disabled 保留悬停，title 才能显示 */
  blocked?: string;
  /** 没有文字说明的开关用它区分是哪一个 */
  'aria-label'?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={ariaLabel}
      className={on ? 'ui-switch is-on' : 'ui-switch'}
      disabled={disabled}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? title}
      onClick={(e) => {
        e.currentTarget.blur();
        if (!blocked) onChange(!on);
      }}
    >
      <span className="ui-switch-track" />
      {children}
    </button>
  );
}
