import { FAR_RANGE, HEIGHT_RANGE, INTENSITIES, LAND_USES, SHARE_RANGE, zoningOf } from '../../core/parcels/landUse';
import { planAddSplitLine, planRemoveMarker, planRemoveSplitLine, planSetParcelIndicators, planZoneParcels, type ParcelPlan } from '../../core/parcels/operations';
import type { Intensity, LandUse } from '../../core/parcels/types';
import type { ParcelCache } from '../../core/parcels/ParcelCache';
import type { ObjectSpec } from '../schema';
import type { ActionDef, ActionPlan, ApiWorld } from '../types';

// 地块操作：画、删切分线，刷用地，改指标，删标记点。地块被切开时标记点的复制由撤销栈补进同一个变更集，不在预览里。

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
  return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings ?? [] } : r;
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

export const zoneParcelsAction: ActionDef<{ points: { x: number; y: number }[]; use: LandUse | 'none'; intensity?: Intensity; commercialShare?: number }> = {
  name: 'zoneParcels',
  title: '刷用地',
  params: {
    type: 'object',
    description: '给这些点所在的地块设用地性质和强度档，指标取档的默认值；同一地块只算一次',
    fields: {
      points: { type: 'array', items: point('地块里的一点'), maxItems: 256, description: '每个点所在的地块；未规划的地块在这个点新建标记点' },
      use: {
        type: 'enum',
        values: [...LAND_USES, 'none'],
        description: '用地性质',
        valueNotes: { residential: '居住', commercial: '商业', office: '办公', industrial: '工业', green: '绿地', mixed: '商住混合', none: '清除规划（删掉标记点）' },
      },
      intensity: { type: 'enum', values: INTENSITIES, optional: true, description: '强度档，默认 mid', valueNotes: { low: '低', mid: '中', high: '高' } },
      commercialShare: { type: 'number', min: SHARE_RANGE.min, max: SHARE_RANGE.max, optional: true, description: '商业建筑面积占比，只用于商住混合，默认 0.2' },
    },
  },
  returns: '无；用 parcels 查询看各地块的性质和指标',
  plan: (world, a) => {
    if (a.commercialShare !== undefined && a.use !== 'mixed') return { ok: false, errors: ['commercialShare 只用于商住混合（use: mixed）'] };
    return withParcels(world, (p) => planZoneParcels(p, a.points, a.use === 'none' ? null : zoningOf(a.use, a.intensity ?? 'mid', a.commercialShare)));
  },
};

export const setParcelIndicatorsAction: ActionDef<{ id: number; far?: number; height?: number; commercialShare?: number }> = {
  name: 'setParcelIndicators',
  title: '改地块指标',
  params: {
    type: 'object',
    description: '改一个已规划地块的容积率、限高或商业占比；超出档的上限时给警告，不拒绝',
    fields: {
      id: { type: 'integer', description: '标记点 id（parcels 查询的 markers）' },
      far: { type: 'number', min: FAR_RANGE.min, max: FAR_RANGE.max, optional: true, description: '容积率' },
      height: { type: 'number', unit: '米', min: HEIGHT_RANGE.min, max: HEIGHT_RANGE.max, optional: true, description: '限高' },
      commercialShare: { type: 'number', min: SHARE_RANGE.min, max: SHARE_RANGE.max, optional: true, description: '商业建筑面积占比，只有商住混合能改' },
    },
  },
  returns: '无；超出档上限时 warnings 写明超了多少',
  plan: (world, a) =>
    withParcels(world, (p) =>
      planSetParcelIndicators(p, a.id, {
        ...(a.far !== undefined ? { far: a.far } : {}),
        ...(a.height !== undefined ? { height: a.height } : {}),
        ...(a.commercialShare !== undefined ? { commercialShare: a.commercialShare } : {}),
      }),
    ),
};

export const removeParcelMarkerAction: ActionDef<{ id: number }> = {
  name: 'removeParcelMarker',
  title: '删除地块标记',
  params: { type: 'object', description: '删掉一个标记点，地块回到未规划', fields: { id: { type: 'integer', description: '标记点 id（parcels 查询的 markers）' } } },
  returns: '无',
  plan: (world, a) => withParcels(world, (p) => planRemoveMarker(p, a.id)),
};
