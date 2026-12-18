import { useEffect, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { TRIP_KIND_NAMES } from '../core/trips/tripModel';
import type { CityStats, ParcelEventKind, ParcelStat } from '../sim/engine/trips/parcelStats';
import { GroupTitle } from './components';

// 选中地块的经营数据（docs/modules/parcel-trips.md"经营数据"）：可达性、通勤、出行结果、门口排队、事件。每秒向模拟取一次。

const EVENT_NAMES: Readonly<Record<ParcelEventKind, string>> = { built: '建成', rezoned: '改性质', cut: '被修路切开' };

/** 人数、岗位数、面积取整，大数加千分位。 */
function n(v: number): string {
  return Math.round(v).toLocaleString('zh-CN');
}

function minutes(v: number | null): string {
  return v === null ? '—' : `${v.toFixed(1)} 分钟`;
}

function percent(v: number | null): string {
  return v === null ? '—' : `${Math.round(v * 100)}%`;
}

function clockText(seconds: number): string {
  return `模拟第 ${Math.floor(seconds / 60)} 分钟`;
}

export function ParcelStatsSection({ app, marker }: { app: AppApi; marker: number }) {
  const [data, setData] = useState<{ parcel: ParcelStat | null; city: CityStats } | null>(null);
  useEffect(() => {
    let stale = false;
    const load = (): void =>
      app.inspectParcelStats(
        (r) => {
          if (r && !stale) setData({ parcel: r.parcels.find((p) => p.marker === marker) ?? null, city: r.city });
        },
        marker,
      );
    load();
    const timer = setInterval(load, 1000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [app, marker]);
  if (!data) return null;
  const { parcel: p, city } = data;
  if (!p) {
    return (
      <>
        <GroupTitle>经营数据</GroupTitle>
        <div className="panel-note">这个地块没有出行（绿地、派出所、消防站），或刚改完还没同步到模拟</div>
      </>
    );
  }
  return (
    <>
      <GroupTitle>经营数据</GroupTitle>
      <div className="zoning-facts">
        <span>出行类型</span>
        <b>{p.kinds.map((k) => TRIP_KIND_NAMES[k.kind]).join('、')}</b>
        {p.residents > 0 && (
          <>
            <span>居住人口</span>
            <b>{n(p.residents)} 人</b>
          </>
        )}
        <span>15 分钟内岗位</span>
        <b>{n(p.access.jobs15)}</b>
        <span>30 分钟内岗位</span>
        <b>{n(p.access.jobs30)}</b>
        <span>15 分钟内商业面积</span>
        <b>{n(p.access.shop15)} m²</b>
        <span>30 分钟内商业面积</span>
        <b>{n(p.access.shop30)} m²</b>
        {p.commute && (
          <>
            <span>平均通勤用时</span>
            <b>{minutes(p.commute.avgMinutes)}</b>
            <span>超过 {city.commuteLimit} 分钟的比例</span>
            <b>{percent(p.commute.overLimit)}</b>
          </>
        )}
        <span>出发 步行/骑车/开车</span>
        <b>
          {p.trips.walk} / {p.trips.bike} / {p.trips.car}
        </b>
        <span>完成 步行/骑车/开车</span>
        <b>
          {p.trips.completed.walk} / {p.trips.completed.bike} / {p.trips.completed.car}
        </b>
        <span>不可达</span>
        <b>{p.trips.unreachable}</b>
        <span>放弃</span>
        <b>{p.trips.gaveUp}</b>
        {p.door && (
          <>
            <span>门口排队</span>
            <b>{p.door.queued} 辆</b>
            <span>门口平均等待</span>
            <b>{p.door.avgWait === null ? '—' : `${Math.round(p.door.avgWait)} 秒`}</b>
            <span>驶出 / 到达</span>
            <b>
              {p.door.departed} / {p.door.arrived}
            </b>
          </>
        )}
      </div>
      <div className="panel-note">
        通勤用时是按目的地权重和选方式概率算的期望；限值按全城居住人口 {n(city.population)} 人取（GB/T 51328 第 3.0.5 条）。全城各方式完成数合计见交通面板
      </div>
      {p.events.length > 0 && (
        <div className="zoning-facts">
          {p.events.slice(-5).map((e, i) => (
            <span key={i} style={{ display: 'contents' }}>
              <span>{clockText(e.time)}</span>
              <b>{EVENT_NAMES[e.kind]}</b>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
