import type { ReactNode } from 'react';

export interface SegmentedItem<T extends string> {
  value: T;
  label: ReactNode;
  /** 快捷键标记 */
  keyHint?: string;
  disabled?: boolean;
  title?: string;
  /** 规范页用：固定显示悬停样式 */
  forceHover?: boolean;
}

/** 几选一 */
export function Segmented<T extends string>({ items, value, onChange }: { items: SegmentedItem<T>[]; value: T; onChange: (value: T) => void }) {
  return (
    <div className="ui-seg" role="radiogroup">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={item.value === value}
          aria-disabled={item.disabled ? true : undefined}
          className={['ui-seg-item', item.value === value ? 'is-selected' : '', item.forceHover ? 'is-hover' : ''].filter(Boolean).join(' ')}
          title={item.title}
          onClick={(e) => {
            e.currentTarget.blur();
            if (!item.disabled) onChange(item.value);
          }}
        >
          {item.label}
          {item.keyHint && <kbd className="ui-kbd">{item.keyHint}</kbd>}
        </button>
      ))}
    </div>
  );
}
