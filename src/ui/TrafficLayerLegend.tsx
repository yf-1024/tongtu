import { TRAFFIC_LAYER_LEGENDS } from '../app/trafficLayer';
import { useUiStore } from './store';

/** 分析图层的图例：图层打开时显示在侧栏区域左下角，底部面板上方。 */
export function TrafficLayerLegend() {
  const kind = useUiStore((s) => s.trafficLayer);
  if (!kind) return null;
  const legend = TRAFFIC_LAYER_LEGENDS[kind];
  return (
    <div className="tongtu-panel tongtu-layer-legend" aria-label="图例">
      <div className="tongtu-layer-legend-title">{legend.title}</div>
      {legend.bands.map((b) => (
        <div key={b.label} className="tongtu-layer-legend-row">
          <span className="tongtu-layer-legend-swatch" style={{ background: `#${b.color.toString(16).padStart(6, '0')}` }} />
          {b.label}
        </div>
      ))}
    </div>
  );
}
