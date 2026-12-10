import type { AppApi } from '../app/AppApi';
import { CONGESTION_BANDS, congestionColor } from '../app/trafficLayer';
import { useUiStore } from './store';

/**
 * 路况圆点用的参考限速（km/h）。统计里只有全路网的平均车速、没有按限速加权的车速比，
 * 这里按城市道路常见的 50 km/h 折算，只用来给圆点上色。
 */
const REFERENCE_SPEED_KMH = 50;

/** 右上角、菜单按钮左边的路况条：路况圆点加"路况 · 通勤 N 分钟 · 车 N"，点开信息面板概览页。 */
export function TrafficBar({ app }: { app: AppApi }) {
  const traffic = useUiStore((s) => s.traffic);
  const infoPage = useUiStore((s) => s.infoPage);
  const vehicles = traffic?.vehicles ?? 0;
  const ratio = traffic && vehicles > 0 ? traffic.averageSpeedKmh / REFERENCE_SPEED_KMH : Number.NaN;
  const color = congestionColor(ratio);
  const band = CONGESTION_BANDS.find((b) => b.color === color)!;
  const commute = traffic && traffic.completedTrips > 0 && traffic.averageTripTime > 0 ? commuteText(traffic.averageTripTime) : '—';
  return (
    <button
      type="button"
      className={infoPage === 'overview' ? 'ui-glass tongtu-traffic-bar is-selected' : 'ui-glass tongtu-traffic-bar'}
      title={`${band.label}${vehicles > 0 ? `，平均车速 ${traffic!.averageSpeedKmh.toFixed(0)} km/h` : ''}；点开信息面板`}
      onClick={(e) => {
        e.currentTarget.blur();
        app.setInfoPage(infoPage === 'overview' ? null : 'overview');
      }}
    >
      <span className="tongtu-traffic-dot" style={{ background: `#${color.toString(16).padStart(6, '0')}` }} />
      <span>路况</span>
      <span className="tongtu-traffic-sep">·</span>
      <span>通勤 {commute}</span>
      <span className="tongtu-traffic-sep">·</span>
      <span>车 {vehicles.toLocaleString('en-US')}</span>
    </button>
  );
}

function commuteText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 1 ? '不到 1 分钟' : `${minutes} 分钟`;
}
