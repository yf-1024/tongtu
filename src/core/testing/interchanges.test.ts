import { describe, expect, it } from 'vitest';
import { bezierPoint } from '../math/bezier';
import { GeometryCache } from '../geometry/GeometryCache';
import { buildJunctionGeometry } from '../geometry/junction';
import { totalWidth } from '../network/crossSections';
import { RoadNetwork } from '../network/RoadNetwork';
import { validateNetwork } from '../network/validate';
import { LEFT_RAMP_WARNING } from '../network/rampTypes';
import { type InterchangeBuild, buildCloverleafCD, buildDirectionalY, buildParcloA, buildSpui, buildTurbine } from './interchanges';

// 样例立交（M5-P136 三座枢纽，M5-P189 两种紧凑形式）：用修路笔的规划函数修出，检查规范指标。车流通过另见 src/sim/interchanges.test.ts。

/**
 * 每座立交只修一次，各用例共用（只读）。在第一次用到时才修，不在收集用例时修：
 * 修一座立交要几秒，几处各修一遍时机器忙会超过单条超时。
 */
function builtOnce<T extends InterchangeBuild>(build: (net: RoadNetwork) => T): () => { net: RoadNetwork; result: T } {
  let built: { net: RoadNetwork; result: T } | undefined;
  return () => {
    if (!built) {
      const net = new RoadNetwork();
      built = { net, result: build(net) };
    }
    return built;
  };
}

const CLOVERLEAF_CD = builtOnce(buildCloverleafCD);
const TURBINE = builtOnce(buildTurbine);
const DIRECTIONAL_Y = builtOnce(buildDirectionalY);
const SPUI = builtOnce(buildSpui);
const PARCLO_A = builtOnce(buildParcloA);

const BUILDS: [string, () => { net: RoadNetwork; result: InterchangeBuild }][] = [
  ['cloverleafCD', CLOVERLEAF_CD],
  ['turbine', TURBINE],
  ['directionalY', DIRECTIONAL_Y],
  ['spui', SPUI],
  ['parcloA', PARCLO_A],
];

describe.each(BUILDS)('样例立交 %s', (name, built) => {
  it('路网合法：含交叉处净空不小于 5 m', () => {
    const { net, result } = built();
    expect(result.ramps.length).toBeGreaterThanOrEqual(4);
    expect(validateNetwork(net)).toEqual([]);
  });

  // 规划的警告已按设计速度对照半径（表 8.2.1 一般值）、每段纵坡（表 8.3.1）和竖曲线（表 8.3.3），没有警告即全部满足
  it('除左侧出入口提示外没有警告', () => {
    const { result } = built();
    const other = result.warnings.filter((w) => !w.endsWith(LEFT_RAMP_WARNING));
    expect(other).toEqual([]);
    if (name === 'directionalY') expect(result.warnings.length).toBeGreaterThan(0);
    else expect(result.warnings).toEqual([]);
  });
});

/** 匝道和端部单行路（不含主线、被交路）路面的包围盒：中心线采样点向两侧各扩半个路宽。 */
function rampBox(net: RoadNetwork): { minX: number; maxX: number; minY: number; maxY: number } {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const id of net.segmentIds()) {
    const seg = net.getSegment(id)!;
    const cs = net.getCrossSection(seg.crossSectionId)!;
    if (cs.roadClass !== 'ramp' && cs.roadClass !== 'local') continue;
    const h = totalWidth(cs) / 2;
    const c = { p0: net.getNode(seg.start)!.position, p1: seg.c1, p2: seg.c2, p3: net.getNode(seg.end)!.position };
    for (let k = 0; k <= 16; k++) {
      const q = bezierPoint(c, k / 16);
      box.minX = Math.min(box.minX, q.x - h);
      box.maxX = Math.max(box.maxX, q.x + h);
      box.minY = Math.min(box.minY, q.y - h);
      box.maxY = Math.max(box.maxY, q.y + h);
    }
  }
  return box;
}

describe('紧凑形式（M5-P189）', () => {
  it('单点菱形：一个 4 臂路口，三相位；匝道区 ±385 × ±57 m 以内', () => {
    const { net, result: { junction } } = SPUI();
    const j = buildJunctionGeometry(net, junction)!;
    expect(j.arms.length).toBe(4);
    expect(j.control?.kind).toBe('signal');
    expect(j.control?.kind === 'signal' && j.control.plan?.phases.length).toBe(3);
    // 路口沿快速路约 63 m，比最大跨径宽：路口两侧的墩立在路口多边形的切角里，不缺墩
    const cache = new GeometryCache(net);
    expect(net.segmentIds().flatMap((id) => cache.getSegmentPiers(id)?.missing ?? [])).toEqual([]);
    expect(net.nodeIds().flatMap((id) => cache.getJunctionPiers(id)?.missing ?? [])).toEqual([]);
    const b = rampBox(net);
    expect(Math.max(-b.minX, b.maxX)).toBeLessThan(385);
    expect(Math.max(-b.minY, b.maxY)).toBeLessThan(57);
  });

  it('部分苜蓿叶 A 型：两个丁字端部路口都有信号灯；匝道区 ±335 × ±162 m 以内', () => {
    const { net, result: { terminals } } = PARCLO_A();
    for (const t of terminals) {
      const j = buildJunctionGeometry(net, t)!;
      expect(j.arms.length).toBe(3);
      expect(j.control?.kind).toBe('signal');
    }
    const b = rampBox(net);
    expect(Math.max(-b.minX, b.maxX)).toBeLessThan(335);
    expect(Math.max(-b.minY, b.maxY)).toBeLessThan(162);
  });
});

// 样例立交的尺寸（M5-P188）：匝道和集散车道中心线离中心最远处的上限，比实测（苜蓿叶 270 / 520 m、涡轮 920 m、定向 1170 m）大 5 m。立交小型化提案的目标见 2026-11-19-立交样例场景.md"尺寸"一节
describe.each([
  ['cloverleafCD', CLOVERLEAF_CD, 275, 525],
  ['turbine', TURBINE, 925, 925],
  ['directionalY', DIRECTIONAL_Y, 1175, 1175],
] as const)('样例立交 %s 的尺寸', (_name, built, ramps, all) => {
  it(`匝道（不含集散车道）在 ±${ramps} m 以内，含集散车道在 ±${all} m 以内`, () => {
    const { net } = built();
    const reach = (cd: boolean) => {
      let m = 0;
      for (const id of net.segmentIds()) {
        const seg = net.getSegment(id)!;
        if (net.getCrossSection(seg.crossSectionId)!.roadClass !== 'ramp' || (!cd && seg.crossSectionId.startsWith('cd'))) continue;
        const b = net.getCurve(id)!.bounds;
        m = Math.max(m, -b.minX, b.maxX, -b.minY, b.maxY);
      }
      return m;
    };
    expect(reach(false)).toBeLessThan(ramps);
    expect(reach(true)).toBeLessThan(all);
  });
});
