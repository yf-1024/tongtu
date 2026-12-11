import type { AppApi } from '../app/AppApi';
import { Card, Panel } from './components';
import { hasJunctionEdit } from './junctionEdit';
import { useUiStore } from './store';
import { distanceText } from './trafficFormat';
import './panels.css';

function colorCss(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

function gatewayText(node: number): string {
  return node < 0 ? '路边' : '对外出入口';
}

const flowText = (n: number): string => `${Math.round(n)}`;

/** 点路段（经过它的车）或路口（各进口的排队、延误和转向流量）时的面板，位置同车辆信息面板，默认在右上角。 */
export function RoadAnalysisPanel({ app }: { app: AppApi }) {
  const p = useUiStore((s) => s.roadAnalysis);
  // 编辑模式选中路口时统计在 JunctionPanel 里，这里不再显示
  const junctionPanel = useUiStore((s) => hasJunctionEdit(s.junctionEdit));
  // 右上角被交通管理面板或路口面板占用时回到左上角；左上角也有信息面板时不再显示（同一位置只放一个面板）
  const sideTaken = useUiStore((s) => s.activeToolId === 'traffic' || hasJunctionEdit(s.junctionEdit));
  const hide = useUiStore((s) => s.infoPage !== null) && sideTaken;
  if (!p || (p.kind === 'junction' && junctionPanel) || hide) return null;
  return (
    <div className={sideTaken ? 'ui-scope road-analysis-panel is-left' : 'ui-scope road-analysis-panel'}>
      <Panel title={p.kind === 'road' ? '这条路的用车' : '路口统计'} onClose={() => app.closeRoadAnalysis()}>
        <RoadAnalysisBody p={p} />
      </Panel>
    </div>
  );
}

function RoadAnalysisBody({ p }: { p: NonNullable<ReturnType<typeof useUiStore.getState>['roadAnalysis']> }) {
  if (p.kind === 'road') {
    return p.directions.length === 0 ? (
      <div className="panel-note">现在没有车的路线经过这里</div>
    ) : (
      <>
        {p.directions.map((d) => (
          <Card key={d.name + d.count}>
            <div className="ra-block">
              <div className="ra-title">
                {d.name}：{d.count} 辆（占路网车辆 {d.percent}%）
              </div>
              {d.groups.map((g) => (
                <div key={`${g.originNode}-${g.destNode}`} className="ra-row">
                  <span className="ra-swatch" style={{ background: colorCss(g.color) }} />
                  <span>
                    {gatewayText(g.originNode)} → {gatewayText(g.destNode)}
                  </span>
                  <span className="ra-count">{g.count} 辆</span>
                </div>
              ))}
            </div>
          </Card>
        ))}
      </>
    );
  }
  return (
    <>
      {p.approaches.map((a) => (
        <Card key={`${a.segment}-${a.direction}`}>
          <div className="ra-block">
            <div className="ra-title">
              {a.worst && <span className="ra-worst" title="排队最长" />}
              {a.name}
            </div>
            <div className="ra-row">
              <span>排队</span>
              <span className="ra-count">
                {a.queueCount} 辆 · {distanceText(a.queueLength)}
              </span>
            </div>
            <div className="ra-row">
              <span>延误（估算）</span>
              <span className="ra-count">{a.delay === null ? '—' : `${Math.round(a.delay)} 秒/车`}</span>
            </div>
            <div className="ra-row">
              <span>流量（辆/小时）</span>
              <span className="ra-count">
                左 {flowText(a.left)} · 直 {flowText(a.straight)} · 右 {flowText(a.right)}
                {a.uturn >= 1 ? ` · 掉头 ${flowText(a.uturn)}` : ''}
              </span>
            </div>
          </div>
        </Card>
      ))}
    </>
  );
}
