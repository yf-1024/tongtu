import { vehicleTypeName } from '../core/vehicleTypes';
import type { AppApi } from '../app/AppApi';
import { Panel, Switch } from './components';
import { type VehicleDetails, useUiStore } from './store';
import { hasJunctionEdit } from './junctionEdit';
import { distanceText, minSecText } from './trafficFormat';
import './panels.css';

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
  return node < 0 ? '路边' : `出入口（${ring}）`;
}

/** 选中一辆车或一个行人时出现：车型（车辆）、速度、已用时间、剩余路程、状态和"跟随"开关；默认在右上角。 */
export function VehiclePanel({ app }: { app: AppApi }) {
  const v = useUiStore((s) => s.vehicle);
  // 右上角被交通管理面板或路口面板占用时回到左上角；左上角也有信息面板时不再显示（同一位置只放一个面板）
  const sideTaken = useUiStore((s) => s.activeToolId === 'traffic' || hasJunctionEdit(s.junctionEdit));
  const hide = useUiStore((s) => s.infoPage !== null) && sideTaken;
  if (!v || hide) return null;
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
    <div className={sideTaken ? 'ui-scope vehicle-panel is-left' : 'ui-scope vehicle-panel'}>
      <Panel title={`${person ? '行人' : '车辆'} #${v.id}`} onClose={() => app.closeVehiclePanel()}>
        <dl className="stat-grid single">
          {rows.map(([k, val]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{val}</dd>
            </div>
          ))}
        </dl>
        {!gone && (
          <Switch on={v.follow} onChange={(on) => app.setVehicleFollow(on)} title="镜头跟着这辆车走">
            跟随
          </Switch>
        )}
      </Panel>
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
