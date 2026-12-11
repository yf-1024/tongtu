import type { AppApi } from '../app/AppApi';
import { levelStyle } from '../app/junctionLevels';
import { congestionBand } from '../app/trafficLayer';
import type { BusiestJunctionRow } from '../app/overviewWatch';
import { Card, GroupTitle, ListRow } from './components';
import { useUiStore } from './store';
import { RATIO_FLAT, SPEED_FLAT, TRIP_FLAT, type Trend, commuteParts, hexColor, trendOf } from './trafficFormat';

/** 信息面板概览页：先给结论（路况、通勤、车速，各和 5 分钟前比），再给最堵的路口和出行方式；明细在"更多数据"里。 */
export function OverviewPage({ app }: { app: AppApi }) {
  const info = useUiStore((s) => s.traffic);
  const overview = useUiStore((s) => s.overview);
  const band = congestionBand(overview?.speedRatio ?? null);
  const before = overview?.before ?? null;
  const tripTime = info && info.averageTripTime > 0 ? info.averageTripTime : null;
  // 车速比要等 Worker 查回来；路网上已经有车但还没查到时写"暂无统计"，别和下面的出行方式矛盾
  const congestionText = band ? band.label : (info?.vehicles ?? 0) > 0 ? '暂无统计' : '没有车';

  const congestionTrend = before && before.speedRatio !== null && overview?.speedRatio != null ? trendOf(overview.speedRatio - before.speedRatio, RATIO_FLAT, true) : null;
  const tripTrend = before && before.tripTime !== null && tripTime !== null ? trendOf(tripTime - before.tripTime, TRIP_FLAT, false) : null;
  const speedTrend = before && info ? trendOf(info.averageSpeedKmh - before.speedKmh, SPEED_FLAT, true) : null;

  return (
    <>
      {info?.demandDisabledReason && (
        <div className="ov-warn">
          <div>不生成车辆：{info.demandDisabledReason}</div>
          <div>道路的断头端会自动成为出入口，至少需要两个</div>
        </div>
      )}
      <GroupTitle>现在的交通（箭头是和 5 分钟前相比）</GroupTitle>
      <div className="ov-blocks">
        <Card>
          <div className="ov-label">整体路况</div>
          <div className="ov-congestion">
            {band && <span className="ov-dot" style={{ background: hexColor(band.color) }} />}
            <span className="ov-congestion-text">{congestionText}</span>
          </div>
          <TrendLine trend={congestionTrend} good="好转" bad="变堵" flat="差不多" />
        </Card>
        <Card>
          <div className="ov-label">平均通勤</div>
          <CommuteValue seconds={tripTime} />
          <TrendLine trend={tripTrend} good="变短" bad="变长" flat="差不多" />
        </Card>
        <Card>
          <div className="ov-label">平均车速</div>
          <div className="ov-number">
            {info ? info.averageSpeedKmh.toFixed(0) : '—'}
            <span className="ov-unit"> km/h</span>
          </div>
          <TrendLine trend={speedTrend} good="变快" bad="变慢" flat="差不多" />
        </Card>
      </div>
      <GroupTitle>最堵的路口</GroupTitle>
      <BusiestList app={app} rows={overview?.busiest ?? []} />
      <GroupTitle>出行方式（路网上现在的数量）</GroupTitle>
      <ModeBar cars={info?.vehicles ?? 0} walkers={info?.walk?.walkers ?? 0} riders={info?.bike?.riders ?? 0} />
    </>
  );
}

function TrendLine({ trend, good, bad, flat }: { trend: Trend | null; good: string; bad: string; flat: string }) {
  if (!trend) return <div className="ov-trend ov-trend--none">还没有对比</div>;
  const text = trend.tone === 'good' ? good : trend.tone === 'bad' ? bad : flat;
  return (
    <div className={`ov-trend ov-trend--${trend.tone}`}>
      {trend.arrow} {text}
    </div>
  );
}

/** 通勤时间的数字写大字、分和秒写小字；值再长也只在卡片内换行。 */
function CommuteValue({ seconds }: { seconds: number | null }) {
  if (seconds === null) return <div className="ov-number">—</div>;
  return (
    <div className="ov-number ov-commute">
      {commuteParts(seconds).map((part, i) => (
        <span key={i} className="ov-commute-part">
          {part.value}
          <span className="ov-unit">{' '}{part.unit}</span>
        </span>
      ))}
    </div>
  );
}

function BusiestList({ app, rows }: { app: AppApi; rows: readonly BusiestJunctionRow[] }) {
  if (rows.length === 0) return <div className="ov-empty">现在没有明显拥堵的路口</div>;
  return (
    <div className="ov-list">
      {rows.map((r, i) => {
        const level = levelStyle(r.level)!;
        return (
          <ListRow key={r.node} title="点一下，镜头飞到这个路口" meta={`${level.label} · 平均等 ${Math.round(r.delay)} 秒`} onClick={() => app.focusJunction(r.node)}>
            <span className="ov-rank">{i + 1}</span>
            <span className="ov-dot" style={{ background: hexColor(level.color) }} />
            {r.name}
          </ListRow>
        );
      })}
    </div>
  );
}

const MODES = [
  { key: 'car', label: '汽车', color: 'var(--ui-mode-car)' },
  { key: 'walk', label: '步行', color: 'var(--ui-mode-walk)' },
  { key: 'bike', label: '自行车', color: 'var(--ui-mode-bike)' },
] as const;

/** 出行方式分段条：三段长度按路网上的数量比例，下面写数量和百分比。 */
export function ModeBar({ cars, walkers, riders }: { cars: number; walkers: number; riders: number }) {
  const counts = [cars, walkers, riders];
  const total = counts[0]! + counts[1]! + counts[2]!;
  if (total === 0) return <div className="ov-empty">路网上还没有出行</div>;
  const percents = percentShares(counts);
  return (
    <div>
      <div className="ov-bar" role="img" aria-label="出行方式占比">
        {MODES.map((m, i) => counts[i]! > 0 && <span key={m.key} style={{ flexGrow: counts[i], background: m.color }} />)}
      </div>
      <div className="ov-legend">
        {MODES.map((m, i) => (
          <span key={m.key}>
            <span className="ov-dot" style={{ background: m.color }} />
            {m.label} {counts[i]!.toLocaleString('en-US')}（{percents[i]}%）
          </span>
        ))}
      </div>
    </div>
  );
}

/** 各份占比（整数百分数），合计恰好 100：按最大余数法分配。 */
export function percentShares(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  const exact = counts.map((c) => (c / total) * 100);
  const result = exact.map(Math.floor);
  let rest = 100 - result.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (rest-- <= 0) break;
    result[i]!++;
  }
  return result;
}
