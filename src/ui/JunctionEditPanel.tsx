import type { AppApi } from '../app/AppApi';
import type { TrafficEditInfo } from '../tools/trafficEditTypes';
import { Panel } from './components';
import { MidCrossingPanel, SideOpeningPanel, UturnOpeningPanel } from './TrafficEditPanels';
import './signal.css';

/**
 * 选中掉头开口、路段人行横道或主辅路进出口时的小面板（没有圆盘：位置直接在地图上拖，Delete 删除，面板只放地图上表达不了的设置）。
 */
export function JunctionEditPanel({ app, edit }: { app: AppApi; edit: TrafficEditInfo }) {
  const page = edit.mode;
  if (page !== 'uturn' && page !== 'crossing' && page !== 'side') return null;
  const title = page === 'uturn' ? '掉头开口' : page === 'side' ? (edit.side?.name ?? '出口、入口') : '路段人行横道';
  return (
    <div className="ui-scope traffic-panel">
      <Panel title={title}>
        {page === 'uturn' ? (
          <UturnOpeningPanel app={app} opening={edit.uturn} />
        ) : page === 'side' ? (
          <SideOpeningPanel app={app} side={edit.side} />
        ) : (
          <MidCrossingPanel app={app} crossing={edit.crossing} />
        )}
      </Panel>
    </div>
  );
}
