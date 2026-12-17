import { networkActions } from './actions';
import { DOOR_ACTIONS, doorsQuery, runDoorAction } from './actions/doors';
import { RUNTIME_ACTION, type RuntimeArgs } from './actions/runtime';
import { type ActionResult, type HistoryResult, runNetworkAction, runRuntimeAction, stepHistory } from './executor';
import { blocksQuery } from './blocks';
import { parcelsQuery } from './parcels';
import { parcelStatsQuery } from './parcelStats';
import { parcelDoorsQuery } from './actions/parcelDoors';
import { parcelMassingQuery } from './actions/parcelMassing';
import { findQuery } from './find';
import { junctionProblem, junctionQuery } from './junction';
import { lanesQuery } from './lanes';
import { junctionsQuery, overviewQuery } from './overview';
import { type PollHandle, startPoll } from './poll';
import { segmentQuery } from './segment';
import { vehicleQuery, vehiclesQuery } from './vehicle';
import { type IdChecker, toJsonSchema, validateParams } from './schema';
import type { ActionHost, ApiWorld, CallResult, Catalog, CatalogItem, QueryDef } from './types';

// 游戏接口：目录注册和唯一入口 call。设计见 docs/modules/game-api.md。

export interface GameApi {
  /** 唯一入口：按名字调查询。参数类型是 unknown，按参数描述校验；出错不抛错，返回带路径的错误。 */
  call(name: string, args?: unknown): Promise<CallResult>;
  /** 定期查询：先调一次，收到结果后等 intervalSeconds（真实秒）再调；每次结果（成功或出错）都回调。返回的 stop() 停止。 */
  poll(name: string, args: unknown, intervalSeconds: number, callback: (result: CallResult) => void): PollHandle;
  /** 目录：每项的名字、说明、参数的 JSON Schema、返回字段说明。 */
  catalog(): Catalog;
  /** 预览一项操作：只规划，路网不变；返回改了哪些 id、字段改前改后、警告。运行设置只返回改后的值。 */
  preview(name: string, args?: unknown): Promise<CallResult<ActionResult>>;
  /** 提交一项操作：路网修改进撤销栈；运行设置直接生效。 */
  apply(name: string, args?: unknown): Promise<CallResult<ActionResult>>;
  /** 撤销上一次提交的路网修改。 */
  undo(): HistoryResult;
  redo(): HistoryResult;
}

export function createGameApi(world: () => ApiWorld, host: () => ActionHost | null = () => null): GameApi {
  const catalog = (): Catalog => ({
    queries: queries.map((q): CatalogItem => ({ name: q.name, title: q.title, returns: q.returns, params: toJsonSchema(q.params) })),
    actions: [
      ...networkActions.map((a): CatalogItem => ({ name: a.name, title: a.title, returns: a.returns, params: toJsonSchema(a.params), undoable: true })),
      { name: RUNTIME_ACTION.name, title: RUNTIME_ACTION.title, returns: RUNTIME_ACTION.returns, params: toJsonSchema(RUNTIME_ACTION.params), undoable: false },
      ...DOOR_ACTIONS.map((a): CatalogItem => ({ name: a.name, title: a.title, returns: a.returns, params: toJsonSchema(a.params), undoable: false })),
    ],
  });
  const catalogQuery: QueryDef<Record<string, never>, Catalog> = {
    name: 'catalog',
    title: '列出查询目录和操作目录',
    params: { type: 'object', description: '无参数', fields: {} },
    returns: '{ queries, actions }：每项 name、title、returns（返回字段说明）、params（JSON Schema）',
    run: catalog,
  };
  const queries = [findQuery, junctionQuery, segmentQuery, overviewQuery, junctionsQuery, lanesQuery, vehicleQuery, vehiclesQuery, blocksQuery, parcelsQuery, parcelStatsQuery, parcelDoorsQuery, parcelMassingQuery, doorsQuery, catalogQuery] as readonly QueryDef<never, unknown>[];
  const byName = new Map(queries.map((q) => [q.name, q]));

  const checkId: IdChecker = (kind, id) => {
    const w = world();
    switch (kind) {
      case 'node':
        return w.network.getNode(id) ? null : `节点 ${id} 不存在`;
      case 'junction':
        return junctionProblem(w, id);
      case 'segment':
        return w.network.getSegment(id) ? null : `路段 ${id} 不存在`;
      case 'vehicle':
        return null;
    }
  };

  const call: GameApi['call'] = async (name, args) => {
    if (actionNames.includes(name)) return { ok: false, errors: [{ path: '', message: `${name} 是操作，用 preview 或 apply 调用` }] };
    const query = byName.get(name);
    if (!query) return { ok: false, errors: [{ path: '', message: `没有叫 ${name} 的查询，可用的有：${[...byName.keys()].join('、')}` }] };
    const checked = validateParams(query.params, args, checkId);
    if (!checked.ok) return checked;
    try {
      return { ok: true, value: await query.run(world(), checked.value as never) };
    } catch (err) {
      return { ok: false, errors: [{ path: '', message: err instanceof Error ? err.message : String(err) }] };
    }
  };

  const actionNames = [...networkActions.map((a) => a.name), RUNTIME_ACTION.name, ...DOOR_ACTIONS.map((a) => a.name)];
  const doorByName = new Map<string, (typeof DOOR_ACTIONS)[number]>(DOOR_ACTIONS.map((a) => [a.name, a]));
  const networkByName = new Map(networkActions.map((a) => [a.name, a]));

  const act = async (name: string, args: unknown, commit: boolean): Promise<CallResult<ActionResult>> => {
    const unknown = (message: string): CallResult<never> => ({ ok: false, errors: [{ path: '', message }] });
    const def = networkByName.get(name);
    const door = doorByName.get(name);
    if (door) {
      const checked = validateParams(door.params, args, checkId);
      return checked.ok ? runDoorAction(world(), name, checked.value, commit) : checked;
    }
    if (!def && name !== RUNTIME_ACTION.name) return unknown(`没有叫 ${name} 的操作，可用的有：${actionNames.join('、')}`);
    const h = host();
    if (!h) return unknown('当前环境没有撤销栈，不能执行操作');
    const checked = validateParams(def ? def.params : RUNTIME_ACTION.params, args, checkId);
    if (!checked.ok) return checked;
    if (def) return runNetworkAction(def, world(), h, checked.value, commit);
    return runRuntimeAction(h, name, checked.value as RuntimeArgs, commit);
  };
  const history = (direction: 'undo' | 'redo'): HistoryResult => {
    const h = host();
    if (!h) return { done: false, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };
    return stepHistory(h, direction);
  };

  return {
    call,
    poll: (name, args, intervalSeconds, callback) => startPoll(call, name, args, intervalSeconds, callback),
    preview: (name, args) => act(name, args, false),
    apply: (name, args) => act(name, args, true),
    undo: () => history('undo'),
    redo: () => history('redo'),
    catalog,
  };
}
