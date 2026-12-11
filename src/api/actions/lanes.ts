import { planAddLaneLink, planApproachWidening, planRemoveLaneLink } from '../../core/network/laneOperations';
import { WIDENING_METHOD_NAMES } from '../../core/network/approachLayout';
import type { ApproachWidening, LaneRef, NodeId, SegmentId } from '../../core/network/types';
import type { ObjectSpec } from '../schema';
import type { ActionDef, ActionPlan } from '../types';

// 车道的操作：进口道展宽、车道连接逐条增删。

const laneRef = (what: string): ObjectSpec => ({
  type: 'object',
  description: what,
  fields: {
    segment: { type: 'id', idKind: 'segment', description: '路段' },
    laneIndex: { type: 'integer', min: 0, description: '车道序号，只数车道元素，从左到右（面向路段 start → end）' },
  },
});

interface WideningArgs {
  id: SegmentId;
  end: 'start' | 'end';
  widening?: ApproachWidening;
}

export const setApproachWideningAction: ActionDef<WideningArgs> = {
  name: 'setApproachWidening',
  title: '设进口道展宽',
  params: {
    type: 'object',
    description: '设定或取消路段一端的进口道展宽（加左转专用道或右转专用道）；能设在哪里、长度范围由规划检查，不合法时返回原因',
    fields: {
      id: { type: 'id', idKind: 'segment', description: '路段' },
      end: { type: 'enum', values: ['start', 'end'], valueNotes: { start: '起点一端', end: '终点一端' }, description: '展宽在路段的哪一端（驶入路口的一端）' },
      widening: {
        type: 'object',
        description: '要设的展宽；不给表示取消这一端的展宽',
        optional: true,
        fields: {
          turn: { type: 'enum', values: ['left', 'right'], valueNotes: { left: '新车道只走左转（兼掉头）', right: '原来最右一条驶入车道只走右转' }, description: '专用车道的转向' },
          length: { type: 'number', min: 0, unit: '米', description: '展宽段长度：从路口端口往上游，进口道满宽的一段' },
          taper: { type: 'number', min: 0, unit: '米', description: '渐变段长度：展宽段上游，从路段布置过渡到进口道布置的一段' },
          method: { type: 'enum', values: Object.keys(WIDENING_METHOD_NAMES), valueNotes: WIDENING_METHOD_NAMES, description: '展宽做法；不给时按顺序取第一种放得下的', optional: true },
          lanes: { type: 'integer', min: 1, description: '新车道条数（只用于左转，多于 1 条时只能压缩中央分隔带）；不给为 1', optional: true },
          exitLanes: { type: 'integer', min: 0, description: '出口道展宽：驶离路口方向靠中央分隔带一侧多出的车道条数；不给为 0', optional: true },
        },
      },
    },
  },
  returns: '摘要里列出路段 startApproach / endApproach 改前改后；extra：segmentId（改完后设着这个展宽的路段，组合路段加长或缩短后会换 id）、laneLinksReset、controlReset',
  plan({ network }, a): ActionPlan {
    const r = planApproachWidening(network, a.id, a.end, a.widening ?? null);
    if (!r.ok) return { ok: false, errors: r.errors };
    return { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { segmentId: r.segmentId, laneLinksReset: r.laneLinksReset, controlReset: r.controlReset } };
  },
};

interface LaneLinkArgs {
  id: NodeId;
  from: LaneRef;
  to: LaneRef;
}

const LANE_LINK_FIELDS: ObjectSpec['fields'] = {
  id: { type: 'id', idKind: 'junction', description: '路口' },
  from: laneRef('驶入车道（驶入这个路口的机动车道）'),
  to: laneRef('驶出车道（驶离这个路口的机动车道）'),
};

export const addLaneLinkAction: ActionDef<LaneLinkArgs> = {
  name: 'addLaneLink',
  title: '增加车道连接',
  params: { type: 'object', description: '在路口现在的车道连接上加一条 from → to；已经连着时返回错误', fields: LANE_LINK_FIELDS },
  returns: '摘要里列出路口节点的 laneLinks 字段改前改后；extra：laneLinksReset、controlReset（信号配时因流向对不上被恢复自动的路口）',
  plan({ network }, a): ActionPlan {
    const r = planAddLaneLink(network, a.id, a.from, a.to);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { laneLinksReset: r.laneLinksReset, controlReset: r.controlReset } } : { ok: false, errors: r.errors };
  },
};

export const removeLaneLinkAction: ActionDef<LaneLinkArgs> = {
  name: 'removeLaneLink',
  title: '删除车道连接',
  params: { type: 'object', description: '删掉路口一条 from → to 的车道连接；驶入车道的最后一条连接不能删', fields: LANE_LINK_FIELDS },
  returns: '摘要里列出路口节点的 laneLinks 字段改前改后；extra：laneLinksReset、controlReset',
  plan({ network }, a): ActionPlan {
    const r = planRemoveLaneLink(network, a.id, a.from, a.to);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { laneLinksReset: r.laneLinksReset, controlReset: r.controlReset } } : { ok: false, errors: r.errors };
  },
};
