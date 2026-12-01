import type { ReactNode } from 'react';
import type { AppApi } from '../app/AppApi';
import { BulldozeIcon, EditIcon, CarIcon, InfoIcon, PauseIcon, RedoIcon, RoadIcon, UndoIcon } from './icons';
import { type SaveStatus, type SimSpeedUi, useUiStore } from './store';

const SAVE_TEXT: Readonly<Record<SaveStatus, string>> = {
  saved: '已保存',
  pending: '待保存…',
  error: '保存失败',
  off: '不保存',
};

const SPEEDS: readonly SimSpeedUi[] = [0, 1, 2, 4, 6];

/** 建造类别：中间一区。区划、公交、地铁做出来后加在这里，没做的不放占位。 */
const BUILD_TOOLS: readonly { id: string; label: string; icon: ReactNode; title: string }[] = [
  { id: 'road', label: '道路', icon: <RoadIcon />, title: '道路' },
];

/** 修改工具：右边一区。 */
const MODIFY_TOOLS: readonly { id: string; label: string; icon: ReactNode; title: string }[] = [
  { id: 'edit', label: '编辑', icon: <EditIcon />, title: '道路编辑：点路、路口选中后修改（E）' },
  { id: 'traffic', label: '交通管理', icon: <CarIcon />, title: '交通管理：改信号、车道功能、限速、车型限行' },
  { id: 'bulldoze', label: '拆除', icon: <BulldozeIcon />, title: '拆除（B）' },
];

/**
 * 底部居中的操作栏，三区：左 时间和查看（时间控制、车辆数和平均车速、保存状态、信息视图），
 * 中 建造（道路），右 修改工具（交通管理、拆除、撤销、重做）。
 */
export function ActionBar({ app }: { app: AppApi }) {
  const activeToolId = useUiStore((s) => s.activeToolId);
  const tools = useUiStore((s) => s.tools);
  const history = useUiStore((s) => s.history);
  const infoPage = useUiStore((s) => s.infoPage);
  const speed = useUiStore((s) => s.simSpeed);
  const traffic = useUiStore((s) => s.traffic);
  const saveStatus = useUiStore((s) => s.saveStatus);
  const vehicles = traffic?.vehicles ?? 0;
  const present = (id: string) => tools.some((t) => t.id === id);
  // 归属这个类别的工具（如匝道工具归道路）启用时也算这个类别
  const isActive = (id: string) => id === activeToolId || tools.some((c) => c.id === activeToolId && c.parent === id);
  const toolButton = (t: { id: string; label: string; icon: ReactNode; title: string }) => (
    <BarButton
      key={t.id}
      label={t.label}
      icon={t.icon}
      title={t.title}
      active={isActive(t.id)}
      // 再点一次当前工具回到浏览
      onClick={() => app.setActiveTool(isActive(t.id) ? 'browse' : t.id)}
    />
  );
  return (
    <div className="tongtu-panel tongtu-actionbar">
      <div className="tongtu-bar-zone left">
        <div className="tongtu-time">
          <div className="tongtu-speed" role="group" aria-label="模拟速度">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className={speed === s ? 'active' : ''}
                title={s === 0 ? '暂停（空格）' : `${s} 倍速`}
                aria-pressed={speed === s}
                onClick={(e) => {
                  // 不保留键盘焦点，否则之后按空格会同时触发这个按钮
                  e.currentTarget.blur();
                  app.setSimSpeed(s);
                }}
              >
                {s === 0 ? <PauseIcon /> : `${s}×`}
              </button>
            ))}
          </div>
          <div className="tongtu-time-info">
            <span className="tongtu-time-vehicles" title="路网上的车辆数和平均车速">
              车辆 {vehicles.toLocaleString('en-US')}
              {traffic && vehicles > 0 ? ` · ${traffic.averageSpeedKmh.toFixed(0)} km/h` : ''}
            </span>
            <span className={`tongtu-time-save save-${saveStatus}`}>{SAVE_TEXT[saveStatus]}</span>
          </div>
        </div>
        <BarButton
          label="信息视图"
          icon={<InfoIcon />}
          title="信息视图：交通统计、流量、拥堵、路线"
          active={infoPage !== null}
          onClick={() => app.setInfoPage(infoPage === null ? 'overview' : null)}
        />
      </div>
      <div className="tongtu-bar-sep" />
      <div className="tongtu-bar-zone">{BUILD_TOOLS.filter((t) => present(t.id)).map(toolButton)}</div>
      <div className="tongtu-bar-sep" />
      <div className="tongtu-bar-zone">
        {MODIFY_TOOLS.filter((t) => present(t.id)).map(toolButton)}
        <BarButton
          label="撤销"
          icon={<UndoIcon />}
          disabled={!history.canUndo}
          title={history.undoLabel ? `撤销：${history.undoLabel}（Ctrl+Z）` : '没有可撤销的操作'}
          onClick={() => app.undo()}
        />
        <BarButton
          label="重做"
          icon={<RedoIcon />}
          disabled={!history.canRedo}
          title={history.redoLabel ? `重做：${history.redoLabel}（Ctrl+Y）` : '没有可重做的操作'}
          onClick={() => app.redo()}
        />
      </div>
    </div>
  );
}

function BarButton(props: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={props.active ? 'tongtu-bar-button active' : 'tongtu-bar-button'}
      disabled={props.disabled}
      title={props.title ?? props.label}
      aria-label={props.label}
      onClick={(e) => {
        // 不保留键盘焦点，否则之后按空格（暂停 / 继续）会同时触发这个按钮
        e.currentTarget.blur();
        props.onClick();
      }}
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}
