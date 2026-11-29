import type { GeometryCache } from '../geometry/GeometryCache';
import { nodeHeightAboveGround } from '../ground';
import { distanceToPolygonBoundary, isSelfIntersecting, pointInPolygon, signedArea } from '../math/polygon';
import { segmentIntersection } from '../math/polyline';
import type { Vec2 } from '../math/types';
import type { NetworkView } from '../network/view';
import { faceKey, heCode } from './faces';
import { ringBounds, ringInsideRing } from './ring';
import { type Block, GROUND_MAX_HEIGHT, MIN_BLOCK_AREA, MIN_BLOCK_WIDTH } from './types';

// 街坊不变量检查。测试用，也可以在开发时对整张地图跑一遍找 bug。

/** 检查全部街坊的不变量，返回违反项（空数组表示通过）。 */
export function checkBlockInvariants(net: NetworkView, blocks: readonly Block[]): string[] {
  const errors: string[] = [];
  const seenEdges = new Map<number, string>();
  for (const b of blocks) {
    const name = `街坊 ${b.key}`;
    const outer = b.polygon;
    if (outer.length < 3) {
      errors.push(`${name} 外轮廓点数不足`);
      continue;
    }
    const outerArea = signedArea(outer);
    if (!(outerArea > 0)) errors.push(`${name} 外轮廓不是逆时针`);
    if (isSelfIntersecting(outer)) errors.push(`${name} 外轮廓自相交`);
    if (hasDuplicateConsecutive(outer)) errors.push(`${name} 外轮廓有重复点`);
    const ob = ringBounds(outer);
    let area = outerArea;
    b.holes.forEach((h, i) => {
      const ha = signedArea(h);
      if (!(ha < 0)) errors.push(`${name} 洞 ${i} 不是顺时针`);
      if (isSelfIntersecting(h)) errors.push(`${name} 洞 ${i} 自相交`);
      if (!ringInsideRing(h, ringBounds(h), outer, ob)) errors.push(`${name} 洞 ${i} 不在外轮廓之内`);
      for (let k = 0; k < i; k++) if (ringsTouch(h, b.holes[k]!)) errors.push(`${name} 洞 ${i} 与洞 ${k} 相交`);
      area += ha;
    });
    if (Math.abs(area - b.area) > 1e-6 * Math.max(1, Math.abs(area))) errors.push(`${name} 面积 ${b.area} 与轮廓算出的 ${area} 不符`);
    if (b.area < MIN_BLOCK_AREA) errors.push(`${name} 面积 ${b.area} 小于下限`);
    const perimeterAll = b.holes.reduce((sum, h) => sum + perimeter(h), perimeter(outer));
    if (2 * b.area < MIN_BLOCK_WIDTH * perimeterAll) errors.push(`${name} 平均宽度小于下限`);
    if (b.holes.length !== b.holeBoundaries.length || b.holes.length !== b.holeKeys.length) errors.push(`${name} 洞的数组长度不一致`);
    if (b.bounds.minX !== ob.minX || b.bounds.maxX !== ob.maxX || b.bounds.minY !== ob.minY || b.bounds.maxY !== ob.maxY) {
      errors.push(`${name} 包围盒不对`);
    }

    // key 与边界一致；边界首尾相接；边界上都是地面道路
    const codes = b.boundary.map((e) => heCode(e.segmentId, e.side === 'right'));
    if (faceKey(codes) !== b.key) errors.push(`${name} key 与边界路段不一致`);
    b.holeBoundaries.forEach((hb, i) => {
      if (faceKey(hb.map((e) => heCode(e.segmentId, e.side === 'right'))) !== b.holeKeys[i]) errors.push(`${name} 洞 ${i} 的 key 与边界不一致`);
    });
    for (const ring of [b.boundary, ...b.holeBoundaries]) {
      ring.forEach((e, i) => {
        const next = ring[(i + 1) % ring.length]!;
        if (e.to !== next.from) errors.push(`${name} 边界在路段 ${e.segmentId} 之后断开`);
        const seg = net.getSegment(e.segmentId);
        if (!seg) {
          errors.push(`${name} 边界路段 ${e.segmentId} 不存在`);
          return;
        }
        const [from, to] = e.side === 'left' ? [seg.start, seg.end] : [seg.end, seg.start];
        if (from !== e.from || to !== e.to) errors.push(`${name} 边界路段 ${e.segmentId} 的方向与节点不符`);
        for (const nid of [seg.start, seg.end]) {
          const n = net.getNode(nid);
          if (!n || Math.abs(nodeHeightAboveGround(net, n)) > GROUND_MAX_HEIGHT) errors.push(`${name} 边界路段 ${e.segmentId} 不是地面道路`);
        }
        // 每条有向路段只属于一个面
        const code = heCode(e.segmentId, e.side === 'right');
        const owner = seenEdges.get(code);
        if (owner !== undefined && owner !== name) errors.push(`有向路段 ${e.segmentId}${e.side} 同时属于 ${owner} 和 ${name}`);
        seenEdges.set(code, name);
      });
    }
  }
  return errors;
}

/**
 * 街坊不压在地面道路上：地面路段（裁剪到两端退让之间的）中心线采样点都不在任何街坊内部（外轮廓内、洞外）。
 * 孤岛没有变成洞、或者红线取错了一侧，都会被它发现。
 * 断头路的端点正好在端口横线上，所以离边界 1 cm 以内的点不算。
 * 不检查节点本身：折角很大的两条臂相接时，外侧的转角圆角从节点内侧切过，节点不在路面上。
 */
export function checkBlocksClearOfRoads(net: NetworkView & { segmentIds(): number[] }, geo: GeometryCache, blocks: readonly Block[]): string[] {
  const errors: string[] = [];
  const inside = (p: Vec2): Block | undefined =>
    blocks.find(
      (b) =>
        p.x >= b.bounds.minX &&
        p.x <= b.bounds.maxX &&
        p.y >= b.bounds.minY &&
        p.y <= b.bounds.maxY &&
        pointInPolygon(p, b.polygon) &&
        !b.holes.some((h) => pointInPolygon(p, h)) &&
        distanceToPolygonBoundary(p, b.polygon) > 0.01 &&
        b.holes.every((h) => distanceToPolygonBoundary(p, h) > 0.01),
    );
  for (const sid of net.segmentIds()) {
    const seg = net.getSegment(sid)!;
    const a = net.getNode(seg.start)!;
    const b = net.getNode(seg.end)!;
    if (Math.abs(nodeHeightAboveGround(net, a)) > GROUND_MAX_HEIGHT || Math.abs(nodeHeightAboveGround(net, b)) > GROUND_MAX_HEIGHT) continue;
    const g = geo.getSegment(sid);
    if (!g) continue;
    for (const p of g.centerline.points) {
      const hit = inside(p);
      if (hit) {
        errors.push(`地面路段 ${sid} 上的点 (${p.x.toFixed(2)}, ${p.y.toFixed(2)}) 落在街坊 ${hit.key} 内`);
        break;
      }
    }
  }
  return errors;
}

function perimeter(r: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < r.length; i++) sum += Math.hypot(r[(i + 1) % r.length]!.x - r[i]!.x, r[(i + 1) % r.length]!.y - r[i]!.y);
  return sum;
}

function hasDuplicateConsecutive(r: readonly Vec2[]): boolean {
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    if (a.x === b.x && a.y === b.y) return true;
  }
  return false;
}

function ringsTouch(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (segmentIntersection(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!) !== null) return true;
    }
  }
  return false;
}
