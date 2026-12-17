import type { ReactNode } from 'react';
import type { AppApi } from '../app/AppApi';
import { Segmented, Toolbar, ToolbarSeparator, ToolButton } from './components';
import { ClockButton } from './ClockButton';
import { BulldozeIcon, EditIcon, CarIcon, InfoIcon, PauseIcon, RedoIcon, RoadIcon, UndoIcon, ZoningIcon } from './icons';
import { type SimSpeedUi, useUiStore } from './store';

const SPEEDS: readonly SimSpeedUi[] = [0, 1, 2, 4, 6];

interface ToolDef {
  id: string;
  label: string;
  icon: ReactNode;
  title: string;
}

/** 建造类别。公交、地铁做出来后加在这里，没做的不放占位。 */
const BUILD_TOOLS: readonly ToolDef[] = [
  { id: 'road', label: '道路', icon: <RoadIcon />, title: '道路' },
  { id: 'zoning', label: '区划', icon: <ZoningIcon />, title: '区划：画切分线，把街坊切成地块' },
];

/** 修改工具。 */
const MODIFY_TOOLS: readonly ToolDef[] = [
  { id: 'edit', label: '编辑', icon: <EditIcon />, title: '道路编辑（E）' },
  { id: 'traffic', label: '交通', icon: <CarIcon />, title: '交通管理：路口清单、管制着色、绿波' },
  { id: 'bulldoze', label: '拆除', icon: <BulldozeIcon />, title: '拆除（B）' },
];

/** 底部居中的工具条：时刻、倍速、信息、道路、区划、编辑、交通、拆除、撤销、重做。 */
export function ActionBar({ app }: { app: AppApi }) {
  const activeToolId = useUiStore((s) => s.activeToolId);
  const tools = useUiStore((s) => s.tools);
  const history = useUiStore((s) => s.history);
  const infoPage = useUiStore((s) => s.infoPage);
  const speed = useUiStore((s) => s.simSpeed);
  const present = (id: string) => tools.some((t) => t.id === id);
  // 归属这个类别的工具（如匝道工具归道路）启用时也算这个类别
  const isActive = (id: string) => id === activeToolId || tools.some((c) => c.id === activeToolId && c.parent === id);
  const toolButton = (t: ToolDef) => (
    <ToolButton
      key={t.id}
      label={t.label}
      icon={t.icon}
      title={t.title}
      selected={isActive(t.id)}
      // 再点一次当前工具回到浏览
      onClick={() => click(() => app.setActiveTool(isActive(t.id) ? 'browse' : t.id))}
    />
  );
  return (
    <Toolbar>
      <ClockButton app={app} />
      <Segmented
        items={SPEEDS.map((s) => ({
          value: String(s),
          label: s === 0 ? <PauseIcon /> : `${s}×`,
          title: s === 0 ? '暂停（空格）' : `${s} 倍速`,
        }))}
        value={String(speed)}
        onChange={(v) => click(() => app.setSimSpeed(Number(v) as SimSpeedUi))}
      />
      <ToolbarSeparator />
      <ToolButton
        label="信息"
        icon={<InfoIcon />}
        title="信息视图：统计、流量、拥堵、路线"
        selected={infoPage !== null}
        onClick={() => click(() => app.setInfoPage(infoPage === null ? 'overview' : null))}
      />
      {BUILD_TOOLS.filter((t) => present(t.id)).map(toolButton)}
      {MODIFY_TOOLS.filter((t) => present(t.id)).map(toolButton)}
      <ToolbarSeparator />
      <ToolButton
        label="撤销"
        icon={<UndoIcon />}
        disabled={!history.canUndo}
        title={history.undoLabel ? `撤销：${history.undoLabel}（Ctrl+Z）` : '没有可撤销的操作'}
        onClick={() => click(() => app.undo())}
      />
      <ToolButton
        label="重做"
        icon={<RedoIcon />}
        disabled={!history.canRedo}
        title={history.redoLabel ? `重做：${history.redoLabel}（Ctrl+Y）` : '没有可重做的操作'}
        onClick={() => click(() => app.redo())}
      />
    </Toolbar>
  );
}

/** 点完不保留键盘焦点，否则之后按空格（暂停 / 继续）会同时触发这个按钮。 */
function click(action: () => void): void {
  (document.activeElement as HTMLElement | null)?.blur();
  action();
}
