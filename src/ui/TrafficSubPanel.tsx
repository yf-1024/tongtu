import { useEffect, useState } from 'react';
import { pedestrianSetting } from '../core/geometry/constants';
import { MOTOR_TYPE_COUNT, VEHICLE_SPECS } from '../core/vehicleTypes';

/** 交通组成只分机动车。 */
const MOTOR_SPECS = VEHICLE_SPECS.slice(0, MOTOR_TYPE_COUNT);
import type { AppApi } from '../app/AppApi';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { SignalPanel } from './SignalPanel';
import { type BikeTrafficInfo, type BorderTrafficRow, DEMAND_STEPS, MULTIPLIER_STEPS, type TrafficDevStats, type TrafficInfo, type WalkTrafficInfo, useUiStore } from './store';
import { JunctionDetailPanel, LaneLinksPanel, SolidLinePanel, SpeedLimitPanel, MidCrossingPanel, TRAFFIC_GROUPS, type TrafficPage, UturnOpeningPanel, VehicleBanPanel, WideningPanel } from './TrafficEditPanels';
import { demandText, hourMinSecText, minSecText, nearestStep } from './trafficFormat';

/** 选中"交通"时出现在屏幕右侧：顶部两行是分组和组里的页，下面是当前页的内容。 */
export function TrafficSubPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'traffic');
  const edit = useUiStore((s) => s.trafficEdit);
  // 放在这里而不是交通统计页里：切到别的页再切回来时，展开状态保持不变
  const [devOpen, setDevOpen] = useState(false);
  const [mixOpen, setMixOpen] = useState(false);
  // 每组上次看的页：点分组回到这一页
  const [lastPages, setLastPages] = useState<readonly TrafficPage[]>(() => TRAFFIC_GROUPS.map((g) => g.pages[0]!.id));
  const page: TrafficPage = edit.mode === 'signal' && edit.greenWave ? 'wave' : edit.mode;
  const groupIndex = TRAFFIC_GROUPS.findIndex((g) => g.pages.some((p) => p.id === page));
  // 绿波的"完成"、Esc 也会换页，所以按当前页记，而不是只在点页签时记
  useEffect(() => setLastPages((old) => old.map((p, i) => (i === groupIndex ? page : p))), [page, groupIndex]);
  if (!active) return null;
  const group = TRAFFIC_GROUPS[groupIndex]!;
  const open = (next: TrafficPage) => {
    if (next === page) return;
    if (next === 'wave') {
      app.setTrafficMode('signal');
      app.editGreenWave({ kind: 'enter' });
    } else if (page === 'wave' && next === 'signal') {
      app.editGreenWave({ kind: 'exit' });
    } else {
      app.setTrafficMode(next);
    }
  };
  const modeClass = page === 'signal' || page === 'wave' || page === 'stats' ? ` ${page === 'wave' ? 'signal' : page}` : '';
  return (
    <div className={`tongtu-panel tongtu-subpanel tongtu-traffic${modeClass}`}>
      <div className="tongtu-tabs" role="tablist" aria-label="交通面板分组">
        {TRAFFIC_GROUPS.map((g, gi) => (
          <button
            key={g.label}
            type="button"
            role="tab"
            aria-selected={gi === groupIndex}
            className={gi === groupIndex ? 'tongtu-tab active' : 'tongtu-tab'}
            onClick={(e) => {
              e.currentTarget.blur();
              open(lastPages[gi]!);
            }}
          >
            {g.label}
          </button>
        ))}
      </div>
      {group.pages.length > 1 && (
        <div className="tongtu-tabs tongtu-subtabs" role="tablist" aria-label={group.label}>
          {group.pages.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === page}
              className={p.id === page ? 'tongtu-tab active' : 'tongtu-tab'}
              onClick={(e) => {
                e.currentTarget.blur();
                open(p.id);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      {edit.mode === 'signal' ? (
        // 信号与让行、绿波页的标题行、配时编辑器各自分区滚动（signal.css）
        <SignalPanel app={app} signal={edit.signal} wave={edit.greenWave} />
      ) : (
        <div className="tongtu-traffic-scroll">
          {edit.mode === 'stats' && (
            <StatsMode app={app} devOpen={devOpen} setDevOpen={setDevOpen} mixOpen={mixOpen} setMixOpen={setMixOpen} />
          )}
          {edit.mode === 'links' && <LaneLinksPanel app={app} junction={edit.junction} />}
          {edit.mode === 'detail' && <JunctionDetailPanel app={app} detail={edit.detail} />}
          {edit.mode === 'solid' && <SolidLinePanel app={app} segment={edit.segment} />}
          {edit.mode === 'speed' && <SpeedLimitPanel app={app} segment={edit.segment} />}
          {edit.mode === 'ban' && <VehicleBanPanel app={app} segment={edit.segment} />}
          {edit.mode === 'widen' && <WideningPanel app={app} segment={edit.segment} />}
          {edit.mode === 'uturn' && <UturnOpeningPanel app={app} opening={edit.uturn} />}
          {edit.mode === 'crossing' && <MidCrossingPanel app={app} crossing={edit.crossing} />}
        </div>
      )}
    </div>
  );
}

/** 开发者数据里的步行网络叠加层开关；不考虑行人（?pedestrians=off）时车道图里没有步行网络，开关不可用。 */
function WalkOverlayToggle({ app }: { app: AppApi }) {
  const on = useUiStore((s) => s.walkOverlay);
  const enabled = pedestrianSetting.enabled;
  return (
    <label className="tongtu-traffic-walk-toggle" title="颜色区分互相走不到的步行区域，红点是走不通的尽头">
      <input type="checkbox" checked={on && enabled} disabled={!enabled} onChange={(e) => app.setWalkOverlay(e.currentTarget.checked)} />
      {enabled ? '显示步行网络（颜色区分互相走不到的区域，红点是尽头）' : '步行网络（已关闭行人，不可用）'}
    </label>
  );
}

/** 交通统计页：出行率滑块；统计和对外出入口并排；交通组成、开发者数据两个折叠按钮，展开的内容依次放在下面。 */
function StatsMode(props: {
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
  const step = nearestStep(DEMAND_STEPS, demand);

  return (
    <>
      <div className="tongtu-traffic-demand">
        <span>出行率</span>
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
        <span className="tongtu-traffic-demand-value">{demandText(demand)}</span>
      </div>
      {walk !== null && (
        <MultiplierSlider label="步行倍数" title="步行出行率 = 步行倍数 × 出行率；为 0 时横道上的行人按估计的过街流量随机到达" value={walk} onChange={(v) => app.setWalkMultiplier(v)} />
      )}
      {bike !== null && (
        <MultiplierSlider label="自行车倍数" title="自行车出行率 = 自行车倍数 × 出行率" value={bike} onChange={(v) => app.setBikeMultiplier(v)} />
      )}
      {info?.demandDisabledReason && (
        <div className="tongtu-traffic-warn">
          <div>不生成车辆：{info.demandDisabledReason}</div>
          <div>道路的断头端会自动成为出入口，至少需要两个</div>
        </div>
      )}
      <div className="tongtu-traffic-summary">
        <Stats info={info} />
        {info && info.borders.length > 0 && <BorderStats rows={info.borders} />}
        {info?.walk && <WalkStats app={app} walk={info.walk} />}
        {info?.bike && <BikeStats bike={info.bike} />}
      </div>
      <div className="tongtu-traffic-toggles">
        <button
          type="button"
          className="tongtu-traffic-dev-toggle"
          onClick={(e) => {
            e.currentTarget.blur();
            setMixOpen(!mixOpen);
          }}
        >
          {mixOpen ? '▾ 交通组成' : `▸ 交通组成：${MOTOR_SPECS.map((spec, i) => `${spec.name} ${mix[i]}%`).join(' · ')}`}
        </button>
        <button
          type="button"
          className="tongtu-traffic-dev-toggle"
          onClick={(e) => {
            e.currentTarget.blur();
            setDevOpen(!devOpen);
          }}
        >
          {devOpen ? '▾' : '▸'} 开发者数据
        </button>
      </div>
      {mixOpen && (
        <div className="tongtu-traffic-mix">
          {MOTOR_SPECS.map((spec, i) => (
            <div key={spec.name} className="tongtu-traffic-mix-row">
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
              <span className="tongtu-traffic-mix-value">{mix[i]}%</span>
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
        ['车辆', fmt(info.vehicles)],
        ['平均车速', `${info.averageSpeedKmh.toFixed(0)} km/h`],
        ['出入口', fmt(info.gateways)],
        ['等待驶入', fmt(info.queued)],
        // 出入口排队满（出行率超过路网能放进去的）时出行被丢弃：不显示的话出行率拉高后车辆稀疏却没有任何解释
        ...(info.dev.droppedTrips > 0 ? ([['丢弃的出行（出入口排队已满）', fmt(info.dev.droppedTrips)]] as [string, string][]) : []),
        ['已完成出行', fmt(info.completedTrips)],
        ['近 5 分钟出行时间', info.completedTrips > 0 && info.averageTripTime > 0 ? minSecText(info.averageTripTime) : '—'],
        ['模拟时间', hourMinSecText(info.simTime)],
      ]
    : [['车辆', '—']];
  return <Grid rows={rows} single />;
}

/** 对外出入口（地图边界上的断头）的累计进出车数。 */
function BorderStats({ rows }: { rows: readonly BorderTrafficRow[] }) {
  return (
    <div className="tongtu-traffic-borders">
      <div className="tongtu-traffic-mix-title tongtu-traffic-walk-title" title="地图边界上的断头：累计进城车数 / 出城车数">
        对外出入口
        <span>进 / 出</span>
      </div>
      <Grid rows={rows.map((r): [string, string] => [r.label, `${fmt(r.departed)} / ${fmt(r.arrived)}`])} single />
    </div>
  );
}

/** 步行出行：绕行系数 = 实际走的路程 ÷ 起终点直线距离。 */
function WalkStats({ app, walk }: { app: AppApi; walk: WalkTrafficInfo }) {
  const levelOn = useUiStore((s) => s.walkLevelOverlay);
  const lv = walk.sidewalkLevels;
  const rows: [string, string][] = [
    ['路网上的行人', fmt(walk.walkers)],
    ['已完成', fmt(walk.completed)],
    ['平均绕行系数', walk.averageDetour === null ? '—' : walk.averageDetour.toFixed(2)],
    ['绕行系数大于 2', walk.detourOver2Share === null ? '—' : `${(walk.detourOver2Share * 100).toFixed(0)}%`],
    ['走不到而放弃', fmt(walk.unreachable)],
    ...(walk.overflow > 0 ? ([['行人太多而放弃', fmt(walk.overflow)]] as [string, string][]) : []),
    ['平均出行时间', walk.averageTripTime === null ? '—' : minSecText(walk.averageTripTime)],
  ];
  // 长度占比只在打开叠加层时显示，和地图上的颜色对照；一直显示时这一列在 1024×768 的窗口里超出面板高度
  if (levelOn) rows.push(['人行道各级', lv === null ? '—' : `${lv.map((x) => (x * 100).toFixed(0)).join('/')}%`]);
  return (
    <div className="tongtu-traffic-borders">
      <div className="tongtu-traffic-mix-title tongtu-traffic-walk-title" title="人行道各级：服务水平一至四级的人行道长度占比">
        步行出行
        <label className="tongtu-traffic-walk-toggle" title="按近 1 分钟的人均面积着色（CJJ 37 表 4.5.2）：绿一级、黄绿二级、橙三级、红四级，横道灰色">
          <input type="checkbox" checked={levelOn} onChange={(e) => app.setWalkLevelOverlay(e.currentTarget.checked)} />
          服务水平
        </label>
      </div>
      <Grid rows={rows} single />
    </div>
  );
}

/** 自行车出行：混行里程占比 = 在混行车道上骑的里程 ÷ 骑过的总里程。 */
function BikeStats({ bike }: { bike: BikeTrafficInfo }) {
  const rows: [string, string][] = [
    ['路网上的自行车', fmt(bike.riders)],
    ['已出发', fmt(bike.departed)],
    ['已完成', fmt(bike.completed)],
    ['骑不到而放弃', fmt(bike.unreachable)],
    ['没有合适终点', fmt(bike.noDestination)],
    ['修路时移除', fmt(bike.editRemoved)],
    ['平均出行时间', bike.averageTripTime === null ? '—' : minSecText(bike.averageTripTime)],
    ['混行里程占比', bike.mixedShare === null ? '—' : `${(bike.mixedShare * 100).toFixed(0)}%`],
  ];
  return (
    <div className="tongtu-traffic-borders">
      <div className="tongtu-traffic-mix-title">自行车出行</div>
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
  return <Grid rows={rows} dev />;
}

function Grid({ rows, dev, single }: { rows: [string, string][]; dev?: boolean; single?: boolean }) {
  return (
    <dl className={`tongtu-traffic-stats${dev ? ' dev' : ''}${single ? ' single' : ''}`}>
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

/** 步行倍数、自行车倍数共用的档位滑块。 */
function MultiplierSlider({ label, title, value, onChange }: { label: string; title: string; value: number; onChange: (multiplier: number) => void }) {
  return (
    <div className="tongtu-traffic-demand" title={title}>
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={MULTIPLIER_STEPS.length - 1}
        step={1}
        value={nearestStep(MULTIPLIER_STEPS, value)}
        aria-label={label}
        onChange={(e) => onChange(MULTIPLIER_STEPS[Number(e.currentTarget.value)]!)}
        onPointerUp={(e) => e.currentTarget.blur()}
      />
      <span className="tongtu-traffic-demand-value">{value} 倍</span>
    </div>
  );
}
