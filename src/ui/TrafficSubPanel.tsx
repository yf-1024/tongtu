import { useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { levelOfDelay, levelStyle } from '../app/junctionLevels';
import { CONTROL_NAMES, type TrafficJunctionRow } from '../app/TrafficPanelWatch';
import { type ControlCategory, CONTROL_COLORS } from '../render/signals/JunctionControlOverlay';
import { Button, ListRow, Panel, Segmented, Switch } from './components';
import { GreenWavePanel } from './GreenWavePanel';
import { useUiStore } from './store';
import { hexColor } from './trafficFormat';
import './signal.css';
import './panels.css';

/** 管制方式筛选："全部"再按信号、让行两类挑。 */
type ControlFilter = 'all' | 'signal' | 'signs';

/**
 * 选中"交通"时出现在屏幕右侧：全路网的交通管理。上面是路口清单（按平均等待排序、按管制方式筛选），
 * 下面是绿波入口；进口道加车道在编辑模式选中路段后的圆盘里。
 */
export function TrafficSubPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'traffic');
  const edit = useUiStore((s) => s.trafficEdit);
  const counts = useUiStore((s) => s.trafficPanel?.counts);
  if (!active) return null;
  const wave = edit.mode === 'signal' ? edit.greenWave : null;
  if (wave) {
    return (
      <div className="ui-scope traffic-panel">
        <Panel title="绿波" subtitle={`已选 ${wave.nodeIds.length} 个路口`} onClose={() => app.editGreenWave({ kind: 'exit' })}>
          <GreenWavePanel app={app} wave={wave} />
        </Panel>
      </div>
    );
  }
  return (
    <div className="ui-scope traffic-panel">
      <Panel
        title="交通管理"
        subtitle={counts ? `${counts.total} 个路口 · 信号 ${counts.signal} · 让行 ${counts.signs} · 无控制 ${counts.none}` : undefined}
      >
        <TrafficManagement app={app} />
      </Panel>
    </div>
  );
}

function TrafficManagement({ app }: { app: AppApi }) {
  const info = useUiStore((s) => s.trafficPanel);
  const coloring = useUiStore((s) => s.trafficColoring);
  const [filter, setFilter] = useState<ControlFilter>('all');
  const counts = info?.counts;
  const rows = (info?.rows ?? []).filter((r) => filter === 'all' || r.category === filter);
  const items: { value: ControlFilter; label: string }[] = [
    { value: 'all', label: counts ? `全部 ${counts.total}` : '全部' },
    { value: 'signal', label: counts ? `信号 ${counts.signal}` : '信号' },
    { value: 'signs', label: counts ? `让行 ${counts.signs}` : '让行' },
  ];
  return (
    <>
      <Switch on={coloring} onChange={(on) => app.setTrafficColoring(on)}>
        地图按管制方式着色
      </Switch>
      {coloring && <ControlLegend />}
      <Segmented items={items} value={filter} onChange={(v) => setFilter(v as ControlFilter)} />
      <div className="tj-list">
        {rows.length === 0 ? (
          <div className="panel-note">{info === null ? '正在统计路口…' : filter === 'all' ? '路网上还没有路口' : '没有这个管制方式的路口'}</div>
        ) : (
          rows.map((r) => <JunctionRow key={r.node} row={r} onClick={() => app.showJunction(r.node)} />)
        )}
      </div>
      <Button
        kind="primary"
        onClick={() => {
          app.setTrafficMode('signal');
          app.editGreenWave({ kind: 'enter' });
        }}
      >
        新建绿波：沿一条路串联信号灯
      </Button>
    </>
  );
}

/** 图例：三种管制方式各给手动设置和自动两个色块，和地图着色用同一张颜色表。 */
function ControlLegend() {
  return (
    <div className="tj-legend">
      {(Object.keys(CONTROL_NAMES) as ControlCategory[]).map((c) => (
        <span key={c} className="tj-legend-item">
          <span className="tj-swatch" style={{ background: hexColor(CONTROL_COLORS[c].set) }} />
          <span className="tj-swatch" style={{ background: hexColor(CONTROL_COLORS[c].auto) }} />
          {CONTROL_NAMES[c]}
        </span>
      ))}
      <span className="tj-legend-note">深色为手动设置，浅色为自动</span>
    </div>
  );
}

/** 一行：路况圆点、路口名、管制方式（自动的单独标出）、平均等待。 */
function JunctionRow({ row, onClick }: { row: TrafficJunctionRow; onClick: () => void }) {
  const style = levelStyle(levelOfDelay(row.delay));
  return (
    <ListRow
      leading={
        <span className={style ? 'tj-dot' : 'tj-dot is-unknown'} style={style ? { background: hexColor(style.color) } : undefined} />
      }
      meta={row.delay === null ? '暂无统计' : `等 ${Math.round(row.delay)} 秒`}
      title="点一下，镜头飞过去并选中这个路口"
      onClick={onClick}
    >
      <span className="tj-row-name">{row.name}</span>
      <span className="tj-tag" style={{ color: hexColor(CONTROL_COLORS[row.category].set) }}>
        {CONTROL_NAMES[row.category]}
      </span>
      {row.auto && <span className="tj-tag tj-tag--auto">自动</span>}
    </ListRow>
  );
}
