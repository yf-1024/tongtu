import type { MouseEvent, ReactNode } from 'react';

// 信号模式子面板共用的小部件。

/** 点完放掉焦点，否则之后按空格（暂停 / 继续）会再触发这个按钮。 */
export function blurAfter(fn: () => void) {
  return (e: MouseEvent<HTMLElement>) => {
    e.currentTarget.blur();
    fn();
  };
}

/**
 * 相位里的流向箭头：blocked 不为 null 时不能点。没有用 disabled 属性，是因为禁用按钮收不到悬停事件，
 * title 写的原因就显示不出来；改用 aria-disabled 保留悬停，点下去不执行。
 */
export function GatedButton(props: {
  readonly className: string;
  readonly blocked: string | null;
  readonly title?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly label?: string;
  readonly pressed?: boolean;
}) {
  const { className, blocked, title, onClick, children, label, pressed } = props;
  return (
    <button
      type="button"
      className={blocked ? `${className} blocked` : className}
      aria-disabled={blocked ? true : undefined}
      aria-label={label}
      aria-pressed={pressed}
      title={blocked ?? title}
      onClick={(e) => {
        e.currentTarget.blur();
        if (!blocked) onClick();
      }}
    >
      {children}
    </button>
  );
}

/** 流向箭头的字符。 */
export const TURN_GLYPHS = { left: '↰', straight: '↑', right: '↱' } as const;
