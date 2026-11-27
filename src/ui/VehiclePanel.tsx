import { vehicleTypeName } from '../core/vehicleTypes';
import type { AppApi } from '../app/AppApi';
import { type VehicleDetails, useUiStore } from './store';
import { distanceText, minSecText } from './trafficFormat';

const STATUS_TEXT = {
  driving: '行驶中',
  rerouting: '等待重新寻路',
  gone: '已离开路网',
  walking: '步行中',
  waiting: '等灯',
  crossing: '过街中',
} as const;

const WAIT_TEXT: Record<VehicleDetails['wait'], string | null> = {
  none: null,
  signal: '等红灯',
  conflict: '路口让行',
  pedestrian: '等行人过街',
  exit: '等出口有空位',
  queue: '排队',
  laneChange: '变道中',
  laneChangeWait: '停着等变道',
};

/** "在等"一行：挡住它的车（带车型）或斑马线上的行人；排队、等出口时说明是哪里的车。 */
function blockerText(d: VehicleDetails): string | null {
  if (d.blocker === 'crosswalk') return '斑马线上的行人';
  if (d.blocker !== 'vehicle' || d.blockerType === null) return null;
  const name = vehicleTypeName(d.blockerType);
  if (d.wait === 'queue') return `前车（${name}）`;
  if (d.wait === 'exit') return `出口车道前的车（${name}）`;
  return name;
}

function gatewayText(node: number, ring: string): string {
  return node < 0 ? '路边' : `出入口 #${node}（${ring}）`;
}

/** 选中一辆车或一个行人时出现在画面左上角：车型（车辆）、速度、已用时间、剩余路程、状态和"跟随"开关。 */
export function VehiclePanel({ app }: { app: AppApi }) {
  const v = useUiStore((s) => s.vehicle);
  if (!v) return null;
  const gone = v.status === 'gone';
  const person = v.kind === 'person';
  const rows: [string, string][] = gone
    ? [['状态', person ? '已到达终点或已移除' : STATUS_TEXT.gone]]
    : [
        ...(person ? [] : [['车型', v.type === null ? '—' : vehicleTypeName(v.type)] as [string, string]]),
        [person ? '步速' : '车速', v.speedKmh === null ? '—' : `${v.speedKmh.toFixed(person ? 1 : 0)} km/h`],
        [person ? '已步行' : '已行驶', v.elapsedSeconds === null ? '—' : minSecText(v.elapsedSeconds)],
        ['剩余路程', v.remainingMeters === null ? '—' : distanceText(v.remainingMeters)],
        ['状态', (v.status === 'driving' && v.details && WAIT_TEXT[v.details.wait]) || STATUS_TEXT[v.status]],
        ...detailRows(v.details),
      ];
  return (
    <div className="tongtu-panel tongtu-vehicle">
      <div className="tongtu-vehicle-head">
        <span>{person ? '行人' : '车辆'} #{v.id}</span>
        <button type="button" className="tongtu-vehicle-close" aria-label="关闭" onClick={() => app.closeVehiclePanel()}>
          ×
        </button>
      </div>
      <dl className="tongtu-traffic-stats tongtu-vehicle-stats">
        {rows.map(([k, val]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
      {!gone && (
        <div className="tongtu-toggles">
          <button
            type="button"
            className={v.follow ? 'tongtu-toggle on' : 'tongtu-toggle'}
            aria-pressed={v.follow}
            onClick={(e) => {
              // 不保留键盘焦点，否则空格（暂停 / 继续）会再次触发这个按钮
              e.currentTarget.blur();
              app.setVehicleFollow(!v.follow);
            }}
          >
            跟随
          </button>
        </div>
      )}
    </div>
  );
}

function detailRows(d: VehicleDetails | null): [string, string][] {
  if (!d) return [];
  const rows: [string, string][] = [];
  const blocker = blockerText(d);
  if (blocker) rows.push(['在等', blocker]);
  rows.push(
    ['起点', gatewayText(d.originNode, '绿圈')],
    ['终点', gatewayText(d.destNode, '红圈')],
    ['道路限速', `${d.speedLimitKmh.toFixed(0)} km/h`],
    ['期望车速', `${d.desiredKmh.toFixed(0)} km/h`],
    ['累计停车', minSecText(d.stopSeconds)],
    ['比畅通多用', minSecText(d.delaySeconds)],
  );
  return rows;
}
