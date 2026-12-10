import type { ReactNode } from 'react';

/** 底部工具条的外壳 */
export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="ui-toolbar ui-glass">{children}</div>;
}

export function ToolbarSeparator() {
  return <div className="ui-toolbar-sep" />;
}

/** 工具条按钮：图标加两个字的名称；title 写全名和快捷键 */
export function ToolButton({
  icon,
  label,
  selected,
  onClick,
  disabled,
  title,
  forceHover,
}: {
  icon: ReactNode;
  label: string;
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={['ui-tool', selected ? 'is-selected' : '', forceHover ? 'is-hover' : ''].filter(Boolean).join(' ')}
      disabled={disabled}
      title={title}
      onClick={(e) => {
        e.currentTarget.blur();
        onClick?.();
      }}
    >
      {icon}
      {label}
    </button>
  );
}
