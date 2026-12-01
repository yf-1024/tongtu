import type { AppApi } from '../app/AppApi';
import { useUiStore } from './store';
import { distanceText } from './trafficFormat';

function colorCss(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

function gatewayText(node: number): string {
  return node < 0 ? '路边' : `出入口 #${node}`;
}

const flowText = (n: number): string => `${Math.round(n)}`;

/** 点路段（经过它的车）或路口（各进口的排队、延误和转向流量）时出现在画面左上角，位置同车辆信息面板。 */
export function RoadAnalysisPanel({ app }: { app: AppApi }) {
  const p = useUiStore((s) => s.roadAnalysis);
  // 选中的路口的统计放在路口编辑面板里（JunctionStats），这里只显示不是路口的节点
  const inJunctionPanel = useUiStore((s) => s.junctionEdit.signal !== null || s.junctionEdit.junction !== null);
  if (!p || (p.kind === 'junction' && inJunctionPanel)) return null;
  return (
    <div className="tongtu-panel tongtu-road-analysis">
      <div className="tongtu-vehicle-head">
        <span>{p.kind === 'road' ? `路段 #${p.segment} 用车` : `路口 #${p.node} 统计`}</span>
        <button type="button" className="tongtu-vehicle-close" aria-label="关闭" onClick={() => app.closeRoadAnalysis()}>
          ×
        </button>
      </div>
      <RoadAnalysisBody p={p} />
    </div>
  );
}

/** 选中路口时放在路口编辑面板里的统计：各进口的排队、延误、流量。 */
export function JunctionStats() {
  const p = useUiStore((s) => s.roadAnalysis);
  if (!p || p.kind !== 'junction') return <div className="tongtu-road-analysis-note">暂无统计</div>;
  return (
    <div className="tongtu-road-analysis-inline">
      <RoadAnalysisBody p={p} />
    </div>
  );
}

function RoadAnalysisBody({ p }: { p: NonNullable<ReturnType<typeof useUiStore.getState>['roadAnalysis']> }) {
  const road = p.kind === 'road';
  return (
    <>
      {road ? (
        p.directions.length === 0 ? (
          <div className="tongtu-road-analysis-note">现在没有车的路线经过这里</div>
        ) : (
          p.directions.map((d) => (
            <div key={d.name + d.count} className="tongtu-road-analysis-block">
              <div className="tongtu-road-analysis-title">
                {d.name}：{d.count} 辆（占路网车辆 {d.percent}%）
              </div>
              {d.groups.map((g) => (
                <div key={`${g.originNode}-${g.destNode}`} className="tongtu-road-analysis-row">
                  <span className="tongtu-road-analysis-swatch" style={{ background: colorCss(g.color) }} />
                  <span>
                    {gatewayText(g.originNode)} → {gatewayText(g.destNode)}
                  </span>
                  <span className="tongtu-road-analysis-count">{g.count} 辆</span>
                </div>
              ))}
            </div>
          ))
        )
      ) : (
        <>
          {p.approaches.map((a) => (
            <div key={`${a.segment}-${a.direction}`} className={`tongtu-road-analysis-block${a.worst ? ' worst' : ''}`}>
              <div className="tongtu-road-analysis-title">{a.name}</div>
              <div className="tongtu-road-analysis-row">
                <span>排队</span>
                <span className="tongtu-road-analysis-count">
                  {a.queueCount} 辆 · {distanceText(a.queueLength)}
                </span>
              </div>
              <div className="tongtu-road-analysis-row">
                <span>延误（估算）</span>
                <span className="tongtu-road-analysis-count">{a.delay === null ? '—' : `${Math.round(a.delay)} 秒/车`}</span>
              </div>
              <div className="tongtu-road-analysis-row">
                <span>流量（辆/小时）</span>
                <span className="tongtu-road-analysis-count">
                  左 {flowText(a.left)} · 直 {flowText(a.straight)} · 右 {flowText(a.right)}
                  {a.uturn >= 1 ? ` · 掉头 ${flowText(a.uturn)}` : ''}
                </span>
              </div>
            </div>
          ))}
        </>
      )}
    </>
  );
}
