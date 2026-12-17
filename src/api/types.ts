import type { BlockCache } from '../core/blocks/BlockCache';
import type { ParcelCache } from '../core/parcels/ParcelCache';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { Changeset } from '../core/commands/Changeset';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { ObjectSpec, ParamError } from './schema';
import type { SimBackend } from './simBackend';

/** 接口读到的世界。读档、换地图后对象会换，所以调用方给的是取当前世界的函数。 */
export interface ApiWorld {
  readonly network: RoadNetwork;
  readonly geometry: GeometryCache;
  /** 街坊缓存；没有的会话 blocks 查询报错。 */
  readonly blocks?: BlockCache;
  /** 地块缓存；没有的会话地块查询和切分线操作报错。 */
  readonly parcels?: ParcelCache;
  /** 模拟后端；没有模拟的会话为空，运行数据查询会报错。 */
  readonly sim?: SimBackend;
}

/** 一项查询：名字、说明、参数描述、返回字段说明和实现。 */
export interface QueryDef<A = never, R = unknown> {
  /** 英文小驼峰。 */
  readonly name: string;
  /** 一句中文说明。 */
  readonly title: string;
  readonly params: ObjectSpec;
  /** 返回字段说明（含单位），给人和模型读。 */
  readonly returns: string;
  /** 参数已经过校验、填好默认值；类型化调用方自己保证参数正确。 */
  readonly run: (world: ApiWorld, args: A) => R | Promise<R>;
}

export type CallResult<R = unknown> = { readonly ok: true; readonly value: R } | { readonly ok: false; readonly errors: readonly ParamError[] };

export interface CatalogItem {
  readonly name: string;
  readonly title: string;
  readonly returns: string;
  /** 只有操作有：true 表示提交后进撤销栈；运行设置为 false。 */
  readonly undoable?: boolean;
  /** 参数的 JSON Schema。 */
  readonly params: Record<string, unknown>;
}

export interface Catalog {
  readonly queries: readonly CatalogItem[];
  /** 操作目录：路网修改（可预览、可撤销）和运行设置。 */
  readonly actions: readonly CatalogItem[];
}

/** 规划结果：成功时给变更集（不提交），失败时给错误原文。 */
export type ActionPlan =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: readonly string[]; /** 操作特有的返回值，如修路的新路段 id。 */ readonly extra?: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly errors: readonly string[] };

/** 路网修改操作：包装 core 的 planXxx，只规划，不提交；预览和提交由执行器统一处理。 */
export interface ActionDef<A = never> {
  /** 英文小驼峰，动词开头。 */
  readonly name: string;
  /** 一句中文说明，同时是撤销记录的名字。 */
  readonly title: string;
  readonly params: ObjectSpec;
  readonly returns: string;
  /** 参数已经过校验、填好默认值；类型化调用方自己保证参数正确。 */
  readonly plan: (world: ApiWorld, args: A) => ActionPlan;
}

/** 运行设置：不是路网数据，不进撤销栈。 */
export interface RuntimeSettings {
  /** 出行率（辆/分钟）。 */
  readonly demandPerMinute: number;
  /** 模拟倍速：0 为暂停。 */
  readonly speed: 0 | 1 | 2 | 4 | 6;
  /** 步行倍数；步行出行关闭时为 null。 */
  readonly walkMultiplier: number | null;
  /** 自行车倍数；自行车出行关闭时为 null。 */
  readonly bikeMultiplier: number | null;
  /** 交通组成：小客车、小货车、大货车、大客车各占的整数百分比，和为 100。 */
  readonly vehicleMixPercent: readonly number[];
  /** 当前模拟时间（秒）；还没有模拟时为 null。 */
  readonly time: number | null;
}

/** 运行设置的后端：浏览器里接 App 和 TrafficSim。 */
export interface RuntimeHost {
  get(): RuntimeSettings;
  setDemandPerMinute(perMinute: number): void;
  setSpeed(speed: 0 | 1 | 2 | 4 | 6): void;
  setWalkMultiplier(multiplier: number): void;
  setBikeMultiplier(multiplier: number): void;
  /** 设交通组成（四项整数百分比，和为 100）。 */
  setVehicleMix(percents: readonly number[]): void;
  /** 不按真实时间限速快进 seconds 秒，推进完成后返回模拟时间。 */
  fastForward(seconds: number): Promise<number>;
}

/** 执行器要用的外部能力：撤销栈和运行设置。 */
export interface ActionHost {
  readonly undoStack: {
    execute(label: string, changeset: Changeset): void;
    undo(): boolean;
    redo(): boolean;
    state(): { readonly canUndo: boolean; readonly canRedo: boolean; readonly undoLabel: string | null; readonly redoLabel: string | null };
  };
  readonly runtime: RuntimeHost | null;
}
