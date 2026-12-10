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
  /**
   * 不能点的原因。不用 disabled：浏览器不给禁用按钮显示 title，玩家就看不出为什么。
   * 用 aria-disabled 保留悬停，点下去不执行。
   */
  blocked?: string;
}

export function Button({ kind = 'secondary', selected, forceHover, icon, iconOnly, blocked, title, onClick, children, ...rest }: ButtonProps) {
  const classes = ['ui-btn', `ui-btn--${kind}`, selected ? 'is-selected' : '', forceHover ? 'is-hover' : '', iconOnly ? 'ui-btn--icon' : ''].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={classes}
      aria-pressed={kind === 'secondary' || kind === 'text' ? selected : undefined}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? title}
      onClick={(e) => {
        // 点完放掉焦点，否则之后按空格（暂停 / 继续）会再触发这个按钮
        e.currentTarget.blur();
        if (blocked) return;
        onClick?.(e);
      }}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
