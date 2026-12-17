import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import type { Changeset } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import type { Vec2 } from '../math/types';
import { planRemoveRoads } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { buildGrid, planRoad, v } from '../testing/scenarios';
import { indicatorWarnings, zoningOf } from './landUse';
import { planAddSplitLine, planRemoveMarker, planRemoveSplitLine, planZoneParcels } from './operations';
import { ParcelCache } from './ParcelCache';
import { splitRegion } from './splitBlock';

function setup(build: (net: RoadNetwork) => void = (n) => buildGrid(n, 3, 200)) {
  const net = new RoadNetwork();
  build(net);
  const geo = new GeometryCache(net);
  const blocks = new BlockCache(net, geo);
  const parcels = new ParcelCache(net, blocks);
  const undo = new UndoStack(net, (cs) => parcels.execute(cs));
  const run = (label: string, r: { ok: true; changeset: Changeset } | { ok: false; errors: readonly string[] }) => {
    if (!r.ok) throw new Error(`${label}失败：${r.errors.join('；')}`);
    undo.execute(label, r.changeset);
  };
  /** 点所在地块的生效标记点 id；不在地块里时为 null。 */
  const markerAt = (p: Vec2) => {
    const parcel = parcels.parcelAt(p);
    return parcel ? (parcels.markersIn(parcel)[0]?.id ?? 0) : null;
  };
  const state = () => JSON.stringify(net.contentJSON());
  /** 横穿左下街坊的竖线 x = −100：两端在上下红线上。 */
  const across = () => {
    const b = blocks.blockAt(v(-100, -100))!.bounds;
    return [v(-100, b.minY), v(-100, b.maxY)];
  };
  return { net, blocks, parcels, undo, run, markerAt, state, across };
}

const square = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
const region = (polygon: Vec2[], holes: Vec2[][] = []) => {
  const area = 0.5 * polygon.reduce((s, p, i) => s + p.x * polygon[(i + 1) % polygon.length]!.y - polygon[(i + 1) % polygon.length]!.x * p.y, 0);
  const holeArea = holes.reduce((s, h) => s + 0.5 * h.reduce((t, p, i) => t + p.x * h[(i + 1) % h.length]!.y - h[(i + 1) % h.length]!.x * p.y, 0), 0);
  return { polygon, holes, area: area + holeArea, bounds: { minX: polygon[0]!.x, minY: polygon[0]!.y, maxX: polygon[2]!.x, maxY: polygon[2]!.y } };
};

describe('切分街坊', () => {
  // 洞：街坊中间有一圈不连通的路
  const hole = [v(40, 40), v(40, 60), v(60, 60), v(60, 40)];
  const r = region(square(0, 0, 100, 100), [hole]);
  const areas = (lines: Vec2[][]) => splitRegion(r, lines).parcels.map((p) => Math.round(p.area));

  it('切分线伸出红线、悬空的部分不起作用，交叉的两条切成四块', () => {
    // 两端伸进路面
    expect(areas([[v(20, -5), v(20, 105)]])).toEqual([2000, 7600]);
    // 一端悬空：不切
    expect(areas([[v(20, 0), v(20, 50)]])).toEqual([9600]);
    // 两条交叉，竖线穿过洞，洞挂在右上块
    expect(areas([[v(20, 0), v(20, 100)], [v(0, 20), v(100, 20)]]).sort((a, b) => a - b)).toEqual([400, 1600, 1600, 6000]);
  });

  it('只连接洞和红线的切分线、洞里的切分线不切；洞两侧各接一条就把街坊切开', () => {
    expect(areas([[v(0, 50), v(40, 50)]])).toEqual([9600]);
    expect(areas([[v(45, 45), v(55, 55)]])).toEqual([9600]);
    expect(areas([[v(0, 50), v(40, 50)], [v(60, 50), v(100, 50)]])).toEqual([4800, 4800]);
  });
});

describe('切分线', () => {
  it('两端吸附到红线上切出两块；第二条接在第一条上切出第三块；撤销后恢复', () => {
    const { parcels, blocks, run, undo, net } = setup();
    const block = blocks.blockAt(v(-100, -100))!;
    const before = block.area;
    // 端点离红线 0.5 m，吸附上去
    run('画切分线', planAddSplitLine(parcels, [v(-100, block.bounds.minY + 0.5), v(-100, block.bounds.maxY - 0.5)]));
    expect(parcels.parcelsOf(blocks.blockAt(v(-100, -100))!).length).toBe(2);
    const sum = parcels.parcelsOf(block).reduce((s, p) => s + p.area, 0);
    expect(sum).toBeCloseTo(before, 3);
    run('画切分线', planAddSplitLine(parcels, [v(-100, -100), v(block.bounds.minX, -100)]));
    expect(parcels.parcelsOf(block).length).toBe(3);
    expect(net.parcelData.splitLines().length).toBe(2);
    undo.undo();
    undo.undo();
    expect(net.parcelData.splitLines().length).toBe(0);
    expect(parcels.parcelsOf(block).length).toBe(1);
  });

  it('端点不在红线上、跨过道路、没切出新地块时提示', () => {
    const { parcels, blocks, run, across } = setup();
    expect(planAddSplitLine(parcels, [v(-100, -160), v(-100, -40)])).toEqual({ ok: false, errors: ['切分线两端要落在街坊红线或别的切分线上'] });
    const b = blocks.blockAt(v(-100, -100))!.bounds;
    expect(planAddSplitLine(parcels, [v(b.minX, -100), v(0, -100), v(-100, b.minY)])).toEqual({ ok: false, errors: ['切分线不能跨出街坊'] });
    run('画切分线', planAddSplitLine(parcels, across()));
    expect(planAddSplitLine(parcels, across())).toEqual({ ok: false, errors: ['切分线没有切出新地块'] });
  });
});

describe('修路、拆路与地块', () => {
  it('修路切开有标记点的地块：标记点所在的一块保留，另一块复制；压在路上的标记点删掉、各块都复制；撤销重做逐字相同', () => {
    const { parcels, net, run, undo, markerAt, state } = setup();
    run('标记', planZoneParcels(parcels, [v(-140, -100)], zoningOf('residential', 'mid')));
    run('标记', planZoneParcels(parcels, [v(100, -100)], zoningOf('residential', 'mid')));
    const s0 = state();
    // 竖路 x = −80 切开左下街坊（标记点在 x = −140 一侧）
    run('修路', planRoad(net, v(-80, -200), v(-80, 0)));
    expect(markerAt(v(-140, -100))).toBe(1);
    expect(markerAt(v(-40, -100))).toBe(3);
    // 切出来的一块继承性质和指标
    expect(net.parcelData.getMarker(3)).toMatchObject({ use: 'residential', intensity: 'mid', far: 2.8, height: 54 });
    // 横路 y = −100 正好压在右下街坊的标记点上
    run('修路', planRoad(net, v(0, -100), v(200, -100)));
    expect(net.parcelData.getMarker(2)).toBeUndefined();
    expect(markerAt(v(100, -160))).not.toBe(0);
    expect(markerAt(v(100, -40))).not.toBe(0);
    expect(markerAt(v(100, -160))).not.toBe(markerAt(v(100, -40)));
    const s2 = state();
    undo.undo();
    undo.undo();
    expect(state()).toBe(s0);
    undo.redo();
    undo.redo();
    expect(state()).toBe(s2);
  });

  it('拆路合并两个街坊：路中线变成切分线，两边地块和标记点不变；读档后地块相同', () => {
    const { parcels, net, blocks, run, undo, markerAt, state } = setup();
    run('标记', planZoneParcels(parcels, [v(-100, -100)], zoningOf('residential', 'mid')));
    run('标记', planZoneParcels(parcels, [v(-100, 100)], zoningOf('residential', 'mid')));
    const s0 = state();
    const sid = net.querySegments({ minX: -120, minY: -1, maxX: -80, maxY: 1 }).find((id) => {
      const seg = net.getSegment(id)!;
      return net.getNode(seg.start)!.position.y === 0 && net.getNode(seg.end)!.position.y === 0;
    })!;
    run('拆路', planRemoveRoads(net, [sid]));
    expect(blocks.blockAt(v(-100, -100))).toBe(blocks.blockAt(v(-100, 100)));
    // 直路中线只留两端
    expect(net.parcelData.splitLines().map((l) => l.points.length)).toEqual([2]);
    expect(parcels.parcelsOf(blocks.blockAt(v(-100, 0))!).length).toBe(2);
    expect(markerAt(v(-100, -100))).toBe(1);
    expect(markerAt(v(-100, 100))).toBe(2);

    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())) as unknown);
    const re = new ParcelCache(copy, new BlockCache(copy, new GeometryCache(copy)));
    expect(re.all().map((p) => [p.blockKey, Math.round(p.area)])).toEqual(parcels.all().map((p) => [p.blockKey, Math.round(p.area)]));

    undo.undo();
    expect(state()).toBe(s0);
  });

  it('拆掉十字路口：四个街坊合成一个，四条中线把它切回四块', () => {
    const { net, blocks, parcels, run } = setup();
    const center = net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x, net.getNode(id)!.position.y) < 1 && net.getNode(id)!.segments.length === 4)!;
    run('拆路口', planRemoveRoads(net, [...net.getNode(center)!.segments]));
    expect(blocks.size).toBe(1);
    expect(parcels.all().length).toBe(4);
  });

  it('删掉的标记点不会被复制回来；拆路让街坊不再围合时标记点保留，路修回来后重新生效', () => {
    const { parcels, net, blocks, run, markerAt } = setup();
    run('标记', planZoneParcels(parcels, [v(100, 100)], zoningOf('residential', 'mid')));
    run('删标记', planRemoveMarker(parcels, 1));
    expect(markerAt(v(100, 100))).toBe(0);

    run('标记', planZoneParcels(parcels, [v(-100, -100)], zoningOf('residential', 'mid')));
    const edge = net.querySegments({ minX: -201, minY: -120, maxX: -199, maxY: -80 })[0]!;
    run('拆路', planRemoveRoads(net, [edge]));
    expect(blocks.blockAt(v(-100, -100))).toBeUndefined();
    expect(net.parcelData.getMarker(2)).toBeDefined();
    run('修路', planRoad(net, v(-200, -200), v(-200, 0)));
    expect(markerAt(v(-100, -100))).toBe(2);
  });

  it('删掉两个有标记点的地块之间的切分线：合成的地块只留 id 小的标记点', () => {
    const { parcels, net, run, markerAt, across } = setup();
    run('画切分线', planAddSplitLine(parcels, across()));
    run('标记', planZoneParcels(parcels, [v(-60, -100)], zoningOf('residential', 'mid')));
    run('标记', planZoneParcels(parcels, [v(-140, -100)], zoningOf('residential', 'mid')));
    run('删切分线', planRemoveSplitLine(parcels, 1));
    expect(net.parcelData.markers().map((m) => m.id)).toEqual([1]);
    expect(markerAt(v(-140, -100))).toBe(1);
  });
});

describe('刷用地和指标', () => {
  it('拖过几个地块一次刷上；重刷改性质不换标记点；清除删掉标记点；撤销逐字还原；性质和指标进存档', () => {
    const { parcels, net, run, undo, markerAt, state } = setup();
    const s0 = state();
    // 前两个点在同一个街坊里，只算一次
    run('刷用地', planZoneParcels(parcels, [v(-100, -100), v(-120, -80), v(100, -100), v(100, 100)], zoningOf('mixed', 'high', 0.3)));
    expect(net.parcelData.markers().map((m) => [m.id, m.use, m.far, m.commercialShare])).toEqual([
      [1, 'mixed', 3.1, 0.3],
      [2, 'mixed', 3.1, 0.3],
      [3, 'mixed', 3.1, 0.3],
    ]);
    run('刷用地', planZoneParcels(parcels, [v(100, 100)], zoningOf('industrial', 'low')));
    expect(net.parcelData.getMarker(3)).toEqual({ id: 3, position: v(100, 100), use: 'industrial', intensity: 'low', far: 0.8, height: 15 });
    run('清除', planZoneParcels(parcels, [v(100, -100)], null));
    expect(markerAt(v(100, -100))).toBe(0);

    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())) as unknown);
    expect(copy.parcelData.markers()).toEqual(net.parcelData.markers());

    undo.undo();
    undo.undo();
    undo.undo();
    expect(state()).toBe(s0);
  });

  it('容积率、限高超出档的上限时提示，档内不提示', () => {
    expect(indicatorWarnings(zoningOf('residential', 'low'))).toEqual([]);
    expect(indicatorWarnings({ ...zoningOf('residential', 'low'), far: 2, height: 30 })).toEqual([
      '容积率 2 超过 1.6（多层Ⅰ类上限，GB 50180-2018 表 4.0.2）',
      '限高 30 m 超过 27 m（多层Ⅰ类上限，GB 50180-2018 表 4.0.2）',
    ]);
    expect(indicatorWarnings({ ...zoningOf('office', 'mid'), far: 3.5 })).toEqual(['容积率 3.5 超过 3（办公中档暂定上限）']);
  });
});
