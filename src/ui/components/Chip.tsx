import type { ReactNode } from 'react';

/** 小标签：可多选的开关，如吸附 */
export function Chip({
  selected,
  onChange,
  disabled,
  title,
  forceHover,
  children,
}: {
  selected: boolean;
  onChange: (selected: boolean) => void;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={['ui-chip', selected ? 'is-selected' : '', forceHover ? 'is-hover' : ''].filter(Boolean).join(' ')}
      disabled={disabled}
      title={title}
      onClick={(e) => {
        e.currentTarget.blur();
        onChange(!selected);
      }}
    >
      {children}
    </button>
  );
}
