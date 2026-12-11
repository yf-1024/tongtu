import { findQuery } from './find';
import { junctionProblem, junctionQuery } from './junction';
import { segmentQuery } from './segment';
import { type IdChecker, toJsonSchema, validateParams } from './schema';
import type { ApiWorld, CallResult, Catalog, CatalogItem, QueryDef } from './types';

// 游戏接口：目录注册和唯一入口 call。设计见 docs/modules/game-api.md。

export interface GameApi {
  /** 唯一入口：按名字调查询。参数类型是 unknown，按参数描述校验；出错不抛错，返回带路径的错误。 */
  call(name: string, args?: unknown): Promise<CallResult>;
  /** 目录：每项的名字、说明、参数的 JSON Schema、返回字段说明。 */
  catalog(): Catalog;
}

export function createGameApi(world: () => ApiWorld): GameApi {
  const catalog = (): Catalog => ({
    queries: queries.map((q): CatalogItem => ({ name: q.name, title: q.title, returns: q.returns, params: toJsonSchema(q.params) })),
    actions: [],
  });
  const catalogQuery: QueryDef<Record<string, never>, Catalog> = {
    name: 'catalog',
    title: '列出查询目录和操作目录',
    params: { type: 'object', description: '无参数', fields: {} },
    returns: '{ queries, actions }：每项 name、title、returns（返回字段说明）、params（JSON Schema）',
    run: catalog,
  };
  const queries = [findQuery, junctionQuery, segmentQuery, catalogQuery] as readonly QueryDef<never, unknown>[];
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

  return {
    async call(name, args) {
      const query = byName.get(name);
      if (!query) return { ok: false, errors: [{ path: '', message: `没有叫 ${name} 的查询，可用的有：${[...byName.keys()].join('、')}` }] };
      const checked = validateParams(query.params, args, checkId);
      if (!checked.ok) return checked;
      return { ok: true, value: await query.run(world(), checked.value as never) };
    },
    catalog,
  };
}
