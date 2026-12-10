import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonKind = 'primary' | 'secondary' | 'text' | 'danger';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  kind?: ButtonKind;
  /** 次要按钮、文字按钮的选中；危险按钮的二次确认；主要按钮的按下 */
  selected?: boolean;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
  icon?: ReactNode;
  /** 只有图标、宽等于高（关闭等） */
  iconOnly?: boolean;
}

export function Button({ kind = 'secondary', selected, forceHover, icon, iconOnly, children, ...rest }: ButtonProps) {
  const classes = ['ui-btn', `ui-btn--${kind}`, selected ? 'is-selected' : '', forceHover ? 'is-hover' : '', iconOnly ? 'ui-btn--icon' : ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} aria-pressed={kind === 'secondary' || kind === 'text' ? selected : undefined} {...rest}>
      {icon}
      {children}
    </button>
  );
}
