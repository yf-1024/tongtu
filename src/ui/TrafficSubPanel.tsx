import type { AppApi } from '../app/AppApi';
import { Button, Panel } from './components';
import { GreenWavePanel } from './GreenWavePanel';
import { WideningPanel } from './TrafficEditPanels';
import { useUiStore } from './store';
import './signal.css';
import './panels.css';

/**
 * 选中"交通"时出现在屏幕右侧：只放不针对单个对象的功能，现在是绿波、进口道加车道。
 * 路口、路段的交通编辑在道路编辑模式下点选后出现（EditPanel、JunctionEditPanel）。
 */
export function TrafficSubPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'traffic');
  const edit = useUiStore((s) => s.trafficEdit);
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
  if (edit.mode === 'widen') {
    return (
      <div className="ui-scope traffic-panel">
        <Panel title="进口道加车道" onClose={() => app.setTrafficMode('stats')}>
          <WideningPanel app={app} segment={edit.segment} />
        </Panel>
      </div>
    );
  }
  return (
    <div className="ui-scope traffic-panel">
      <Panel title="交通管理">
        <div className="panel-note">
          选路口改信号、让行、车道功能，选路段改限速、车型限行等，都在底栏“编辑”进入后点地图上的路口和路段；这里放不针对单个对象的功能。
        </div>
        <div className="panel-actions">
          <Button
            kind="primary"
            onClick={() => {
              app.setTrafficMode('signal');
              app.editGreenWave({ kind: 'enter' });
            }}
          >
            绿波：沿一条路串联信号灯
          </Button>
          <Button onClick={() => app.setTrafficMode('widen')}>进口道加车道：点一段路，在进口端加专用车道</Button>
        </div>
      </Panel>
    </div>
  );
}
