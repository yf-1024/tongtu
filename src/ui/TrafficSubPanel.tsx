import type { AppApi } from '../app/AppApi';
import { SignalPanel } from './SignalPanel';
import { WideningPanel } from './TrafficEditPanels';
import { useUiStore } from './store';

/**
 * 选中"交通"时出现在屏幕右侧：只放不针对单个对象的功能，现在是绿波。
 * 路口、路段的交通编辑在道路编辑模式下点选后出现（EditPanel、JunctionEditPanel）。
 */
export function TrafficSubPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'traffic');
  const edit = useUiStore((s) => s.trafficEdit);
  if (!active) return null;
  const wave = edit.mode === 'signal' ? edit.greenWave : null;
  return (
    <div className={`tongtu-panel tongtu-subpanel tongtu-traffic${wave ? ' signal' : ''}`}>
      {wave ? (
        <SignalPanel app={app} signal={null} wave={wave} />
      ) : edit.mode === 'widen' ? (
        <div className="tongtu-traffic-scroll">
          <WideningPanel app={app} segment={edit.segment} />
          <button
            type="button"
            className="tongtu-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              app.setTrafficMode('stats');
            }}
          >
            完成
          </button>
        </div>
      ) : (
        <div className="tongtu-traffic-scroll">
          <div className="tongtu-traffic-idle">选路口改信号、让行、车道功能，选路段改限速、车型限行等，都在底栏"编辑"进入后点地图上的路口和路段；这里放不针对单个对象的功能。</div>
          <button
            type="button"
            className="tongtu-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              app.setTrafficMode('signal');
              app.editGreenWave({ kind: 'enter' });
            }}
          >
            绿波：沿一条路串联信号灯
          </button>
          <button
            type="button"
            className="tongtu-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              app.setTrafficMode('widen');
            }}
          >
            进口道加车道：点一段路，在进口端加专用车道
          </button>
        </div>
      )}
    </div>
  );
}
