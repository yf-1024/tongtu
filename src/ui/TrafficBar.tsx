import type { AppApi } from '../app/AppApi';
import { CONGESTION_BANDS, congestionBand } from '../app/trafficLayer';
import { useUiStore } from './store';
import { commuteText } from './trafficFormat';

/** 右上角、菜单按钮左边的路况条：路况圆点加"路况 · 通勤 N 分钟 · 车 N"，点开信息面板概览页。 */
export function TrafficBar({ app }: { app: AppApi }) {
  const traffic = useUiStore((s) => s.traffic);
  const infoPage = useUiStore((s) => s.infoPage);
  const vehicles = traffic?.vehicles ?? 0;
  // 和概览页的"整体路况"同一个来源：Worker 算的整体车速比（平均车速 ÷ 限速）
  const band = congestionBand(useUiStore((s) => s.overview)?.speedRatio ?? null);
  const color = band?.color ?? CONGESTION_BANDS[0]!.color;
  // 有车但车速比还没查回来时写"暂无统计"，不能写"没有车"
  const label = band ? band.label : vehicles > 0 ? '暂无统计' : '没有车';
  const commute = traffic && traffic.completedTrips > 0 && traffic.averageTripTime > 0 ? commuteText(traffic.averageTripTime) : '—';
  return (
    <button
      type="button"
      className={infoPage === 'overview' ? 'ui-glass tongtu-traffic-bar is-selected' : 'ui-glass tongtu-traffic-bar'}
      title={`${label}${vehicles > 0 ? `，平均车速 ${traffic!.averageSpeedKmh.toFixed(0)} km/h` : ''}；点开信息面板`}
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
