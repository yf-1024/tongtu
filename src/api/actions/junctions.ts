import type { ApproachSign, ApproachSignKind, GreenWaveId, JunctionControl, NodeId, SegmentId } from '../../core/network/types';
import { keepControl, planSetApproachSign, planSetJunctionControl } from '../../core/network/controlOperations';
import { planGreenWave, planRemoveGreenWave, planSetPlanInWave } from '../../core/network/greenWave';
import { planResetLaneLinks, planSetTurnBan } from '../../core/network/laneOperations';
import type { SignalPlan } from '../../core/network/types';
import type { ObjectSpec, Spec } from '../schema';
import type { ActionDef, ActionPlan } from '../types';

// 路口的操作：管制方式、手动配时、让行标志、禁转、车道连接恢复默认、绿波。id 都是节点 id（平面路口）。

interface ControlArgs {
  id: NodeId;
  kind: 'auto' | 'signal' | 'unsignalized';
  signs?: { approach: SegmentId; sign: ApproachSignKind }[];
}

export const setJunctionControlAction: ActionDef<ControlArgs> = {
  name: 'setJunctionControl',
  title: '设路口管制方式',
  params: {
    type: 'object',
    description: '设一个路口的管制方式',
    fields: {
      id: { type: 'id', idKind: 'junction', description: '路口（平面路口节点）' },
      kind: {
        type: 'enum',
        values: ['auto', 'signal', 'unsignalized'],
        valueNotes: { auto: '恢复自动（按道路等级决定）', signal: '信号灯，自动配时', unsignalized: '无信号，用 signs 设各进口标志' },
        description: '管制方式',
      },
      signs: {
        type: 'array',
        description: '只在 unsignalized 时用：各进口的让行标志；没列出的进口无标志',
        optional: true,
        items: {
          type: 'object',
          description: '一个进口的标志',
          fields: {
            approach: { type: 'id', idKind: 'segment', description: '进口道所在路段' },
            sign: { type: 'enum', values: ['yield', 'stop'], valueNotes: { yield: '让行', stop: '停车让行' }, description: '标志' },
          },
        },
      },
    },
  },
  returns: '摘要里列出路口节点的 control 字段改前改后',
  plan({ network }, a): ActionPlan {
    let control: JunctionControl | null;
    if (a.kind === 'auto') control = null;
    else if (a.kind === 'signal') control = { kind: 'signal' };
    else control = { kind: 'unsignalized', signs: (a.signs ?? []) as ApproachSign[] };
    if (a.kind !== 'unsignalized' && a.signs !== undefined) return { ok: false, errors: ['signs 只在 kind 为 unsignalized 时用'] };
    const r = planSetJunctionControl(network, a.id, control);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings } : { ok: false, errors: r.errors };
  },
};

const segmentIds = (description: string): Spec => ({ type: 'array', items: { type: 'id', idKind: 'segment', description: '进口道所在路段' }, description, optional: true });

const SIGNAL_PLAN: ObjectSpec = {
  type: 'object',
  description: '信号配时方案；取值范围和冲突由规划检查，不合法时返回原因',
  fields: {
    phases: {
      type: 'array',
      description: '按放行顺序排列的相位，至少 2 个；每个相位绿灯之后是黄灯、全红',
      items: {
        type: 'object',
        description: '一个相位',
        fields: {
          movements: {
            type: 'array',
            description: '这个相位亮绿灯的流向；没有流向的相位是行人专用相位',
            items: {
              type: 'object',
              description: '一个流向：从 from 路段驶入路口，向 to 路段驶出',
              fields: {
                from: { type: 'id', idKind: 'segment', description: '驶入路段' },
                to: { type: 'id', idKind: 'segment', description: '驶出路段' },
              },
            },
          },
          green: { type: 'number', min: 5, max: 120, unit: '秒', description: '绿灯时长；感应控制时是最长绿灯' },
          minGreen: { type: 'number', min: 5, max: 120, unit: '秒', description: '感应控制时的最短绿灯，不超过 green；定时控制不用', optional: true },
        },
      },
    },
    offset: { type: 'number', min: 0, unit: '秒', description: '相位差，小于周期；模拟时间 t 满足 (t − 相位差) mod 周期 = 0 时第一个相位的绿灯开始', default: 0 },
    actuated: { type: 'boolean', description: '感应控制：有车才放行、按来车延长绿灯；不参与绿波', optional: true },
    walkOnCall: { type: 'boolean', description: '行人专用相位只在有行人按钮呼叫时放行；只有路段人行横道的按钮信号用', optional: true },
    yellow: { type: 'number', min: 0, max: 10, unit: '秒', description: '每个相位绿灯之后的黄灯；不给取默认值', optional: true },
    allRed: { type: 'number', min: 0, max: 10, unit: '秒', description: '黄灯之后的全红；不给取默认值', optional: true },
    controlledRight: segmentIds('右转受灯控的进口道；不在这里的进口道，右转不受灯控、让行通过'),
    waitingZones: segmentIds('设了左转待转区的进口道'),
    straightWaitingZones: segmentIds('设了直行待行区的进口道'),
  },
};

interface SignalPlanArgs {
  id: NodeId;
  plan?: SignalPlan;
  keepControl?: boolean;
  waveId?: GreenWaveId;
}

export const setSignalPlanAction: ActionDef<SignalPlanArgs> = {
  name: 'setSignalPlan',
  title: '设信号配时',
  params: {
    type: 'object',
    description: '给一个路口手动设定信号配时（路口变成信号灯、关掉自动配时），或关掉自动并保留当前生效的控制；plan 和 keepControl 要且只能给一个',
    fields: {
      id: { type: 'id', idKind: 'junction', description: '路口' },
      plan: { ...SIGNAL_PLAN, optional: true },
      keepControl: { type: 'boolean', description: 'true：把当前生效的控制（自动配时的方案、自动无信号路口的默认标志）原样存成手动设定，内容不变', optional: true },
      waveId: { type: 'integer', min: 1, description: '这个路口属于这条绿波记录时给出：新方案的指纹一起存进记录，记录不会变成"配时已改"；只和 plan 一起用', optional: true },
    },
  },
  returns: '摘要里列出路口节点的 control 字段改前改后',
  plan({ network, geometry }, a): ActionPlan {
    if ((a.plan === undefined) === (a.keepControl !== true)) return { ok: false, errors: ['plan 和 keepControl 要且只能给一个（keepControl 要为 true）'] };
    if (a.waveId !== undefined && a.plan === undefined) return { ok: false, errors: ['waveId 只和 plan 一起用'] };
    let r;
    if (a.plan !== undefined) r = planSetPlanInWave(network, a.id, a.plan, a.waveId ?? null);
    else {
      const effective = geometry.getJunction(a.id)?.control;
      if (!effective) return { ok: false, errors: ['这个路口没有控制可以保留'] };
      r = planSetJunctionControl(network, a.id, keepControl(effective));
    }
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings } : { ok: false, errors: r.errors };
  },
};

interface SignArgs {
  id: NodeId;
  approach: SegmentId;
  sign: 'yield' | 'stop' | 'none';
}

export const setApproachSignAction: ActionDef<SignArgs> = {
  name: 'setApproachSign',
  title: '设进口让行标志',
  params: {
    type: 'object',
    description: '设或去掉无信号路口一个进口的让行标志，其他进口不变；信号灯路口不能设',
    fields: {
      id: { type: 'id', idKind: 'junction', description: '路口' },
      approach: { type: 'id', idKind: 'segment', description: '进口道所在路段' },
      sign: { type: 'enum', values: ['yield', 'stop', 'none'], valueNotes: { yield: '让行', stop: '停车让行', none: '去掉标志' }, description: '标志' },
    },
  },
  returns: '摘要里列出路口节点的 control 字段改前改后',
  plan({ network }, a): ActionPlan {
    const r = planSetApproachSign(network, a.id, a.approach, a.sign === 'none' ? null : a.sign);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings } : { ok: false, errors: r.errors };
  },
};

interface TurnBanArgs {
  id: NodeId;
  approach: SegmentId;
  turn: 'left' | 'uturn';
  banned: boolean;
}

export const setTurnBanAction: ActionDef<TurnBanArgs> = {
  name: 'setTurnBan',
  title: '设进口禁转',
  params: {
    type: 'object',
    description: '禁止或恢复一个进口的左转或掉头；禁止后没有去向的车道接到直行或右转出口',
    fields: {
      id: { type: 'id', idKind: 'junction', description: '路口' },
      approach: { type: 'id', idKind: 'segment', description: '进口道所在路段' },
      turn: { type: 'enum', values: ['left', 'uturn'], valueNotes: { left: '左转', uturn: '掉头' }, description: '转向' },
      banned: { type: 'boolean', description: 'true 禁止，false 恢复默认连接', default: true },
    },
  },
  returns: '摘要里列出路口节点的 laneLinks 字段改前改后',
  plan({ network }, a): ActionPlan {
    const r = planSetTurnBan(network, a.id, a.approach, a.turn, a.banned);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings } : { ok: false, errors: r.errors };
  },
};

export const resetLaneLinksAction: ActionDef<{ id: NodeId }> = {
  name: 'resetLaneLinks',
  title: '车道连接恢复默认',
  params: {
    type: 'object',
    description: '清掉一个路口手动设定的车道连接，恢复默认规则',
    fields: { id: { type: 'id', idKind: 'junction', description: '路口' } },
  },
  returns: '摘要里列出路口节点的 laneLinks 字段改前改后',
  plan({ network }, a): ActionPlan {
    const r = planResetLaneLinks(network, a.id);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { laneLinksReset: r.laneLinksReset, controlReset: r.controlReset } } : { ok: false, errors: r.errors };
  },
};

interface GreenWaveArgs {
  ids: NodeId[];
  speedKmh: number;
  waveId?: GreenWaveId;
}

export const greenWaveAction: ActionDef<GreenWaveArgs> = {
  name: 'greenWave',
  title: '生成绿波',
  params: {
    type: 'object',
    description: '沿依次相邻的信号路口，从第一个往最后一个方向生成绿波：统一周期，按车速和距离算相位差，第一个路口的相位差不变',
    fields: {
      ids: { type: 'array', items: { type: 'id', idKind: 'junction', description: '信号路口' }, maxItems: 30, description: '按行进顺序排列的信号路口，至少 2 个' },
      speedKmh: { type: 'number', min: 10, max: 120, unit: 'km/h', description: '绿波车速', default: 40 },
      waveId: { type: 'integer', min: 1, description: '更新这条已有的绿波记录；不给则新建一条', optional: true },
    },
  },
  returns: '摘要里列出各路口节点的 control 字段改前改后（周期、相位差）；extra：waveId（新建或更新的绿波记录编号）',
  plan({ network }, a): ActionPlan {
    if (a.ids.length < 2) return { ok: false, errors: ['绿波至少要 2 个路口'] };
    const r = planGreenWave(network, a.ids, a.speedKmh, a.waveId ?? null);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { waveId: r.waveId } } : { ok: false, errors: r.errors };
  },
};

export const removeGreenWaveAction: ActionDef<{ waveId: GreenWaveId }> = {
  name: 'removeGreenWave',
  title: '删除绿波记录',
  params: {
    type: 'object',
    description: '删除一条绿波记录；各路口的配时不动',
    fields: { waveId: { type: 'integer', min: 1, description: '绿波编号（greenWave 结果里的 extra.waveId）' } },
  },
  returns: 'extra：waveId（删掉的记录编号）',
  plan({ network }, a): ActionPlan {
    const r = planRemoveGreenWave(network, a.waveId);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { waveId: a.waveId } } : { ok: false, errors: r.errors };
  },
};
