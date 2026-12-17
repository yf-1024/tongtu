import { pointAt } from '../../core/geometry/controlMarkings';
import { MOTOR_TYPE_COUNT, VEHICLE_SPECS } from '../../core/vehicleTypes';
import type { DoorOp, DoorReading, TripEnd } from '../../sim/engine/doors/doors';
import { DIR_BACKWARD, DIR_FORWARD } from '../../sim/graph/types';
import type { ObjectSpec } from '../schema';
import { requireSim } from '../simBackend';
import type { ApiWorld, CallResult, QueryDef } from '../types';

// 门的测试操作（docs/modules/doors.md）：放门、拆门、增加以门为起点或终点的出行。门是模拟里的状态，
// 不是路网数据，不进撤销栈；预览只校验参数，不生效。正式的门由街坊地块生成（#588），这里给测试和出行生成（#590）用。

export interface DoorInfo {
  readonly id: number;
  /** 地块的门："标记点 id:门序号"（parcelDoors 查询的 marker 和 index）；测试放的门为 null。 */
  readonly key: string | null;
  readonly segment: number;
  readonly direction: 'forward' | 'backward';
  readonly placed: boolean;
  readonly queued: number;
  readonly departed: number;
  readonly arrived: number;
}

export interface DoorResult {
  readonly kind: 'door';
  readonly action: string;
  readonly applied: boolean;
  /** 新门的 id：只有提交的 addDoor 有。 */
  readonly id: number | null;
  /** 操作后全部门的读数；预览时是当前的读数。 */
  readonly doors: readonly DoorInfo[];
}

const DOORS_RETURNS =
  'doors：全部门的读数，每项 id、key（地块的门是"标记点 id:门序号"，测试放的门为 null）、segment、direction（forward/backward）、placed（在当前路网上找到了位置；所在路段被删时为 false，不放车、不能到达）、queued（门内排队的出行数）、departed、arrived（累计驶出、到达的车数）';

const endSpec = (which: string): ObjectSpec => ({
  type: 'object',
  description: `${which}：node（出入口节点 id）和 door（门 id）给且只给一个`,
  fields: {
    node: { type: 'id', idKind: 'node', description: '出入口节点（路网的尽头）', optional: true },
    door: { type: 'integer', min: 1, description: '门 id', optional: true },
  },
});

export const DOOR_ACTIONS = [
  {
    name: 'addDoor',
    title: '放门（测试用）',
    params: {
      type: 'object',
      description: '在路段一个方向的最右车道上放一个门；只能右进右出：车只从这个方向汇入、驶离',
      fields: {
        segment: { type: 'id', idKind: 'segment', description: '路段' },
        direction: { type: 'enum', values: ['forward', 'backward'], valueNotes: { forward: '从 start 到 end', backward: '从 end 到 start' }, description: '门开在哪个行驶方向' },
        distance: { type: 'number', min: 0, unit: '米', description: '离 start 节点的中心线弧长；超出路段长度时报错' },
      },
    } satisfies ObjectSpec,
    returns: `{ kind: 'door', action, applied, id（新门的 id）, doors }。${DOORS_RETURNS}`,
  },
  {
    name: 'removeDoor',
    title: '拆门（测试用）',
    params: {
      type: 'object',
      description: '拆掉一个门：门内排队的出行丢弃，正开往它的车改去随机的出入口',
      fields: { door: { type: 'integer', min: 1, description: '门 id' } },
    } satisfies ObjectSpec,
    returns: `{ kind: 'door', action, applied, id: null, doors }。${DOORS_RETURNS}`,
  },
  {
    name: 'addDoorTrips',
    title: '增加门的出行（测试用）',
    params: {
      type: 'object',
      description: '增加 count 次从 from 到 to 的出行，至少一端是门。从门出发的排在门内，等最右车道有空隙才汇入；去门的从出入口出发',
      fields: {
        from: endSpec('起点'),
        to: endSpec('终点'),
        count: { type: 'integer', min: 1, max: 1000, description: '出行次数', default: 1 },
        vehicleType: {
          type: 'integer',
          min: 0,
          max: MOTOR_TYPE_COUNT - 1,
          description: `车型：${VEHICLE_SPECS.slice(0, MOTOR_TYPE_COUNT)
            .map((s, i) => `${i} ${s.name}`)
            .join('、')}`,
          default: 0,
        },
      },
    } satisfies ObjectSpec,
    returns: `{ kind: 'door', action, applied, id: null, doors }。${DOORS_RETURNS}`,
  },
] as const;

interface EndArgs {
  node?: number;
  door?: number;
}

type DoorArgs = { segment: number; direction: 'forward' | 'backward'; distance: number } | { door: number } | { from: EndArgs; to: EndArgs; count: number; vehicleType: number };

export const doorInfo = (r: DoorReading): DoorInfo => ({
  id: r.id,
  key: r.key,
  segment: r.segment,
  direction: r.direction === DIR_FORWARD ? 'forward' : 'backward',
  placed: r.placed,
  queued: r.queued,
  departed: r.departed,
  arrived: r.arrived,
});

const fail = (message: string): CallResult<never> => ({ ok: false, errors: [{ path: '', message }] });

/** 参数换成门操作；参数之间对不上时返回错误原因。 */
function toOp(world: ApiWorld, name: string, a: DoorArgs): DoorOp | string {
  if (name === 'removeDoor') return { kind: 'remove', id: (a as { door: number }).door };
  if (name === 'addDoorTrips') {
    const t = a as { from: EndArgs; to: EndArgs; count: number; vehicleType: number };
    const end = (e: EndArgs, which: string): TripEnd | string => {
      if ((e.node === undefined) === (e.door === undefined)) return `${which}的 node 和 door 要给且只给一个`;
      return e.node !== undefined ? { node: e.node } : { door: e.door! };
    };
    const from = end(t.from, '起点');
    const to = end(t.to, '终点');
    if (typeof from === 'string') return from;
    if (typeof to === 'string') return to;
    if (!('door' in from) && !('door' in to)) return '起点和终点至少一端是门';
    return { kind: 'trips', from, to, count: t.count, vehicleType: t.vehicleType };
  }
  const d = a as { segment: number; direction: 'forward' | 'backward'; distance: number };
  const geo = world.geometry.getSegment(d.segment);
  if (!geo) return `路段 ${d.segment} 没有几何`;
  if (d.distance > geo.length) return `distance ${d.distance} 超出路段长度 ${geo.length.toFixed(1)} 米`;
  const p = pointAt(geo.centerline, d.distance - geo.stations[0]!);
  return { kind: 'add', spec: { segment: d.segment, direction: d.direction === 'forward' ? DIR_FORWARD : DIR_BACKWARD, x: p.x, y: p.y } };
}

export async function runDoorAction(world: ApiWorld, name: string, args: unknown, commit: boolean): Promise<CallResult<DoorResult>> {
  const sim = world.sim;
  if (!sim) return fail('没有模拟：这个会话没有接模拟后端');
  const op = toOp(world, name, args as DoorArgs);
  if (typeof op === 'string') return fail(op);
  try {
    const r = await sim.doors(commit ? op : { kind: 'list' });
    return { ok: true, value: { kind: 'door', action: name, applied: commit, id: r.id, doors: r.doors.map(doorInfo) } };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

export const doorsQuery: QueryDef<Record<string, never>, { time: number; doors: readonly DoorInfo[] }> = {
  name: 'doors',
  title: '读全部门：位置、门内排队、累计驶出和到达',
  params: { type: 'object', description: '无参数', fields: {} },
  returns: `{ time（模拟秒）, doors }。${DOORS_RETURNS}`,
  async run(world) {
    const { sim, time } = requireSim(world);
    const r = await sim.doors({ kind: 'list' });
    return { time, doors: r.doors.map(doorInfo) };
  },
};
