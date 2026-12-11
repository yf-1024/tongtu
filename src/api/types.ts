import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { ObjectSpec, ParamError } from './schema';
import type { SimBackend } from './simBackend';

/** 接口读到的世界。读档、换地图后对象会换，所以调用方给的是取当前世界的函数。 */
export interface ApiWorld {
  readonly network: RoadNetwork;
  readonly geometry: GeometryCache;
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
  /** 参数的 JSON Schema。 */
  readonly params: Record<string, unknown>;
}

export interface Catalog {
  readonly queries: readonly CatalogItem[];
  /** 操作目录：#535 加入，现在为空。 */
  readonly actions: readonly CatalogItem[];
}
