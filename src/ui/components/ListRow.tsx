import type { ReactNode } from 'react';
import { ChevronRightIcon } from '../icons';

/** 可点的列表行（最堵的路口、车）：左侧内容、右侧说明和箭头 */
export function ListRow({
  leading,
  meta,
  onClick,
  disabled,
  title,
  forceHover,
  children,
}: {
  leading?: ReactNode;
  meta?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`ui-row${forceHover ? ' is-hover' : ''}`}
      disabled={disabled}
      title={title}
      onClick={(e) => {
        e.currentTarget.blur();
        onClick?.();
      }}
    >
      {leading}
      <span className="ui-row-main">{children}</span>
      {meta && <span className="ui-row-meta">{meta}</span>}
      <span className="ui-row-arrow">
        <ChevronRightIcon />
      </span>
    </button>
  );
}
