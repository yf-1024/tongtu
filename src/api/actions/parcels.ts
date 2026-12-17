import { planAddMarker, planAddSplitLine, planRemoveMarker, planRemoveSplitLine, type ParcelPlan } from '../../core/parcels/operations';
import type { ParcelCache } from '../../core/parcels/ParcelCache';
import type { ObjectSpec } from '../schema';
import type { ActionDef, ActionPlan, ApiWorld } from '../types';

// 地块操作：画、删切分线，加、删标记点。地块被切开时标记点的复制由撤销栈补进同一个变更集，不在预览里。

const point = (what: string): ObjectSpec => ({
  type: 'object',
  description: what,
  fields: {
    x: { type: 'number', unit: '米', description: '向东为正' },
    y: { type: 'number', unit: '米', description: '向北为正' },
  },
});

function withParcels(world: ApiWorld, plan: (parcels: ParcelCache) => ParcelPlan): ActionPlan {
  if (!world.parcels) return { ok: false, errors: ['没有地块：这个会话没有接地块缓存'] };
  const r = plan(world.parcels);
  return r.ok ? { ok: true, changeset: r.changeset, warnings: [] } : r;
}

export const addSplitLineAction: ActionDef<{ points: { x: number; y: number }[] }> = {
  name: 'addSplitLine',
  title: '画切分线',
  params: {
    type: 'object',
    description: '在街坊里画一条切分线（折线）',
    fields: {
      points: {
        type: 'array',
        items: point('折线的点'),
        maxItems: 64,
        description: '至少两个点；两端落在同一街坊的红线或别的切分线上（1 m 以内吸附），中间不出街坊，要切出新地块',
      },
    },
  },
  returns: '摘要不含切分线；用 parcels 查询看切出的地块',
  plan: (world, a) => withParcels(world, (p) => planAddSplitLine(p, a.points)),
};

export const removeSplitLineAction: ActionDef<{ id: number }> = {
  name: 'removeSplitLine',
  title: '删除切分线',
  params: { type: 'object', description: '删掉一条切分线，两侧地块合并（合并后的地块只留 id 小的标记点）', fields: { id: { type: 'integer', description: '切分线 id（parcels 查询的 splitLines）' } } },
  returns: '无',
  plan: (world, a) => withParcels(world, (p) => planRemoveSplitLine(p, a.id)),
};

export const addParcelMarkerAction: ActionDef<{ x: number; y: number }> = {
  name: 'addParcelMarker',
  title: '标记地块',
  params: point('给这个点所在的地块加标记点（地块原来没有标记点）'),
  returns: '无；用地性质等规划数据由以后的操作写入标记点',
  plan: (world, a) => withParcels(world, (p) => planAddMarker(p, a)),
};

export const removeParcelMarkerAction: ActionDef<{ id: number }> = {
  name: 'removeParcelMarker',
  title: '删除地块标记',
  params: { type: 'object', description: '删掉一个标记点，地块回到未规划', fields: { id: { type: 'integer', description: '标记点 id（parcels 查询的 markers）' } } },
  returns: '无',
  plan: (world, a) => withParcels(world, (p) => planRemoveMarker(p, a.id)),
};
