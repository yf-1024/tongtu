import type { CSSProperties, ReactNode } from 'react';
import { CloseIcon } from '../icons';
import { Button } from './Button';

/** 浮在地图上的面板：毛玻璃底；标题区（对象名、一行说明、右上角关闭）加内容区 */
export function Panel({
  title,
  subtitle,
  tabs,
  onClose,
  style,
  children,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  /** 按类别分页的面板用分页代替标题 */
  tabs?: ReactNode;
  onClose?: () => void;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <section className="ui-panel ui-glass" style={style}>
      <header className="ui-panel-head">
        {tabs ?? (
          <div>
            <div className="ui-panel-title">{title}</div>
            {subtitle && <div className="ui-panel-sub">{subtitle}</div>}
          </div>
        )}
        {onClose && <Button kind="text" aria-label="关闭" icon={<CloseIcon />} onClick={onClose} style={{ width: 32, padding: 0 }} />}
      </header>
      <div className="ui-panel-body">{children}</div>
    </section>
  );
}

/** 面板里的分组：组名用 12 px 次要文字色 */
export function GroupTitle({ children }: { children: ReactNode }) {
  return <div className="ui-group-title">{children}</div>;
}

/** 面板里的卡片、数字结论块：只叠半透明白，不加毛玻璃和阴影 */
export function Card({ children }: { children: ReactNode }) {
  return <div className="ui-card">{children}</div>;
}
