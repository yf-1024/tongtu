import type { Vec2 } from '../math/types';
import { RoadNetwork } from './RoadNetwork';
import { segmentProfile } from './segmentProfile';
import type { AuxLane, CrossSection, NodeId, RoadNode, RoadSegment } from './types';
import { tangentControlPoint } from './view';

// 测试用的手工路网（只给测试用）：直接用变更集摆出主线、附加车道和带偏移的匝道（匝道操作由 M5-T5b 实现）。

export interface SegSpec {
  readonly id: number;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly cs?: string;
  readonly aux?: AuxLane[];
  readonly c1?: Vec2;
  readonly c2?: Vec2;
  readonly startShift?: number;
  readonly endShift?: number;
  readonly extra?: Partial<RoadSegment>;
}

/** 按节点坐标和路段说明建路网；没给控制点的路段是直线（控制点在三等分点）。 */
export function buildNet(nodes: Record<number, Vec2>, segs: readonly SegSpec[], nodeExtra: Record<number, Partial<RoadNode>> = {}): RoadNetwork {
  const net = new RoadNetwork();
  const nodeList: RoadNode[] = Object.entries(nodes).map(([id, p]) => ({
    id: Number(id),
    position: p,
    elevation: 0,
    segments: segs.filter((s) => s.from === Number(id) || s.to === Number(id)).map((s) => s.id),
    ...nodeExtra[Number(id)],
  }));
  const segList: RoadSegment[] = segs.map((s) => {
    const a = nodes[s.from]!;
    const b = nodes[s.to]!;
    const seg: RoadSegment = {
      id: s.id,
      start: s.from,
      end: s.to,
      c1: s.c1 ?? { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
      c2: s.c2 ?? { x: a.x + ((b.x - a.x) * 2) / 3, y: a.y + ((b.y - a.y) * 2) / 3 },
      crossSectionId: s.cs ?? 'expressway-1way-3',
      ...s.extra,
    };
    if (s.aux) seg.auxLanes = s.aux;
    if (s.startShift !== undefined) seg.startShift = s.startShift;
    if (s.endShift !== undefined) seg.endShift = s.endShift;
    return seg;
  });
  net.applyChangeset(
    { nodes: { added: nodeList, removed: [], modified: [] }, segments: { added: segList, removed: [], modified: [] } },
    'forward',
  );
  return net;
}

/** expressway-1way-3 加一条 4 m（ramp-1 的车道宽）附加车道时，附加车道中心离基本中心线的距离。 */
export function auxCenter(cs = 'expressway-1way-3', width = 4): number {
  const probe = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 100, y: 0 } }, [{ id: 1, from: 1, to: 2, cs, aux: [{ width, startTaper: 30, endTaper: 30 }] }]);
  const p = segmentProfile(probe, probe.getSegment(1)!);
  return p.lanes[p.firstAuxLane]!.offset;
}



export interface RampOpts {
  /** 改匝道的端点偏移。 */
  readonly shift?: number;
  /** 把匝道在节点处的切向转过这个角度（度，逆时针）。 */
  readonly turnDeg?: number;
  readonly rampCs?: string;
  /** 主线带附加车道那一段的附加车道（undefined 用默认值，null 表示没有）。 */
  readonly aux?: AuxLane[] | null;
  /** 另一条主线臂的附加车道。 */
  readonly otherAux?: AuxLane[];
  /** 另一条主线臂的横断面。 */
  readonly otherCs?: string;
  /** 另一条主线臂的终点（改变主线折角）。 */
  readonly otherEnd?: Vec2;
  readonly nodeExtra?: Partial<RoadNode>;
}

function rampTangent(turnDeg: number): Vec2 {
  const r = (turnDeg * Math.PI) / 180;
  return { x: Math.cos(r), y: Math.sin(r) };
}

/**
 * 出口（直接式）：主线 1(0,0) → 2(300,0) → 3(380,0) → 4(800,0)，路段 1、2、3；
 * 路段 2 是渐变段（startTaper = 整段 80 m），在分流点 3 满宽；匝道（路段 4）从节点 3 出发到 5(560,−150)。
 */
export function divergeNet(o: RampOpts = {}): RoadNetwork {
  const shift = o.shift ?? auxCenter();
  const D = { x: 380, y: 0 };
  const c1 = tangentControlPoint(D, rampTangent(o.turnDeg ?? 0), shift, 60, 'start');
  return buildNet(
    { 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 }, 3: D, 4: o.otherEnd ?? { x: 800, y: 0 }, 5: { x: 560, y: -150 } },
    [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, ...(o.aux === null ? {} : { aux: o.aux ?? [{ width: 4, startTaper: 80 }] }) },
      { id: 3, from: 3, to: 4, cs: o.otherCs, aux: o.otherAux },
      { id: 4, from: 3, to: 5, cs: o.rampCs ?? 'ramp-1', c1, c2: { x: 530, y: -60 }, startShift: shift },
    ],
    o.nodeExtra ? { 3: o.nodeExtra } : {},
  );
}

/**
 * 入口（平行式）：主线 1(0,0) → 2(400,0) → 3(650,0) → 4(900,0)，路段 1、2、3；
 * 路段 2 是加速车道加渐变段（endTaper = 70 m），在合流点 2 满宽；匝道（路段 4）从 5(200,−150) 驶入节点 2。
 */
export function mergeNet(o: RampOpts = {}): RoadNetwork {
  const shift = o.shift ?? auxCenter();
  const M = { x: 400, y: 0 };
  const c2 = tangentControlPoint(M, rampTangent(o.turnDeg ?? 0), shift, 60, 'end');
  return buildNet(
    { 1: { x: 0, y: 0 }, 2: M, 3: { x: 650, y: 0 }, 4: { x: 900, y: 0 }, 5: { x: 200, y: -150 } },
    [
      { id: 1, from: 1, to: 2, aux: o.otherAux },
      { id: 2, from: 2, to: 3, ...(o.aux === null ? {} : { aux: o.aux ?? [{ width: 4, endTaper: 70 }] }) },
      { id: 3, from: 3, to: 4 },
      { id: 4, from: 5, to: 2, cs: o.rampCs ?? 'ramp-1', c1: { x: 250, y: -60 }, c2, endShift: shift },
    ],
    o.nodeExtra ? { 2: o.nodeExtra } : {},
  );
}

/**
 * 外侧路肩加宽的四种走向：匝道外缘更靠里时加宽匝道（出口在匝道起点、入口在匝道终点），
 * 匝道外侧路肩更宽、外缘更靠外时加宽带附加车道的主线臂（出口在上游臂终点、入口在下游臂起点）。
 */
export function outerShoulderCases(): [string, RoadNetwork, NodeId][] {
  // 匝道右路肩 4 m：外缘比主线（附加车道外 3 m 路肩 + 0.5 m 护栏）多出 1 m；左路肩加宽凑足 16 m，车道中心在曲线中心右侧 1.5 m，偏移跟着减小
  const wide: CrossSection = {
    id: 'test-ramp-wide-shoulder',
    roadClass: 'ramp',
    name: '宽路肩匝道',
    speedLimitKmh: 40,
    elements: [
      { kind: 'median', style: 'barrier', width: 0.5 },
      { kind: 'median', style: 'paint', width: 7 },
      { kind: 'lane', direction: 'forward', width: 4, use: 'car' },
      { kind: 'median', style: 'paint', width: 4 },
      { kind: 'median', style: 'barrier', width: 0.5 },
    ],
  };
  const withWideRamp = (net: RoadNetwork): RoadNetwork => {
    net.registerCrossSection(wide);
    const before = net.getSegment(4)!;
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after: { ...before, crossSectionId: wide.id } }] } },
      'forward',
    );
    return net;
  };
  return [
    ['出口，沿匝道', divergeNet(), 3],
    ['入口，沿匝道', mergeNet(), 2],
    ['出口，沿主线', withWideRamp(divergeNet({ shift: auxCenter() - 1.5 })), 3],
    ['入口，沿主线', withWideRamp(mergeNet({ shift: auxCenter() - 1.5 })), 2],
  ];
}

export interface ForkOpts {
  /** 分支远端离主干轴线的横向距离（米）。 */
  readonly spread?: number;
  readonly trunkCs?: string;
  readonly branchCs?: string;
  /** 改左、右分支的端点偏移（缺省 ∓1.875，ramp-2-12m 两条车道的中线）。 */
  readonly leftShift?: number;
  readonly rightShift?: number;
  /** 把右分支在节点处的切向转过这个角度（度，逆时针）。 */
  readonly turnDeg?: number;
  readonly nodeExtra?: Partial<RoadNode>;
}

/**
 * 匝道分岔节点（节点 2）：主干是路段 1（ramp-2-12m，沿 +x），左分支路段 2、右分支路段 3（ramp-1-8m）。
 * 分岔：主干 1→2，分支从节点 2 出发到 (500, ±spread)；汇合：分支从 (−300, ±spread) 驶入节点 2，主干 2→1。
 */
export function forkNet(kind: 'diverge' | 'merge' = 'diverge', opts: ForkOpts = {}): RoadNetwork {
  const spread = opts.spread ?? 120;
  const trunkCs = opts.trunkCs ?? 'ramp-2-12m';
  const branchCs = opts.branchCs ?? 'ramp-1-8m';
  const ls = opts.leftShift ?? -1.875;
  const rs = opts.rightShift ?? 1.875;
  const rot = ((opts.turnDeg ?? 0) * Math.PI) / 180;
  const P = { x: 0, y: 0 };
  // 分支在节点处的端点（偏移为正在行车方向右侧，行车方向 +x 的右侧是 −y）和沿 +x 的控制点
  const at = (shift: number, len: number, turn = 0) => ({
    end: { x: 0, y: -shift },
    ctrl: { x: len * Math.cos(turn), y: -shift + len * Math.sin(turn) },
  });
  if (kind === 'diverge') {
    const l = at(ls, 100);
    const r = at(rs, 100, rot);
    return buildNet(
      { 1: { x: -200, y: 0 }, 2: P, 3: { x: 300, y: spread }, 4: { x: 300, y: -spread } },
      [
        { id: 1, from: 1, to: 2, cs: trunkCs },
        { id: 2, from: 2, to: 3, cs: branchCs, startShift: ls, c1: l.ctrl, c2: { x: 200, y: spread } },
        { id: 3, from: 2, to: 4, cs: branchCs, startShift: rs, c1: r.ctrl, c2: { x: 200, y: -spread } },
      ],
      opts.nodeExtra ? { 2: opts.nodeExtra } : {},
    );
  }
  const l = at(ls, -100);
  const r = at(rs, -100, rot);
  return buildNet(
    { 1: { x: 200, y: 0 }, 2: P, 3: { x: -300, y: spread }, 4: { x: -300, y: -spread } },
    [
      { id: 1, from: 2, to: 1, cs: trunkCs },
      { id: 2, from: 3, to: 2, cs: branchCs, endShift: ls, c1: { x: -200, y: spread }, c2: l.ctrl },
      { id: 3, from: 4, to: 2, cs: branchCs, endShift: rs, c1: { x: -200, y: -spread }, c2: r.ctrl },
    ],
    opts.nodeExtra ? { 2: opts.nodeExtra } : {},
  );
}
