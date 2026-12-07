import { describe, expect, it } from 'vitest';
import type { Ground } from '../ground';
import { hillyGround, tiltedGround } from '../testing/grounds';
import { RoadNetwork } from './RoadNetwork';
import { UndoStack } from '../commands/UndoStack';
import { SCENARIOS, addDualRoad, addRoad, buildUnderpassSite, v } from '../testing/scenarios';
import { ACCEPT } from '../testing/tier';
import { networkBase } from './planBase';
import { validateNetwork } from './validate';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import {
  type Crossing,
  type InterchangeForm,
  type InterchangeTier,
  TIERED_FORMS,
  crossingProblem,
  findCrossing,
  planInterchange,
} from './interchangeTemplate';

const CROSS = 'arterial-3board-6-barrier';
const FORMS: readonly InterchangeForm[] = ['diamond', 'spui', 'parclo', 'cloverleaf'];

/** 东西向双幅主线高 z，跨过南北向被交路（紧凑苜蓿叶时是地面上的双幅快速路）。 */
function crossingScene(form: InterchangeForm, main = 'expressway-1way-3', z = 9): RoadNetwork {
  const net = new RoadNetwork();
  addDualRoad(net, v(-2000, 0), v(2000, 0), { cs: main, z0: z, z1: z });
  if (form === 'cloverleaf') addDualRoad(net, v(0, -2000), v(0, 2000), { cs: 'expressway-1way-3' });
  else addRoad(net, v(0, -800), v(0, 800), { cs: CROSS });
  return net;
}

/**
 * 东西向双幅主线高 9 m，跨过弯曲的单幅被交路：二次曲线两端在 x = −off、控制点在 (off, 0)，在交点 (0, 0) 处朝北，
 * 交点处半径 1600² / (8 off) m。
 */
function curvedCrossScene(off: number): RoadNetwork {
  const net = new RoadNetwork();
  addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9 });
  addRoad(net, v(-off, -800), v(-off, 800), { cs: CROSS, control: v(off, 0) });
  return net;
}

function crossingAt(net: RoadNetwork, x = 5, y = 5): Crossing {
  const c = findCrossing(networkBase(net), v(x, y));
  if (c === null || typeof c === 'string') throw new Error(`没有立体交叉：${c}`);
  return c;
}

function tiersOf(form: InterchangeForm): InterchangeTier[] {
  return TIERED_FORMS.has(form) ? ['standard', 'compact'] : ['standard'];
}

/** 放下模板并检查：成功、路网合法、警告只有允许的几种；返回放下后的路网。 */
function placeAndCheck(net: RoadNetwork, form: InterchangeForm, tier: InterchangeTier): void {
  const r = planInterchange(networkBase(net), crossingAt(net), form, tier);
  if (!r.ok) throw new Error(r.errors.join('；'));
  // 紧凑档用极限值，必然带"低于一般值"
  const allowed = r.warnings.filter((w) => !(tier === 'compact' && w.includes('低于一般值')));
  expect(allowed).toEqual([]);
  expect(r.footprint!.area).toBeGreaterThan(0);
  net.applyChangeset(r.changeset, 'forward');
  expect(validateNetwork(net)).toEqual([]);
}

describe('立交模板：四种形式放在空地图的跨线处', () => {
  for (const form of FORMS) {
    for (const tier of tiersOf(form)) {
      it(`${form} ${tier}：无警告，撤销、重做完整往返`, () => {
        const net = crossingScene(form);
        const before = JSON.stringify(net.contentJSON());
        const r = planInterchange(networkBase(net), crossingAt(net), form, tier);
        if (!r.ok) throw new Error(r.errors.join('；'));
        expect(r.warnings.filter((w) => !(tier === 'compact' && w.includes('低于一般值')))).toEqual([]);
        const undo = new UndoStack(net);
        undo.execute('修立交', r.changeset);
        expect(validateNetwork(net)).toEqual([]);
        const after = JSON.stringify(net.contentJSON());
        undo.undo();
        expect(JSON.stringify(net.contentJSON())).toBe(before);
        undo.redo();
        expect(JSON.stringify(net.contentJSON())).toBe(after);
      });
    }
  }

  it('被交路在交点旁有折点（切点比交点离光标近）：仍认出立体交叉', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9 });
    addRoad(net, v(0, -800), v(6, 30), { cs: CROSS });
    addRoad(net, v(6, 30), v(0, 800), { cs: CROSS });
    expect(typeof findCrossing(networkBase(net), v(5, 25))).toBe('object');
  });

  it('被交路是缓弯的一段（远端偏出切线几十米）：不当成要去掉的道路', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9 });
    addRoad(net, v(-75, -800), v(-75, 800), { cs: CROSS, control: v(75, 0) });
    // 占地外的一条路，使挡路检测走两遍
    addRoad(net, v(600, 600), v(800, 600), { cs: 'local-2' });
    placeAndCheck(net, 'diamond', 'standard');
  });

  it('部分苜蓿叶的单行路终点落在被交路上时接成路口（被交路在 x = −800）', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-3600, 0), v(3200, 0), { z0: 9, z1: 9 });
    addRoad(net, v(-800, -900), v(-800, 900), { cs: CROSS });
    const r = planInterchange(networkBase(net), crossingAt(net, -800, 5), 'parclo', 'standard');
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings).toEqual([]);
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('部分苜蓿叶放在弯曲的被交路上（交点处半径约 2 km）：端部路口落在被交路上', () => {
    placeAndCheck(curvedCrossScene(150), 'parclo', 'standard');
  });

  it('被交路过交点后回弯（远端比起点更靠南）：按交点处的方向布置，菱形、部分苜蓿叶都能放', () => {
    for (const form of ['diamond', 'parclo'] as const) {
      const net = new RoadNetwork();
      addDualRoad(net, v(-3000, 0), v(3000, 0), { z0: 9, z1: 9 });
      addRoad(net, v(0, -800), v(0, 500), { cs: CROSS });
      addRoad(net, v(0, 500), v(-2400, -1000), { cs: CROSS, control: v(0, 1500) });
      placeAndCheck(net, form, 'standard');
    }
  });

  it('被交路弯得太急（端部路口处交角低于 70°）：部分苜蓿叶报弯得太急，菱形照样能放', () => {
    const net = curvedCrossScene(1200);
    const r = planInterchange(networkBase(net), crossingAt(net, 0, 0), 'parclo', 'standard');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual([expect.stringMatching(/^被交路弯得太急：端部路口处.*交角只有 \d+°/)]);
    placeAndCheck(net, 'diamond', 'standard');
  });

  it('被交路弯得更急（交点处半径约 200 m）：菱形放不下时错误后附上被交路弯曲的说明', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9 });
    addRoad(net, v(-525, -450), v(-525, 450), { cs: CROSS, control: v(525, 0) });
    const r = planInterchange(networkBase(net), crossingAt(net, 0, 0), 'diamond', 'standard');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.at(-1)).toMatch(/^被交路在交点附近是弯的（半径约 \d+ m）/);
  });

  it('紧凑档占地比标准档小', () => {
    for (const form of FORMS.filter((f) => TIERED_FORMS.has(f))) {
      const net = crossingScene(form);
      const c = crossingAt(net);
      const area = (tier: InterchangeTier) => {
        const r = planInterchange(networkBase(net), c, form, tier);
        if (!r.ok) throw new Error(r.errors.join('；'));
        return r.footprint!.area;
      };
      expect(area('compact')).toBeLessThan(area('standard'));
    }
  });
});

// 守：主线横断面不同（宽度、车道数）和净空高差不同时，模板都能放下。
// 横断面各取一个高差（9 m），高差的两端（最低、最高）只用默认主线测，不做横断面 × 高差的全组合
describe.runIf(ACCEPT)('立交模板：各种主线横断面和高差', () => {
  for (const main of ['expressway-1way-3', 'expressway-1way-4-20m', 'highway-1way-3']) {
    for (const form of FORMS) {
      const low = form === 'spui' ? 7 : 6;
      for (const z of main === 'expressway-1way-3' ? [low, 9, 12] : [9]) {
        for (const tier of tiersOf(form)) {
          it(`${main} 高 ${z} m：${form} ${tier}`, () => {
            placeAndCheck(crossingScene(form, main, z), form, tier);
          });
        }
      }
    }
  }
});

describe.runIf(ACCEPT)('立交模板：弯曲的被交路', () => {
  // 被交路向一侧弯，交点处半径约 800 m（再急时环形匝道半径低于极限值，有警告）；向另一侧弯是镜像，不重复测
  for (const off of [400]) {
    for (const form of ['diamond', 'spui', 'parclo'] as const) {
      for (const tier of tiersOf(form)) {
        it(`弯出 ${off} m：${form} ${tier}`, () => {
          placeAndCheck(curvedCrossScene(off), form, tier);
        });
      }
    }
  }
});

/** 示例城市北面空地上新修高架双幅快速路（y = 2500，高 9 m）和被交路（x = 1000），城区和已有立交都在 1.5 km 以外。 */
function demoSite(form: InterchangeForm): RoadNetwork {
  const net = new RoadNetwork();
  SCENARIOS.demo(net);
  addDualRoad(net, v(-1500, 2500), v(3500, 2500), { z0: 9, z1: 9 });
  if (form === 'cloverleaf') addDualRoad(net, v(1000, 1300), v(1000, 3700));
  else addRoad(net, v(1000, 1600), v(1000, 3400), { cs: CROSS });
  return net;
}

describe.runIf(ACCEPT)('立交模板：示例城市', () => {
  for (const form of FORMS) {
    for (const tier of tiersOf(form)) {
      it(`城外新修的跨线处：${form} ${tier}`, () => {
        const net = demoSite(form);
        const r = planInterchange(networkBase(net), crossingAt(net, 1000, 2500), form, tier);
        if (!r.ok) throw new Error(r.errors.join('；'));
        expect(r.warnings.filter((w) => !(tier === 'compact' && w.includes('低于一般值')))).toEqual([]);
        const before = JSON.stringify(net.contentJSON());
        const undo = new UndoStack(net);
        undo.execute('修立交', r.changeset);
        expect(validateNetwork(net)).toEqual([]);
        undo.undo();
        expect(JSON.stringify(net.contentJSON())).toBe(before);
      });
    }
  }
});

describe('立交模板：不能放的情形', () => {
  it('示例城市：高架快速路下城区主干路的交叉处已有匝道', () => {
    const net = new RoadNetwork();
    SCENARIOS.demo(net);
    expect(crossingProblem(networkBase(net), crossingAt(net, -1000, 0), 'diamond')).toMatch(/已有立交/);
  });

  it('平面交叉不是立体交叉', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: CROSS });
    addRoad(net, v(0, -300), v(0, 300), { cs: CROSS });
    expect(findCrossing(networkBase(net), v(0, 0))).toMatch(/不是立体交叉/);
  });

  it('离交点超过吸附半径时没有交叉', () => {
    const net = crossingScene('diamond');
    expect(findCrossing(networkBase(net), v(200, 200))).toBeNull();
  });

  it('交角小于 70°', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9, cs: 'expressway-1way-3' });
    addRoad(net, v(-300, -800), v(300, 800), { cs: CROSS });
    expect(crossingProblem(networkBase(net), crossingAt(net, 0, 0), 'diamond')).toMatch(/交角/);
  });

  it('上层不是双幅路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-800, 0), v(800, 0), { cs: CROSS, z0: 9, z1: 9 });
    addRoad(net, v(0, -800), v(0, 800), { cs: CROSS });
    expect(crossingProblem(networkBase(net), crossingAt(net), 'diamond')).toMatch(/上层是双幅/);
  });

  it('被交路是单向路、紧凑苜蓿叶的被交路不是双幅路', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 9, z1: 9, cs: 'expressway-1way-3' });
    addRoad(net, v(0, -800), v(0, 800), { cs: 'local-oneway-2' });
    const c = crossingAt(net);
    expect(crossingProblem(networkBase(net), c, 'parclo')).toMatch(/双向道路/);
    expect(crossingProblem(networkBase(net), c, 'cloverleaf')).toMatch(/两条路都是双幅/);
  });

  it('单点菱形要求主线高出 6.5 m', () => {
    const net = crossingScene('spui', 'expressway-1way-3', 6);
    expect(crossingProblem(networkBase(net), crossingAt(net), 'spui')).toMatch(/6\.5 m/);
  });

  it('交点附近已有匝道（菱形、单点菱形放下后）', () => {
    for (const form of ['diamond', 'spui'] as const) {
      const net = crossingScene(form);
      placeAndCheck(net, form, 'standard');
      expect(crossingProblem(networkBase(net), crossingAt(net), 'parclo')).toMatch(/已有立交/);
    }
  });

  it('占地范围内有已有道路：整座失败，列出挡路的路段', () => {
    const net = crossingScene('parclo');
    addRoad(net, v(-600, -150), v(600, -150), { cs: 'local-2' });
    const r = planInterchange(networkBase(net), crossingAt(net), 'parclo', 'standard');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]).toMatch(/占地范围内有 \d+ 条已有道路/);
    expect(r.blocked.length).toBeGreaterThan(0);
    // 平行路与被交路平交，被切成两段；挡路的都是它
    for (const sid of r.blocked) expect(net.getSegment(sid)!.crossSectionId).toBe('local-2');
    expect(r.footprint).not.toBeNull();
  });
});

describe('立交模板：主线下穿被交路（下穿式）', () => {
  function underpassNet(): RoadNetwork {
    const net = new RoadNetwork();
    buildUnderpassSite(net);
    return net;
  }

  it('findCrossing：双幅路在下是主线，单幅路在上是被交路', () => {
    const c = crossingAt(underpassNet());
    expect(c.mainBelow).toBe(true);
    expect(c.main.dual).toBe(true);
    expect(c.main.elevation).toBeCloseTo(-7);
    expect(c.cross.elevation).toBe(0);
  });

  /** 下穿式放模板：成功、路网合法、撤销重做完整往返；返回新修的匝道。 */
  function placeUnderpass(form: InterchangeForm, tier: InterchangeTier) {
    const net = underpassNet();
    const before = JSON.stringify(net.contentJSON());
    const r = planInterchange(networkBase(net), crossingAt(net), form, tier);
    if (!r.ok) throw new Error(r.errors.join('；'));
    // 紧凑档用极限值，必然带"低于一般值"
    expect(r.warnings.filter((w) => !(tier === 'compact' && w.includes('低于一般值')))).toEqual([]);
    const undo = new UndoStack(net);
    undo.execute('修立交', r.changeset);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    const ramps = r.changeset.segments.added.filter((s) => net.getCrossSection(s.crossSectionId)!.roadClass === 'ramp');
    const after = JSON.stringify(net.contentJSON());
    undo.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    undo.redo();
    expect(JSON.stringify(net.contentJSON())).toBe(after);
    return { net, r, ramps };
  }

  it('菱形：无警告，四条匝道都在地面落到被交路，撤销、重做完整往返', () => {
    const { net, ramps } = placeUnderpass('diamond', 'standard');
    expect(ramps.length).toBeGreaterThanOrEqual(8);
    // 匝道在被交路上的端点高程是地面
    const ends = ramps.flatMap((s) => [net.getNode(s.start)!, net.getNode(s.end)!]).filter((n) => Math.abs(n.position.x) < 1);
    expect(ends.length).toBe(4);
    for (const n of ends) expect(n.elevation).toBeCloseTo(0, 6);
  });

  it.each(['standard', 'compact'] as const)('部分苜蓿叶（%s）：两个对角象限各一条斜匝道出口、一条环形匝道入口，匝道都在地面', (tier) => {
    const { net, ramps } = placeUnderpass('parclo', tier);
    // 每个象限：斜匝道 + 环形匝道（各分成几段），匝道端点在敞开段或地面（离地深度不超过 3 m）
    expect(ramps.length).toBeGreaterThanOrEqual(8);
    for (const s of ramps) for (const id of [s.start, s.end]) {
      expect(net.getNode(id)!.elevation).toBeLessThanOrEqual(0.001);
      expect(net.getNode(id)!.elevation).toBeGreaterThanOrEqual(-3.001);
    }
    // 端部路口在被交路上（离交点 16 + 128 = 144 m，紧凑档 16 + 120 = 136 m），是地面
    const ty = tier === 'compact' ? 136 : 144;
    for (const y of [ty, -ty]) {
      const id = net.nodeIds().find((n) => Math.abs(net.getNode(n)!.position.x) < 1 && Math.abs(net.getNode(n)!.position.y - y) < 1);
      expect(id).toBeDefined();
      expect(net.getNode(id!)!.elevation).toBeCloseTo(0, 6);
    }
  });

  it('单点菱形：无警告，单行路在地面（主线隧道顶上），四条匝道在敞开段或地面分合流', () => {
    const { net, ramps } = placeUnderpass('spui', 'standard');
    expect(ramps.length).toBeGreaterThanOrEqual(8);
    const centerNode = net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x, net.getNode(id)!.position.y) < 1)!;
    expect(net.getNode(centerNode)!.elevation).toBeCloseTo(0, 6);
    // 匝道在主线上的分合流点离地深度不超过 3 m
    for (const s of ramps) for (const id of [s.start, s.end]) expect(net.getNode(id)!.elevation).toBeGreaterThanOrEqual(-3.001);
  });

  it('紧凑苜蓿叶：报还不支持主线下穿', () => {
    const net = underpassNet();
    const base = networkBase(net);
    const c = crossingAt(net);
    expect(crossingProblem(base, c, 'cloverleaf')).toMatch(/还不支持主线下穿/);
    for (const form of ['diamond', 'spui', 'parclo'] as const) expect(crossingProblem(base, c, form)).toBeNull();
  });

  it('单点菱形：主线在交点两侧单行路范围内是敞开段时不放', () => {
    // 主线在交点处低 5.5 m（净空够），但只在交点前后 30 m 内平，到 ±120 m 处深度不到暗埋段的 4.7 m
    const net = new RoadNetwork();
    const a = addDualRoad(net, v(-2000, 0), v(-200, 0));
    const b = addDualRoad(net, v(-200, 0), v(-30, 0), { z0: 0, z1: -5.5, from: a.endPair });
    const c = addDualRoad(net, v(-30, 0), v(30, 0), { z0: -5.5, from: b.endPair });
    const d = addDualRoad(net, v(30, 0), v(200, 0), { z0: -5.5, z1: 0, from: c.endPair });
    addDualRoad(net, v(200, 0), v(2000, 0), { from: d.endPair });
    addRoad(net, v(0, -800), v(0, 800), { cs: 'arterial-3board-6-barrier' });
    const cr = crossingAt(net);
    expect(cr.mainBelow).toBe(true);
    expect(crossingProblem(networkBase(net), cr, 'spui')).toMatch(/暗埋段/);
  });

  it('被交路不在地面上（在高架上）：不放', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(-2000, 0), v(2000, 0), { z0: 0 });
    addRoad(net, v(0, -800), v(0, -300), { z0: 0, z1: 9 });
    addRoad(net, v(0, -300), v(0, 800), { z0: 9 });
    const c = findCrossing(networkBase(net), v(5, 5));
    if (c === null || typeof c === 'string') throw new Error(`没有立体交叉：${c}`);
    expect(c.mainBelow).toBe(true);
    expect(crossingProblem(networkBase(net), c, 'diamond')).toMatch(/被交路要在地面上/);
  });
});

/** 坡地场景：被交路沿 x 贴地，双幅主线沿 y 比地面高 9 m。 */
function slopeScene(ground: Ground): RoadNetwork {
  const net = new RoadNetwork(ground);
  addRoad(net, v(-500, 0), v(500, 0), { cs: 'arterial-3board-6', z0: ground.heightAt(-500, 0), z1: ground.heightAt(500, 0), profile: 'terrain' });
  addDualRoad(net, v(0, -500), v(0, 500), { z0: ground.heightAt(0, -500) + 9, z1: ground.heightAt(0, 500) + 9 });
  return net;
}

/** 新加的路段里某类路离地最低多少米（只看中心线）。 */
function minAboveGround(net: RoadNetwork, ground: Ground, before: ReadonlySet<number>, roadClass: string): number {
  const geo = new GeometryCache(net);
  let low = Infinity;
  for (const id of net.segmentIds()) {
    if (before.has(id)) continue;
    const seg = net.getSegment(id)!;
    if (net.getCrossSection(seg.crossSectionId)!.roadClass !== roadClass) continue;
    for (const p of geo.getSegment(id)!.centerline.points) low = Math.min(low, p.z - ground.heightAt(p.x, p.y));
  }
  return low;
}

describe('立交模板：坡地和起伏地形', () => {
  it('缓坡（沿主线 2%）：菱形建成，匝道不钻进地形', () => {
    const ground = tiltedGround(0, 0, 0.02);
    const net = slopeScene(ground);
    const before = new Set(net.segmentIds());
    const r = planInterchange(networkBase(net), crossingAt(net), 'diamond', 'standard');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(minAboveGround(net, ground, before, 'ramp')).toBeGreaterThan(-1);
  });

  it('缓坡上的单点菱形：单行路贴地，整座立交建成', () => {
    const ground = tiltedGround(0, 0, 0.02);
    const net = slopeScene(ground);
    const before = new Set(net.segmentIds());
    const r = planInterchange(networkBase(net), crossingAt(net), 'spui', 'standard');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const local = net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => !before.has(s.id) && net.getCrossSection(s.crossSectionId)!.roadClass === 'local');
    expect(local.length).toBeGreaterThan(0);
    expect(local.some((s) => s.profile === 'terrain')).toBe(true);
    expect(minAboveGround(net, ground, before, 'ramp')).toBeGreaterThan(-1);
  });

  it('起伏地形：能建的整座匝道不埋进地形，不能建的写明地形原因', () => {
    const ground = hillyGround(6, 500);
    for (const form of ['diamond', 'spui', 'parclo'] as const) {
      const net = slopeScene(ground);
      const before = new Set(net.segmentIds());
      const r = planInterchange(networkBase(net), crossingAt(net), form, 'standard');
      if (!r.ok) {
        expect(r.errors.join('')).toMatch(/地形起伏|钻进地下/);
        continue;
      }
      net.applyChangeset(r.changeset, 'forward');
      expect(minAboveGround(net, ground, before, 'ramp')).toBeGreaterThan(-1);
    }
  });
});
