import { useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { TRAFFIC_LAYER_LEGENDS, type TrafficLayerBy, type TrafficLayerKind } from '../app/trafficLayer';
import { type InfoPage, useUiStore } from './store';
import { PerfPage } from './PerfPage';
import { StatsMode } from './TrafficStats';

const PAGES: readonly (readonly [InfoPage, string])[] = [
  ['overview', '概览'],
  ['flow', '交通流量'],
  ['congestion', '拥堵'],
  ['routes', '路线'],
  ['perf', '性能'],
];

const LAYER_BY_ITEMS: readonly (readonly [TrafficLayerBy, string, string])[] = [
  ['road', '按道路', '每个行驶方向画成一整条色带，取各车道里最拥堵的'],
  ['lane', '按车道', '每条车道画一条窄色带，能看出转向车道排队'],
];

/** 点"信息视图"后出现在左下角：按分页看全城的交通数据；流量、拥堵页同时在地图上画对应图层。 */
export function InfoViewPanel({ app }: { app: AppApi }) {
  const page = useUiStore((s) => s.infoPage);
  const devMode = useUiStore((s) => s.devMode);
  // 放在这里而不是概览页里：切到别的页再切回来时，展开状态保持不变
  const [devOpen, setDevOpen] = useState(false);
  const [mixOpen, setMixOpen] = useState(false);
  if (page === null) return null;
  return (
    <div className="tongtu-panel tongtu-subpanel tongtu-traffic tongtu-infoview" aria-label="信息视图">
      <div className="tongtu-infoview-head">
        <div className="tongtu-tabs" role="tablist" aria-label="信息视图分页">
          {PAGES.filter(([id]) => devMode || id !== 'perf').map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === page}
              className={id === page ? 'tongtu-tab active' : 'tongtu-tab'}
              onClick={(e) => {
                e.currentTarget.blur();
                app.setInfoPage(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="tongtu-vehicle-close" aria-label="关闭信息视图" title="关闭（Esc）" onClick={() => app.setInfoPage(null)}>
          ×
        </button>
      </div>
      <div className="tongtu-traffic-scroll">
        {page === 'overview' && <StatsMode app={app} devOpen={devOpen} setDevOpen={setDevOpen} mixOpen={mixOpen} setMixOpen={setMixOpen} />}
        {(page === 'flow' || page === 'congestion') && <LayerPage app={app} kind={page === 'flow' ? 'flow' : 'congestion'} />}
        {page === 'perf' && devMode && <PerfPage app={app} />}
        {page === 'routes' && (
          <div className="tongtu-infoview-note">
            <div>点地图上的车：看它的起终点、路线和速度，车辆信息面板里可以让镜头跟随。</div>
            <div>点路口：看各进口的排队、延误和转向流量。</div>
            <div>要看哪些路上车多，切到“交通流量”或“拥堵”页。</div>
          </div>
        )}
      </div>
    </div>
  );
}

function LayerPage({ app, kind }: { app: AppApi; kind: TrafficLayerKind }) {
  const by = useUiStore((s) => s.trafficLayerBy);
  const legend = TRAFFIC_LAYER_LEGENDS[kind];
  return (
    <>
      <div className="tongtu-segmented" role="group" aria-label="着色单位">
        {LAYER_BY_ITEMS.map(([id, label, title]) => (
          <button key={id} type="button" title={title} className={by === id ? 'active' : ''} onClick={() => app.setTrafficLayerBy(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="tongtu-layer-legend" aria-label="图例">
        <div className="tongtu-layer-legend-title">{legend.title}</div>
        {legend.bands.map((b) => (
          <div key={b.label} className="tongtu-layer-legend-row">
            <span className="tongtu-layer-legend-swatch" style={{ background: `#${b.color.toString(16).padStart(6, '0')}` }} />
            {b.label}
          </div>
        ))}
      </div>
    </>
  );
}
