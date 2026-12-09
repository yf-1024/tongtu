import { distance } from '../core/math/vec';
import { type RampForkSite, findRampForkSite, forkSideOf } from '../core/network/rampFork';
import { type RampSite, alignRampSiteToOpposite, findRampSite } from '../core/network/rampSite';
import { SINGLE_LANE_RAMP } from '../core/network/rampTypes';
import { MIN_CLEARANCE } from '../core/network/rules';
import { computeSnap } from '../core/snapping/snap';
import { chainStart } from './rampPenLine';
import type { PointerState, RampPenState } from './rampPenState';

export function refreshHover(pen: RampPenState): void {
  const p = pen.pointer;
  const ctx = pen.ctx;
  pen.hoverSite = null;
  pen.hoverFork = null;
  pen.hoverAligned = false;
  pen.hoverFar = null;
  pen.hoverCursor = null;
  pen.hoverOver = null;
  pen.mode = 'none';
  if (!p || !ctx) return;
  const inputs = pen.host.inputs();
  const net = pen.editor.network;
  if (pen.fork) {
    pen.mode = 'fork';
    refreshFar(pen, p);
    return;
  }
  if (pen.site) {
    const picked = pickSite(pen, p.x, p.y);
    const b = picked?.site ?? null;
    // 同一路段同侧的两点是集散车道（M5-P152）：选集散车道横断面、两点都在右侧时修集散车道，否则按出口画
    const collector = b !== null && pen.isCollector(b);
    if (b && (b.segmentId !== pen.site.segmentId || collector) && (picked!.direct || !passesOver(pen, b, p))) {
      const aligned = b.rightSide && !p.alt && !collector ? alignRampSiteToOpposite(net, b, pen.snapRadius()) : null;
      pen.hoverSite = aligned?.site ?? b;
      pen.hoverAligned = aligned !== null;
      pen.mode = 'connect';
      return;
    }
    pen.mode = 'exit';
    refreshFar(pen, p);
    return;
  }
  // 没有选起点：先看有没有断头（修分岔），再看主线
  const c = ctx.pickAboveGround(p.x, p.y, inputs.height);
  pen.hoverFork = pen.start
    ? null
    : pickFork(pen, p.x, p.y) ?? (c ? findRampForkSite(net, c, pen.snapRadius(), 'exit') ?? findRampForkSite(net, c, pen.snapRadius(), 'entry') : null);
  if (pen.hoverFork) {
    pen.mode = 'site';
    return;
  }
  const picked = pickSite(pen, p.x, p.y);
  const site = picked?.site ?? null;
  if (pen.start) {
    // 起点已经放下：主线上的点是入口的终点（左侧是左侧入口），别处放中间点或修不接主线的匝道类路
    if (site && (picked!.direct || !passesOver(pen, site, p))) {
      const aligned = site.rightSide && !p.alt ? alignRampSiteToOpposite(net, site, pen.snapRadius()) : null;
      pen.hoverSite = aligned?.site ?? site;
      pen.hoverAligned = aligned !== null;
      pen.mode = 'entry';
      return;
    }
    pen.mode = 'draft';
    refreshFar(pen, p);
    return;
  }
  if (!site) return;
  const aligned = site.rightSide && !p.alt ? alignRampSiteToOpposite(net, site, pen.snapRadius()) : null;
  pen.hoverSite = aligned?.site ?? site;
  pen.hoverAligned = aligned !== null;
  pen.mode = 'site';
}

/**
 * 光标没有直接落在主线的画面上、而是按绘制高度吸到主线的平面位置时：与主线（笔处的离地高度）高差不小于 MIN_CLEARANCE，
 * 这一点是跨线或下穿的中间点，不是分合流点；记下高差给标签用。光标直接落在主线上（`direct`）一律接主线，不走这里。
 */
export function passesOver(pen: RampPenState, site: RampSite, p: PointerState): boolean {
  const height = pen.host.inputs().height;
  const c = pen.ctx!.pickAboveGround(p.x, p.y, height);
  if (!c) return false;
  const dz = pen.editor.network.ground.heightAt(c.x, c.y) + height - site.elevation;
  if (Math.abs(dz) < MIN_CLEARANCE) return false;
  pen.hoverOver = { site, dz };
  return true;
}

/** exit、fork、draft 模式：吸附后的远端。 */
export function refreshFar(pen: RampPenState, p: PointerState): void {
  const ctx = pen.ctx!;
  const inputs = pen.host.inputs();
  const net = pen.editor.network;
  const base = chainStart(pen);
  if (!base) return;
  // 修分岔的第一条分支：还没有中间点时按光标在主干的哪一侧定这条分支画在哪侧
  const fork = pen.fork;
  if (fork && !pen.forkFirst && pen.strokes.length === 0) {
    const g = ctx.pickGround(p.x, p.y, fork.elevation);
    if (g) pen.forkSide = forkSideOf(fork, g);
  }
  const cursor = ctx.pickAboveGround(p.x, p.y, inputs.height);
  if (!cursor) return;
  pen.hoverCursor = cursor;
  const z = net.ground.heightAt(cursor.x, cursor.y) + inputs.height;
  const far = computeSnap(net, {
    cursor,
    elevation: z,
    radius: pen.snapRadius(),
    role: 'end',
    crossSectionId: fork ? SINGLE_LANE_RAMP : inputs.crossSectionId,
    start: { position: base.position, elevation: base.elevation, target: { kind: 'point', position: base.position } },
    control: null,
    previousDirection: base.direction,
    settings: inputs.snap,
    free: p.alt,
  });
  // 匝道远端不按变宽点对齐（planRamp 只接节点本身）：吸到路端的对齐点时就是那个节点
  const node = far.align && far.target.kind === 'node' ? net.getNode(far.target.nodeId) : null;
  pen.hoverFar = node ? { ...far, position: node.position, notes: [], align: undefined } : far;
}

/**
 * 光标下的主线位置。主线可能是高架：先用画面拾取到的路段的高程求光标处的点（`direct`：光标就在这条路上，接它，用它的高程），
 * 拾取不到再按绘制高度求（`direct` 为 false）。
 */
export function pickSite(pen: RampPenState, x: number, y: number): { readonly site: RampSite; readonly direct: boolean } | null {
  const ctx = pen.ctx!;
  const net = pen.editor.network;
  const r = pen.snapRadius();
  const pick = pen.editor.pickRoad(x, y);
  if (pick?.kind === 'segment') {
    const seg = net.getSegment(pick.id);
    if (seg) {
      const z0 = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
      const p0 = ctx.pickGround(x, y, z0);
      const first = p0 ? findRampSite(net, p0, r) : null;
      if (first) {
        const p1 = ctx.pickGround(x, y, first.elevation);
        const site = (p1 && findRampSite(net, p1, r)) ?? first;
        if (site.segmentId === pick.id) return { site, direct: true };
      }
    }
  }
  const c = ctx.pickAboveGround(x, y, pen.host.inputs().height);
  const site = c ? findRampSite(net, c, r) : null;
  return site ? { site, direct: false } : null;
}

/** 光标下画面拾取到的路段端点里能修分岔的断头。 */
export function pickFork(pen: RampPenState, x: number, y: number): RampForkSite | null {
  const net = pen.editor.network;
  const pick = pen.editor.pickRoad(x, y);
  if (pick?.kind !== 'segment') return null;
  const seg = net.getSegment(pick.id);
  if (!seg) return null;
  const z = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
  const c = pen.ctx!.pickGround(x, y, z);
  if (!c) return null;
  return findRampForkSite(net, c, pen.snapRadius(), 'exit') ?? findRampForkSite(net, c, pen.snapRadius(), 'entry');
}

/** 撤销、重做等修改之后，分合流点所在的路段可能被切分或删掉：按原位置重新找主线，找不到就回到选点。 */
export function validateSite(pen: RampPenState): void {
  if (pen.fork) {
    const again = findRampForkSite(pen.editor.network, pen.fork.position, 0.5, pen.fork.kind);
    if (!again || again.nodeId !== pen.fork.nodeId) pen.reset();
    else pen.fork = again;
    return;
  }
  const s = pen.site;
  if (!s) return;
  const again = findRampSite(pen.editor.network, s.position, 0.5);
  if (!again || distance(again.position, s.position) > 0.5) {
    pen.reset();
    return;
  }
  pen.site = { ...again, rightSide: s.rightSide };
}
