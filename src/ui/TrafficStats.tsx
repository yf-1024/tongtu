import { clockText } from '../core/dayClock';
import { pedestrianSetting } from '../core/geometry/constants';
import { MOTOR_TYPE_COUNT, VEHICLE_SPECS } from '../core/vehicleTypes';
import type { AppApi } from '../app/AppApi';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { Button, Switch } from './components';
import type { ParcelTripStats } from '../sim/engine/Simulation';
import { type BikeTrafficInfo, type BorderTrafficRow, DEMAND_STEPS, MULTIPLIER_STEPS, TRIP_MULTIPLIER_STEPS, type TrafficDevStats, type TrafficInfo, type WalkTrafficInfo, useUiStore } from './store';
import { demandText, hourMinSecText, minSecText, nearestStep } from './trafficFormat';
import './panels.css';

/** 交通组成只分机动车。 */
const MOTOR_SPECS = VEHICLE_SPECS.slice(0, MOTOR_TYPE_COUNT);

/** 开发者数据里的步行网络叠加层开关；不考虑行人（?pedestrians=off）时车道图里没有步行网络，开关不可用。 */
function WalkOverlayToggle({ app }: { app: AppApi }) {
  const on = useUiStore((s) => s.walkOverlay);
  const enabled = pedestrianSetting.enabled;
  return (
    <Switch
      on={on && enabled}
      blocked={enabled ? undefined : '已关闭行人（?pedestrians=off），无步行网络'}
      title="按步行区域着色，红点为走不通的尽头"
      onChange={(v) => app.setWalkOverlay(v)}
    >
      显示步行网络
    </Switch>
  );
}

/** 交通统计页：出行率滑块；统计和对外出入口并排；交通组成、开发者数据两个折叠按钮，展开的内容依次放在下面。 */
export function StatsMode(props: {
  app: AppApi;
  devOpen: boolean;
  setDevOpen: (open: boolean) => void;
  mixOpen: boolean;
  setMixOpen: (open: boolean) => void;
}) {
  const { app, devOpen, setDevOpen, mixOpen, setMixOpen } = props;
  const demand = useUiStore((s) => s.demandPerMinute);
  const info = useUiStore((s) => s.traffic);
  const mix = useUiStore((s) => s.vehicleMixPercent);
  const walk = useUiStore((s) => s.walkMultiplier);
  const bike = useUiStore((s) => s.bikeMultiplier);
  const tripMultiplier = useUiStore((s) => s.tripMultiplier);
  const devMode = useUiStore((s) => s.devMode);
  const step = nearestStep(DEMAND_STEPS, demand);

  return (
    <>
      <MultiplierSlider
        label="出行倍数"
        title="乘在全部地块出行、货运和过境车流上；0.1～2 倍，默认 1 倍（真实规模）"
        steps={TRIP_MULTIPLIER_STEPS}
        value={tripMultiplier}
        onChange={(v) => app.setTripMultiplier(v)}
      />
      {devMode && (
        <div className="rate-row">
          <span className="row-label">出行率</span>
          <input
            type="range"
            min={0}
            max={DEMAND_STEPS.length - 1}
            step={1}
            value={step}
            aria-label="出行率"
            onChange={(e) => app.setDemandRate(DEMAND_STEPS[Number(e.currentTarget.value)]!)}
            // 不保留键盘焦点，否则空格（暂停 / 继续）会被滑块吞掉
            onPointerUp={(e) => e.currentTarget.blur()}
          />
          <span className="rate-value">{demandText(demand)}</span>
        </div>
      )}
      {devMode && walk !== null && (
        <MultiplierSlider steps={MULTIPLIER_STEPS} label="步行倍数" title="步行出行率 = 步行倍数 × 出行率；为 0 时按过街流量随机到达" value={walk} onChange={(v) => app.setWalkMultiplier(v)} />
      )}
      {devMode && bike !== null && (
        <MultiplierSlider steps={MULTIPLIER_STEPS} label="自行车倍数" title="自行车出行率 = 自行车倍数 × 出行率" value={bike} onChange={(v) => app.setBikeMultiplier(v)} />
      )}
      <div className="traffic-summary">
        <Stats info={info} />
        {info?.trips && <TripStats trips={info.trips} />}
        {info && info.borders.length > 0 && <BorderStats rows={info.borders} />}
        {info?.walk && <WalkStats app={app} walk={info.walk} />}
        {info?.bike && <BikeStats bike={info.bike} />}
      </div>
      <div className="panel-actions">
        <Button kind="text" selected={mixOpen} onClick={() => setMixOpen(!mixOpen)}>
          交通组成{mixOpen ? '' : `：${MOTOR_SPECS.map((spec, i) => `${spec.name} ${mix[i]}%`).join(' · ')}`}
        </Button>
        <Button kind="text" selected={devOpen} onClick={() => setDevOpen(!devOpen)}>
          开发者数据
        </Button>
      </div>
      {mixOpen && (
        <div className="mix-list">
          {MOTOR_SPECS.map((spec, i) => (
            <div key={spec.name} className="mix-row">
              <span>{spec.name}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={mix[i]}
                aria-label={`${spec.name}占比`}
                onChange={(e) => app.setVehicleMixShare(i, Number(e.currentTarget.value))}
                onPointerUp={(e) => e.currentTarget.blur()}
              />
              <span className="mix-value">{mix[i]}%</span>
            </div>
          ))}
        </div>
      )}
      {devOpen && <WalkOverlayToggle app={app} />}
      {devOpen && info && <DevStats dev={info.dev} walk={info.walk} />}
    </>
  );
}

function Stats({ info }: { info: TrafficInfo | null }) {
  const rows: [string, string][] = info
    ? [
        ['路上的汽车', fmt(info.vehicles)],
        ['进出城的路口', fmt(info.gateways)],
        ['排队等着进城的出行', fmt(info.queued)],
        // 出入口排队满（出行率超过路网能放进去的）时出行被丢弃：不显示的话出行率拉高后车辆稀疏却没有任何解释
        ...(info.dev.droppedTrips > 0 ? ([['放弃的出行（进城口排队满）', fmt(info.dev.droppedTrips)]] as [string, string][]) : []),
        ['已到达的出行', fmt(info.completedTrips)],
        ['近 5 分钟平均出行时间', info.completedTrips > 0 && info.averageTripTime > 0 ? minSecText(info.averageTripTime) : '—'],
        ['时刻', `${clockText(info.clock.time)}${info.clock.locked ? '（锁定）' : ''}`],
        ['模拟时间', hourMinSecText(info.simTime)],
      ]
    : [['路上的汽车', '—']];
  return <Grid rows={rows} single />;
}

/** 对外出入口（地图边界上的断头）的累计进出车数。 */
function BorderStats({ rows }: { rows: readonly BorderTrafficRow[] }) {
  return (
    <div className="stat-block">
      <div className="stat-title" title="地图边界断头累计进 / 出城车数">
        进出城的路口<span>进 / 出</span>
      </div>
      <Grid rows={rows.map((r): [string, string] => [r.label, `${fmt(r.departed)} / ${fmt(r.arrived)}`])} single />
    </div>
  );
}

/** 地块出行：各方式的出行量、完成数、不可达数、放弃数，门内等待的车数。开车的完成数、不可达数含过境和货运。 */
function TripStats({ trips }: { trips: ParcelTripStats }) {
  const row = (name: string, m: ParcelTripStats['walk']): [string, string][] => [
    [`${name}出行 / 完成`, `${fmt(m.generated)} / ${fmt(m.completed)}`],
    [`${name}不可达 / 放弃`, `${fmt(m.unreachable)} / ${fmt(m.gaveUp)}`],
  ];
  const rows: [string, string][] = [
    ['门内等待', `${fmt(trips.doorWaiting)} 辆`],
    ...row('步行', trips.walk),
    ...row('骑车', trips.bike),
    ...row('开车', trips.car),
  ];
  return (
    <div className="stat-block">
      <div className="stat-title" title="按地块的出行量、重力模型和用时选出的出行；开车的完成、不可达含过境、货运">
        地块出行
      </div>
      <Grid rows={rows} single />
    </div>
  );
}

/** 步行出行：绕行系数 = 实际走的路程 ÷ 起终点直线距离。 */
function WalkStats({ app, walk }: { app: AppApi; walk: WalkTrafficInfo }) {
  const levelOn = useUiStore((s) => s.walkLevelOverlay);
  const lv = walk.sidewalkLevels;
  const rows: [string, string][] = [
    ['路上的行人', fmt(walk.walkers)],
    ['已走到', fmt(walk.completed)],
    ['平均绕行（实际 ÷ 直线）', walk.averageDetour === null ? '—' : walk.averageDetour.toFixed(2)],
    ['绕路超过一倍的占比', walk.detourOver2Share === null ? '—' : `${(walk.detourOver2Share * 100).toFixed(0)}%`],
    ['走不到而放弃的出行', fmt(walk.unreachable)],
    ...(walk.overflow > 0 ? ([['行人太多而放弃', fmt(walk.overflow)]] as [string, string][]) : []),
    ['平均出行时间', walk.averageTripTime === null ? '—' : minSecText(walk.averageTripTime)],
  ];
  // 长度占比只在打开叠加层时显示，和地图上的颜色对照；一直显示时这一列在 1024×768 的窗口里超出面板高度
  if (levelOn) rows.push(['人行道各级', lv === null ? '—' : `${lv.map((x) => (x * 100).toFixed(0)).join('/')}%`]);
  return (
    <div className="stat-block">
      <div className="stat-title-row">
        <span className="stat-title" title="各服务水平人行道长度占比">
          步行出行
        </span>
        <Switch on={levelOn} title="按近 1 分钟人均面积着色：绿一级、黄绿二级、橙三级、红四级，横道灰色（CJJ 37 表 4.5.2）" onChange={(v) => app.setWalkLevelOverlay(v)}>
          服务水平
        </Switch>
      </div>
      <Grid rows={rows} single />
    </div>
  );
}

/** 自行车出行：混行里程占比 = 在混行车道上骑的里程 ÷ 骑过的总里程。 */
function BikeStats({ bike }: { bike: BikeTrafficInfo }) {
  const rows: [string, string][] = [
    ['路上的自行车', fmt(bike.riders)],
    ['已出发', fmt(bike.departed)],
    ['已骑到', fmt(bike.completed)],
    ['骑不到而放弃的出行', fmt(bike.unreachable)],
    ['没有合适终点', fmt(bike.noDestination)],
    ['修路时移除', fmt(bike.editRemoved)],
    ['平均出行时间', bike.averageTripTime === null ? '—' : minSecText(bike.averageTripTime)],
    ['混行里程占比', bike.mixedShare === null ? '—' : `${(bike.mixedShare * 100).toFixed(0)}%`],
  ];
  return (
    <div className="stat-block">
      <div className="stat-title">自行车出行</div>
      <Grid rows={rows} single />
    </div>
  );
}

function DevStats({ dev, walk }: { dev: TrafficDevStats; walk: WalkTrafficInfo | null }) {
  const rows: [string, string][] = [
    ['每步耗时', `${dev.stepMs.toFixed(2)} ms`],
    ['车道图编译', dev.compileMs === null ? '—' : `${dev.compileMs.toFixed(0)} ms`],
    ['车辆渲染（每帧中位数）', `${dev.renderMs.toFixed(2)} ms`],
    ...dev.junctionDelay.map(
      (d): [string, string] => [`路口延误 · ${ROAD_CLASS_NAMES[d.roadClass]}`, `${d.seconds.toFixed(1)} s（${fmt(d.passes)} 次）`],
    ),
    ['防重叠', fmt(dev.antiOverlap)],
    ['防死锁', fmt(dev.deadlockBreaks)],
    ['不变量违反', dev.invariantViolations === null ? '—（游戏里不检查）' : fmt(dev.invariantViolations)],
    ['变道', fmt(dev.laneChanges)],
    ['强制变道', fmt(dev.mandatoryLaneChanges)],
    ['走错车道改路线', fmt(dev.wrongLaneReroutes)],
    ['重新寻路', fmt(dev.reroutes)],
    ['等待重新寻路', fmt(dev.pendingReroutes)],
    ['无法到达的出行', fmt(dev.unroutable)],
    ['丢失的车辆', fmt(dev.lostVehicles)],
    ['丢弃的出行', fmt(dev.droppedTrips)],
    ['修路时移除的车辆', fmt(dev.editRemovedVehicles)],
    ['修路时丢弃的出行', fmt(dev.editDroppedTrips)],
    ...(walk === null
      ? []
      : ([
          ['行人因拥挤走慢', `${fmt(walk.crowdSlowed)} 人次`],
          ['横道排队最多', `${fmt(walk.crosswalkMaxQueue)} 人`],
          ['横道绿灯没放完', `${fmt(walk.crosswalkLeftovers)} 次`],
        ] as [string, string][])),
  ];
  return <Grid rows={rows} />;
}

function Grid({ rows, single }: { rows: [string, string][]; single?: boolean }) {
  return (
    <dl className={single ? 'stat-grid single' : 'stat-grid'}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt title={k}>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** 出行倍数、步行倍数、自行车倍数共用的档位滑块。 */
function MultiplierSlider({ label, title, steps, value, onChange }: { label: string; title: string; steps: readonly number[]; value: number; onChange: (multiplier: number) => void }) {
  return (
    <div className="rate-row" title={title}>
      <span className="row-label">{label}</span>
      <input
        type="range"
        min={0}
        max={steps.length - 1}
        step={1}
        value={nearestStep(steps, value)}
        aria-label={label}
        onChange={(e) => onChange(steps[Number(e.currentTarget.value)]!)}
        onPointerUp={(e) => e.currentTarget.blur()}
      />
      <span className="rate-value">{value} 倍</span>
    </div>
  );
}
