import { distanceToPolygonBoundary, pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { RoadClass } from '../network/types';
import { defaultLayout } from './layouts';
import { intensitySpec } from './landUse';
import type { LandUse, Layout, Parcel, ParcelMarker } from './types';

// 体块建筑的排法（docs/design/zoning.md"指标和建筑"）：按地块指标和排法一次生成楼栋、内部路、中心花园和配套。
// 纯几何，只依赖地块、标记点和门的位置；地面高度由画面层取。地块内部只画不模拟。
// 在地块自己的坐标系里排（x 轴取最接近东西向的长边方向，行列式的楼就是东西向的条），排完转回世界坐标。

export type BuildingKind = 'residential' | 'commercial' | 'office' | 'industrial' | 'service';

/** 配套设施的种类（GB 50180-2018 第 5 章、附录 C 的配套类别，规模是暂定值）。 */
export type ServiceKind = 'community' | 'kindergarten';

export interface MassBuilding {
  readonly center: Vec2;
  /** 楼的长边方向（弧度，core 坐标）。 */
  readonly angle: number;
  /** 沿 angle 方向的长度和垂直方向的进深（米）。 */
  readonly width: number;
  readonly depth: number;
  readonly floors: number;
  /** 楼高（米）：层数乘层高。 */
  readonly height: number;
  readonly kind: BuildingKind;
  readonly service?: ServiceKind;
  /** 临次干路、支路的楼，底层是商店（标记点开了沿街底商）。 */
  readonly shop?: boolean;
}

export interface MassRoad {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly width: number;
  /** 环路的一段：两端画圆头，拐角衔接。 */
  readonly ring?: boolean;
}

export interface MassStats {
  /** 生成的地上建筑面积（米²）和目标（容积率 × 地块面积）。 */
  readonly floorArea: number;
  readonly targetArea: number;
  /** 实际容积率。 */
  readonly far: number;
  /** 建筑密度：楼栋占地 / 地块面积。 */
  readonly coverage: number;
  readonly maxHeight: number;
}

export interface Massing {
  readonly layout: Layout;
  readonly buildings: readonly MassBuilding[];
  /** 中心花园：围合式的内院、其他排法里空地最大处的一块。 */
  readonly gardens: readonly (readonly Vec2[])[];
  readonly roads: readonly MassRoad[];
  readonly stats: MassStats;
}

/** 排法用到的门：位置和从地块指向道路的单位向量，来自 DoorPlanner。 */
export interface MassDoor {
  readonly kind: 'vehicle' | 'pedestrian' | 'road';
  readonly point: Vec2;
  readonly outward: Vec2;
}

/** 临路边：地块的一段红线（或洞边）和所临道路的等级，由 DoorPlanner 按临路边给出。 */
export interface FrontageEdge {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly roadClass: RoadClass;
}

/** 高层民用建筑的判定高度（米）：住宅大于 27 m、其他民用建筑大于 24 m（GB 50016 第 5.1.1 条）。 */
function isHighRise(use: LandUse, height: number): boolean {
  return height > (use === 'residential' || use === 'mixed' ? 27 : 24);
}

/** 临路边的退让（米，暂定）：按道路等级和楼高（多层 / 高层）分档，取值在各地规划管理技术规定的常见范围内（主干路 10～15、次干路 8～10、支路 5，高层加大）。 */
const ROAD_SETBACK = {
  multi: { arterial: 10, collector: 8, local: 5 },
  high: { arterial: 15, collector: 10, local: 8 },
} as const;
type RoadBucket = keyof typeof ROAD_SETBACK.multi;

function roadBucket(cls: RoadClass): RoadBucket {
  if (cls === 'arterial' || cls === 'expressway' || cls === 'highway' || cls === 'ramp') return 'arterial';
  return cls;
}

/** 楼离临路边的退让（米）：道路等级和楼高分档。 */
function roadSetback(use: LandUse, cls: RoadClass, height: number): number {
  return ROAD_SETBACK[isHighRise(use, height) ? 'high' : 'multi'][roadBucket(cls)];
}

/** 楼离其他道路投影的退让（米）：给了临路道路等级就按该等级和楼高分档，没给取该楼高下最高一档（多层 10、高层 15）；绿地没有楼、开门避让取 5。 */
export function roadKeepOutMargin(use: LandUse, height: number, roadClass?: RoadClass): number {
  if (use === 'green') return 5;
  if (roadClass) return roadSetback(use, roadClass, height);
  return ROAD_SETBACK[isHighRise(use, height) ? 'high' : 'multi'].arterial;
}

interface UseParams {
  /** 层高（米）。 */
  readonly floorHeight: number;
  /** 条形楼进深。 */
  readonly depth: number;
  /** 条形楼最长（米）。 */
  readonly maxLength: number;
  /** 离不临路的边（切分线、洞边）的退让（米），没有临路边数据时也用这个。 */
  readonly setback: number;
  /** 点式楼的长和宽。 */
  readonly tower: readonly [number, number];
  /** 楼之间的间距 = max(最小间距, 间距系数 × 楼高)；住宅按日照间距，且不为凑容积率压到 1 倍楼高以下。 */
  readonly gapPerHeight: number;
  /** 住宅（含商住混合的住宅楼）：间距按日照系数且不封顶。 */
  readonly sunshine?: boolean;
  /** 工业楼的最小间距（米）；其他性质按 GB 50016 表 5.2.2 的高层 / 多层防火间距取值。 */
  readonly minGap?: number;
  readonly kind: BuildingKind;
}

const PARAMS: Readonly<Record<Exclude<LandUse, 'green'>, UseParams>> = {
  residential: { floorHeight: 3, depth: 13, maxLength: 60, setback: 6, tower: [30, 24], gapPerHeight: 1.1, sunshine: true, kind: 'residential' },
  mixed: { floorHeight: 3.3, depth: 14, maxLength: 60, setback: 6, tower: [32, 26], gapPerHeight: 1.1, sunshine: true, kind: 'residential' },
  commercial: { floorHeight: 4.5, depth: 24, maxLength: 80, setback: 5, tower: [36, 30], gapPerHeight: 0.4, kind: 'commercial' },
  office: { floorHeight: 4, depth: 28, maxLength: 70, setback: 5, tower: [40, 36], gapPerHeight: 0.4, kind: 'office' },
  industrial: { floorHeight: 6, depth: 30, maxLength: 90, setback: 5, tower: [60, 36], minGap: 12, gapPerHeight: 0.3, kind: 'industrial' },
  // 设施（学校、医院等）暂用办公体块，按设施种类区分外观以后再做
  public: { floorHeight: 4, depth: 20, maxLength: 60, setback: 8, tower: [36, 30], gapPerHeight: 0.4, kind: 'office' },
};

/** 办公点式楼的平面尺寸（米，暂定）：板楼沿地块长边，方塔和矩形塔用在较方整的地块。 */
const OFFICE_PLANS = {
  slab: [56, 20],
  block: [44, 30],
  tower: [34, 34],
} as const;
/** 地块长宽比达到这个值按板楼排；容积率达到低档以上用矩形塔、再高用方塔（暂定）。 */
const OFFICE_ELONGATED = 1.8;
const OFFICE_BLOCK_FAR = 2;
const OFFICE_TOWER_FAR = 3.5;
/** 点式楼之间的横向间距（米）：高层 13、多层 9（高层-高层、高层-多层取 GB 50016 表 5.2.2 防火间距；多层-多层暂取 9，偏严），工业不小于最小间距 12。 */
const TOWER_SIDE_GAP = { high: 13, multi: 9 } as const;

/** 临街楼：比最近一栋再远这么多（米）以内仍算同一排；最远离临街线这么多；短于这么长的临街线段不单独挑楼。 */
const SHOP_ROW = 12;
const SHOP_MAX_DIST = 45;
const SHOP_MIN_EDGE = 8;
/** 非住宅间距最大值：再高的楼也不把间距拉到这个以上（米）。 */
const MAX_GAP = 45;
/** 条形楼的最短长度、同一排相邻两栋的间距（米）。 */
const MIN_LENGTH = 14;
const SIDE_GAP = 8;
/** 间距收紧的倍数，从宽松到紧：容积率排不下时逐档收紧；住宅收紧到 1 倍楼高为止。 */
const GAP_SCALES = [1, 0.8, 0.65, 0.5, 0.4];
/** 围合式一个院落的外边长，从大到小试。 */
const COURT_SIZES = [156, 144, 132, 120, 108, 96, 84, 72, 64, 56, 48, 44];
/** 内部路宽度（米）。 */
const ROAD_WIDTH = 5;
/** 门的避让范围：楼不压在车库坡道、大门前（进深、宽度，米）。 */
const KEEP_OUT: Readonly<Record<MassDoor['kind'], readonly [number, number]>> = { vehicle: [16, 9], pedestrian: [6, 4], road: [12, 10] };
/** 居住和商住混合地块达到这些面积才配社区服务站、幼儿园（米²，暂定）。 */
const COMMUNITY_MIN_AREA = 10000;
const KINDERGARTEN_MIN_AREA = 30000;

interface Rect {
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly d: number;
}

interface Line {
  readonly a: Vec2;
  readonly b: Vec2;
}

/** 楼间距（米）：非住宅取 max(防火间距, 系数 × 楼高)，最大 45 m，按 scale 收紧但不小于防火间距；住宅按日照系数，不小于 1 倍楼高、不封顶。 */
function gapFor(use: LandUse, p: UseParams, height: number, scale: number): number {
  const high = isHighRise(use, height);
  const fireGap = p.minGap ?? (high ? 13 : 6);
  const base = p.sunshine ? Math.max(fireGap, p.gapPerHeight * height) : Math.min(MAX_GAP, Math.max(fireGap, p.gapPerHeight * height));
  const floor = p.sunshine ? Math.max(fireGap, height) : fireGap;
  return Math.max(floor, base * scale);
}

/**
 * shopEdges：临次干路、支路的红线线段，标记点开了沿街底商时由 DoorPlanner 给出；离它们最近的一排主楼标为临街楼（shop）。
 * keepOuts：地块里和附近不参与街坊围合的道路投影（`roadKeepOuts` 给出，凸多边形，世界坐标）；按该楼高下最高一档退让加宽后，
 * 楼栋、内部路、花园都不放进去。
 * frontage：临路边和所临道路等级（DoorPlanner 给出）；临路边的退让按道路等级和楼高分档，不临路的边用 PARAMS 的退让。
 */
export function planMassing(
  parcel: Parcel,
  marker: ParcelMarker,
  doors: readonly MassDoor[],
  shopEdges: readonly (readonly [Vec2, Vec2])[] = [],
  keepOuts: readonly (readonly Vec2[])[] = [],
  frontage: readonly FrontageEdge[] = [],
): Massing {
  const layout = marker.layout ?? defaultLayout(marker.use, marker.intensity);
  const targetArea = parcel.area * marker.far;
  if (marker.use === 'green' || targetArea <= 0) return empty(layout, targetArea);
  const p = PARAMS[marker.use];
  const frame = new Frame(parcel, marker, doors, p, keepOuts, frontage);
  const maxFloors = Math.max(1, Math.floor(marker.height / p.floorHeight));
  const coverageCap = intensitySpec(marker.use, marker.intensity).coverageMax * parcel.area;
  const need = targetArea / maxFloors;

  let result: Built | null = null;
  let floorsEach = maxFloors;
  for (const scale of GAP_SCALES) {
    let height = maxFloors * p.floorHeight;
    for (let iter = 0; iter < 4; iter++) {
      const gap = gapFor(marker.use, p, height, scale);
      frame.setHeight(height);
      const built = frame.build(layout, gap, need);
      prune(built, coverageCap, targetArea, frame);
      const main = frame.mainFootprint(built);
      floorsEach = main > 0 ? Math.max(0, targetArea - frame.serviceArea(built)) / main : maxFloors;
      result = built;
      height = Math.min(maxFloors, Math.max(1, Math.ceil(floorsEach - 1e-9))) * p.floorHeight;
    }
    if (floorsEach <= maxFloors) break;
  }
  const built = result!;
  if (built.rects.length === 0 && marker.use === 'public') {
    const height = maxFloors * p.floorHeight;
    frame.setHeight(height);
    frame.addFallback(built, coverageCap, height);
  }
  assignFloors(built, targetArea, maxFloors, marker, p);
  const placed = built.rects.map((r) => frame.toBuilding(r, p));
  const buildings = marker.shops ? markShopBuildings(placed, shopEdges) : placed;
  const floorArea = buildings.reduce((s, b) => s + b.width * b.depth * b.floors, 0);
  const footprint = buildings.reduce((s, b) => s + b.width * b.depth, 0);
  const roads = frame.roads(built);
  const gardens = frame.gardens(built);
  return {
    layout,
    buildings,
    gardens,
    roads,
    stats: { floorArea, targetArea, far: floorArea / parcel.area, coverage: footprint / parcel.area, maxHeight: buildings.reduce((m, b) => Math.max(m, b.height), 0) },
  };
}

/**
 * 每条够长的临街线段，把离它最近的一排主楼（非配套、非商业楼；角点距离不超过最近一栋再加 SHOP_ROW）标为临街楼，
 * 最多取 SHOP_MAX_DIST 以内：街坊转角的短弧段不单独挑楼。
 */
function markShopBuildings(buildings: readonly MassBuilding[], edges: readonly (readonly [Vec2, Vec2])[]): MassBuilding[] {
  const shop = new Set<number>();
  const dist = buildings.map((b) => (b.service || b.kind === 'commercial' ? [] : corners(b)));
  for (const [e0, e1] of edges) {
    if (Math.hypot(e1.x - e0.x, e1.y - e0.y) < SHOP_MIN_EDGE) continue;
    const d = dist.map((cs) => (cs.length === 0 ? Infinity : Math.min(...cs.map((q) => distanceToSegment(q, e0, e1)))));
    const nearest = Math.min(...d);
    d.forEach((x, i) => {
      if (x <= SHOP_MAX_DIST && x <= nearest + SHOP_ROW) shop.add(i);
    });
  }
  return buildings.map((b, i) => (shop.has(i) ? { ...b, shop: true } : b));
}

function corners(b: MassBuilding): Vec2[] {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([u, v]) => ({ x: b.center.x + (u * b.width * c) / 2 - (v * b.depth * s) / 2, y: b.center.y + (u * b.width * s) / 2 + (v * b.depth * c) / 2 }));
}

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

function empty(layout: Layout, targetArea: number): Massing {
  return { layout, buildings: [], gardens: [], roads: [], stats: { floorArea: 0, targetArea, far: 0, coverage: 0, maxHeight: 0 } };
}

/** 一次排的结果（本地坐标）：楼、院落花园、路中线。 */
interface Built {
  rects: PlacedRect[];
  courts: Rect[];
  lines: Line[];
}

interface PlacedRect extends Rect {
  kind: BuildingKind;
  service?: ServiceKind;
  floors: number;
}

/** 楼占地超过密度上限时、或平均层数不到一层时去掉最小的几栋。 */
function prune(built: Built, coverageCap: number, targetArea: number, frame: Frame): void {
  const small = (): number => {
    let k = -1;
    built.rects.forEach((r, i) => {
      if (r.service) return;
      if (k < 0 || r.w * r.d < built.rects[k]!.w * built.rects[k]!.d) k = i;
    });
    return k;
  };
  const mainCount = () => built.rects.filter((r) => !r.service).length;
  const footprint = () => built.rects.reduce((s, r) => s + r.w * r.d, 0);
  while (footprint() > coverageCap && mainCount() > 1) built.rects.splice(small(), 1);
  while (mainCount() > 1 && targetArea - frame.serviceArea(built) < frame.mainFootprint(built)) built.rects.splice(small(), 1);
}

/** 主楼层数：总面积减去配套后，平均分到各栋，余数让部分楼多一层；配套固定层数。 */
function assignFloors(built: Built, targetArea: number, maxFloors: number, marker: ParcelMarker, p: UseParams): void {
  for (const r of built.rects) if (r.service) r.floors = Math.min(r.service === 'kindergarten' ? 3 : 2, maxFloors);
  const main = built.rects.filter((r) => !r.service);
  const serviceArea = built.rects.reduce((s, r) => (r.service ? s + r.w * r.d * r.floors : s), 0);
  const area = Math.max(0, targetArea - serviceArea);
  const fp = main.reduce((s, r) => s + r.w * r.d, 0);
  if (fp <= 0) return;
  const base = Math.min(maxFloors, Math.max(1, Math.floor(area / fp)));
  for (const r of main) r.floors = base;
  let rest = area - base * fp;
  // 用固定的散列顺序让加层的楼错开，高低有变化
  const order = main.map((r, i) => ({ r, k: Math.imul(i + 1, 2654435761) >>> 0 })).sort((a, b) => a.k - b.k);
  for (const { r } of order) {
    if (base >= maxFloors || rest < (r.w * r.d) / 2) continue;
    r.floors += 1;
    rest -= r.w * r.d;
  }
  // 商住混合：按商业占比挑出商业楼，其余是住宅
  if (marker.use === 'mixed') {
    const total = main.reduce((s, r) => s + r.w * r.d * r.floors, 0);
    const want = total * (marker.commercialShare ?? 0);
    let got = 0;
    for (const { r } of order) {
      const a = r.w * r.d * r.floors;
      if (got + a / 2 <= want) {
        r.kind = 'commercial';
        got += a;
      }
    }
  } else {
    for (const r of main) r.kind = p.kind;
  }
}

/**
 * 禁排区在本地坐标里的栅格：格子边长 1 m（地块特别大时放大到网格不超过约 1024 格宽），
 * 格子中心离任一块投影不超过退让加半条对角线就标为挡住（多算这半条对角线，保证格子被找到时不漏真实禁排区），
 * 再用二维前缀和做 O(1) 的矩形查询。
 */
class RoadKeepOutMask {
  private readonly ox: number;
  private readonly oy: number;
  private readonly cell: number;
  private readonly w: number;
  private readonly h: number;
  private readonly cells: Uint8Array;
  private readonly sum: Int32Array;

  constructor(polys: readonly (readonly Vec2[])[], minX: number, minY: number, maxX: number, maxY: number, margin: number) {
    this.cell = Math.max(1, Math.ceil(Math.max(maxX - minX, maxY - minY) / 1024));
    const pad = margin + 2 * this.cell;
    this.ox = minX - pad;
    this.oy = minY - pad;
    this.w = Math.ceil((maxX - minX + 2 * pad) / this.cell);
    this.h = Math.ceil((maxY - minY + 2 * pad) / this.cell);
    this.cells = new Uint8Array(this.w * this.h);
    const d = margin + this.cell * Math.SQRT1_2;
    for (const poly of polys) {
      let px0 = Infinity;
      let py0 = Infinity;
      let px1 = -Infinity;
      let py1 = -Infinity;
      for (const p of poly) {
        if (p.x < px0) px0 = p.x;
        if (p.x > px1) px1 = p.x;
        if (p.y < py0) py0 = p.y;
        if (p.y > py1) py1 = p.y;
      }
      const i0 = Math.max(0, Math.floor((px0 - d - this.ox) / this.cell));
      const i1 = Math.min(this.w - 1, Math.floor((px1 + d - this.ox) / this.cell));
      const j0 = Math.max(0, Math.floor((py0 - d - this.oy) / this.cell));
      const j1 = Math.min(this.h - 1, Math.floor((py1 + d - this.oy) / this.cell));
      for (let j = j0; j <= j1; j++) {
        const cy = this.oy + (j + 0.5) * this.cell;
        for (let i = i0; i <= i1; i++) {
          const c = { x: this.ox + (i + 0.5) * this.cell, y: cy };
          if (pointInPolygon(c, poly) || distanceToPolygonBoundary(c, poly) <= d) this.cells[j * this.w + i] = 1;
        }
      }
    }
    const W = this.w + 1;
    this.sum = new Int32Array((this.h + 1) * W);
    for (let j = 0; j < this.h; j++) {
      let row = 0;
      for (let i = 0; i < this.w; i++) {
        row += this.cells[j * this.w + i]!;
        this.sum[(j + 1) * W + i + 1] = this.sum[j * W + i + 1]! + row;
      }
    }
  }

  /** 矩形 [x0, x1] × [y0, y1] 占到的格子里没有禁排区。 */
  rectClear(x0: number, y0: number, x1: number, y1: number): boolean {
    const i0 = Math.max(0, Math.floor((x0 - this.ox) / this.cell));
    const i1 = Math.min(this.w - 1, Math.ceil((x1 - this.ox) / this.cell) - 1);
    const j0 = Math.max(0, Math.floor((y0 - this.oy) / this.cell));
    const j1 = Math.min(this.h - 1, Math.ceil((y1 - this.oy) / this.cell) - 1);
    if (i0 > i1 || j0 > j1) return true;
    const W = this.w + 1;
    const s = this.sum[(j1 + 1) * W + i1 + 1]! - this.sum[j0 * W + i1 + 1]! - this.sum[(j1 + 1) * W + i0]! + this.sum[j0 * W + i0]!;
    return s === 0;
  }

  pointBlocked(q: Vec2): boolean {
    const i = Math.floor((q.x - this.ox) / this.cell);
    const j = Math.floor((q.y - this.oy) / this.cell);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return false;
    return this.cells[j * this.w + i] === 1;
  }

  /** 以 q 为中心、边长 2s 的正方形全空时 s 最大能多大（上限 max），用来给圆形花园找空地。 */
  clearHalf(q: Vec2, max: number): number {
    if (this.pointBlocked(q)) return 0;
    let lo = 0;
    let hi = max;
    for (let k = 0; k < 7; k++) {
      const mid = (lo + hi) / 2;
      if (this.rectClear(q.x - mid, q.y - mid, q.x + mid, q.y + mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  }
}

/** 地块的本地坐标系和排法用到的检查。 */
class Frame {
  private readonly angle: number;
  private readonly origin: Vec2;
  private readonly outer: Vec2[];
  private readonly holes: Vec2[][];
  private readonly rings: Vec2[][];
  private readonly minX: number;
  private readonly maxX: number;
  private readonly minY: number;
  private readonly maxY: number;
  private readonly keepOuts: Vec2[][];
  private readonly roadMask: RoadKeepOutMask | null;
  private readonly doorsLocal: { kind: MassDoor['kind']; p: Vec2; out: Vec2 }[];
  private readonly use: LandUse;
  private readonly far: number;
  private readonly frontageLocal: FrontageEdge[];
  private readonly ringClasses: (RoadClass | null)[][];
  private ringMargins: number[][] = [];
  private west = 0;
  private east = 0;
  private south = 0;
  private north = 0;
  private currentHeight = 0;

  constructor(
    private readonly parcel: Parcel,
    marker: ParcelMarker,
    doors: readonly MassDoor[],
    private readonly params: UseParams,
    roadKeepOuts: readonly (readonly Vec2[])[],
    frontage: readonly FrontageEdge[],
  ) {
    this.use = marker.use;
    this.far = marker.far;
    this.angle = mainAngle(parcel.polygon);
    this.origin = { x: parcel.point.x, y: parcel.point.y };
    this.outer = parcel.polygon.map((q) => this.toLocal(q));
    this.holes = parcel.holes.map((h) => h.map((q) => this.toLocal(q)));
    this.rings = [this.outer, ...this.holes];
    this.minX = Math.min(...this.outer.map((q) => q.x));
    this.maxX = Math.max(...this.outer.map((q) => q.x));
    this.minY = Math.min(...this.outer.map((q) => q.y));
    this.maxY = Math.max(...this.outer.map((q) => q.y));
    this.doorsLocal = doors.map((d) => ({ kind: d.kind, p: this.toLocal(d.point), out: this.vecToLocal(d.outward) }));
    this.frontageLocal = frontage.map((f) => ({ a: this.toLocal(f.a), b: this.toLocal(f.b), roadClass: f.roadClass }));
    this.ringClasses = this.rings.map((ring) =>
      ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return this.frontageLocal.find((f) => distanceToSegment(mid, f.a, f.b) <= 0.05)?.roadClass ?? null;
      }),
    );
    this.keepOuts = doors.map((d) => {
      const [depth, width] = KEEP_OUT[d.kind];
      const o = this.vecToLocal(d.outward);
      const a = this.toLocal(d.point);
      const nx = -o.y;
      const ny = o.x;
      const h = width / 2;
      // 从红线向地块里延伸 depth，向外多留 1 m
      const back = { x: a.x - o.x * depth, y: a.y - o.y * depth };
      const front = { x: a.x + o.x, y: a.y + o.y };
      return [
        { x: front.x + nx * h, y: front.y + ny * h },
        { x: back.x + nx * h, y: back.y + ny * h },
        { x: back.x - nx * h, y: back.y - ny * h },
        { x: front.x - nx * h, y: front.y - ny * h },
      ];
    });
    const localRoads = roadKeepOuts.map((poly) => poly.map((q) => this.toLocal(q)));
    const margin = frontage.length > 0 ? Math.max(...frontage.map((f) => roadKeepOutMargin(this.use, marker.height, f.roadClass))) : roadKeepOutMargin(this.use, marker.height);
    this.roadMask = localRoads.length > 0 ? new RoadKeepOutMask(localRoads, this.minX, this.minY, this.maxX, this.maxY, margin) : null;
    this.setHeight(marker.height);
  }

  /** 按这一轮排法用的楼高更新各条边的退让和四向的边界退让。 */
  setHeight(height: number): void {
    this.currentHeight = height;
    this.ringMargins = this.ringClasses.map((classes) => classes.map((cls) => (cls ? roadSetback(this.use, cls, height) : this.params.setback)));
    const base = this.params.setback;
    let west = 0;
    let east = 0;
    let south = 0;
    let north = 0;
    const ring = this.outer;
    const margins = this.ringMargins[0]!;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const m = margins[i]!;
      if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
        if (a.y <= this.minY + 0.1 || b.y <= this.minY + 0.1) south = Math.max(south, m);
        if (a.y >= this.maxY - 0.1 || b.y >= this.maxY - 0.1) north = Math.max(north, m);
      } else {
        if (a.x <= this.minX + 0.1 || b.x <= this.minX + 0.1) west = Math.max(west, m);
        if (a.x >= this.maxX - 0.1 || b.x >= this.maxX - 0.1) east = Math.max(east, m);
      }
    }
    this.west = west || base;
    this.east = east || base;
    this.south = south || base;
    this.north = north || base;
  }

  private toLocal(q: Vec2): Vec2 {
    return this.vecToLocal({ x: q.x - this.origin.x, y: q.y - this.origin.y });
  }

  private vecToLocal(v: Vec2): Vec2 {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c };
  }

  private toWorld(q: Vec2): Vec2 {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    return { x: this.origin.x + q.x * c - q.y * s, y: this.origin.y + q.x * s + q.y * c };
  }

  private inside(q: Vec2): boolean {
    return pointInPolygon(q, this.outer) && !this.holes.some((h) => pointInPolygon(q, h));
  }

  /** 楼整个在地块里、离每条边的距离不小于那条边的退让，没压在门前、不在道路禁排区里。 */
  private fits(r: Rect): boolean {
    if (!this.inside({ x: r.cx, y: r.cy })) return false;
    const x0 = r.cx - r.w / 2;
    const x1 = r.cx + r.w / 2;
    const y0 = r.cy - r.d / 2;
    const y1 = r.cy + r.d / 2;
    for (let k = 0; k < this.rings.length; k++) {
      const ring = this.rings[k]!;
      const margins = this.ringMargins[k]!;
      for (let i = 0; i < ring.length; i++) {
        if (segmentRectDistance(ring[i]!, ring[(i + 1) % ring.length]!, x0, y0, x1, y1) < margins[i]! - 1e-6) return false;
      }
    }
    const poly = rectPolygon(r);
    for (const k of this.keepOuts) if (polygonsCross(poly, k)) return false;
    if (this.roadMask && !this.roadMask.rectClear(x0, y0, x1, y1)) return false;
    return true;
  }

  /** 内部路在这一段（宽 width）上的占地不在禁排区里。 */
  private roadClear(q: Vec2, width: number): boolean {
    if (!this.roadMask) return true;
    const h = width / 2;
    return this.roadMask.rectClear(q.x - h, q.y - h, q.x + h, q.y + h);
  }

  /** 沿 x 方向把一条 w 长的楼两头各缩 0～12 m 找能放下的；放不下为 null。 */
  private fitTrim(r: Rect, minW: number): Rect | null {
    for (const t of [0, 3, 6, 9, 12]) {
      for (const side of [0, 1, 2]) {
        const left = side === 1 ? 0 : t;
        const right = side === 0 ? 0 : t;
        if (side === 2 && t === 0) continue;
        const w = r.w - left - right;
        if (w < minW) continue;
        const c: Rect = { cx: r.cx - r.w / 2 + left + w / 2, cy: r.cy, w, d: r.d };
        if (this.fits(c)) return c;
      }
    }
    return null;
  }

  /** 水平线 y 上在地块里的 x 区间（含洞）。 */
  private intervalsAt(y: number): [number, number][] {
    const xs: number[] = [];
    for (const ring of this.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((p, q) => p - q);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i]!, xs[i + 1]!]);
    return out;
  }

  /** 一条带 [y, y+d] 上整条都在地块里的 x 区间：上、中、下三条扫描线的交集。 */
  private bandIntervals(y: number, d: number): [number, number][] {
    let cur = this.intervalsAt(y + 0.3);
    for (const yy of [y + d / 2, y + d - 0.3]) {
      const next = this.intervalsAt(yy);
      const merged: [number, number][] = [];
      for (const a of cur) for (const b of next) if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 0) merged.push([Math.max(a[0], b[0]), Math.min(a[1], b[1])]);
      cur = merged;
    }
    return cur;
  }

  build(layout: Layout, gap: number, needFootprint: number): Built {
    const out: Built = layout === 'courtyard' ? this.courtyard(gap, needFootprint) : layout === 'points' ? this.points(gap) : this.rows(gap);
    this.addService(out);
    return out;
  }

  /** 行列式：一排排东西向的条形楼，排间距 gap。 */
  private rows(gap: number): Built {
    const { depth, maxLength } = this.params;
    const out: Built = { rects: [], courts: [], lines: [] };
    const y0 = this.minY + this.south;
    const span = this.maxY - this.north - y0;
    const count = Math.floor((span + gap) / (depth + gap));
    if (count < 1) return out;
    const slack = span - (count * depth + (count - 1) * gap);
    let y = y0 + slack / 2;
    for (let k = 0; k < count; k++) {
      for (const [x0, x1] of this.bandIntervals(y, depth)) {
        const left = x0 + this.west;
        const length = x1 - this.east - left;
        if (length < MIN_LENGTH) continue;
        const n = Math.max(1, Math.ceil((length + SIDE_GAP) / (maxLength + SIDE_GAP)));
        const piece = (length - (n - 1) * SIDE_GAP) / n;
        if (piece < MIN_LENGTH) continue;
        for (let i = 0; i < n; i++) {
          const r = this.fitTrim({ cx: left + i * (piece + SIDE_GAP) + piece / 2, cy: y + depth / 2, w: piece, d: depth }, MIN_LENGTH);
          if (r) out.rects.push(this.placed(r));
        }
      }
      if (k + 1 < count) {
        const ly = y + depth + gap / 2;
        out.lines.push({ a: { x: this.minX, y: ly }, b: { x: this.maxX, y: ly } });
      }
      y += depth + gap;
    }
    return out;
  }

  /** 点式：塔楼错行排开，行距 gap；办公按地块形状和容积率挑板楼、矩形塔或方塔。 */
  private points(gap: number): Built {
    const aspect = (this.maxX - this.minX) / Math.max(this.maxY - this.minY, 1);
    const [tw, td] = this.use === 'office' ? officePlan(this.far, aspect) : this.params.tower;
    const out: Built = { rects: [], courts: [], lines: [] };
    const sideGap = Math.max(this.params.minGap ?? 0, TOWER_SIDE_GAP[isHighRise(this.use, this.currentHeight) ? 'high' : 'multi']);
    const y0 = this.minY + this.south;
    const span = this.maxY - this.north - y0;
    const count = Math.floor((span + gap) / (td + gap));
    if (count < 1) return out;
    const slack = span - (count * td + (count - 1) * gap);
    let y = y0 + slack / 2;
    for (let k = 0; k < count; k++) {
      const shift = k % 2 === 1 ? (tw + sideGap) / 2 : 0;
      for (let x = this.minX + this.west + tw / 2 + shift; x + tw / 2 <= this.maxX - this.east; x += tw + sideGap) {
        const r: Rect = { cx: x, cy: y + td / 2, w: tw, d: td };
        if (this.fits(r)) out.rects.push(this.placed(r));
      }
      if (k + 1 < count) {
        const ly = y + td + gap / 2;
        out.lines.push({ a: { x: this.minX, y: ly }, b: { x: this.maxX, y: ly } });
      }
      y += td + gap;
    }
    return out;
  }

  /** 围合式：每个院落四条楼围出内院，院落之间隔 gap。外边长从大到小试，取第一个占地够用的。 */
  private courtyard(gap: number, needFootprint: number): Built {
    let best: Built | null = null;
    let bestFootprint = -1;
    for (const size of COURT_SIZES) {
      const inner = size - 2 * this.params.depth;
      if (inner < 12 || inner < gap - 1e-6) continue;
      const built = this.courtyardOf(size, gap);
      const fp = built.rects.reduce((s, r) => s + r.w * r.d, 0);
      if (fp > bestFootprint) {
        best = built;
        bestFootprint = fp;
      }
      if (fp >= needFootprint * 1.05) return built;
    }
    if (best && bestFootprint > 0) return best;
    // 退线加大后小地块围不出一圈院落，退回行列式，至少能摆下一两排楼
    const rows = this.rows(gap);
    return rows.rects.length > 0 ? rows : { rects: [], courts: [], lines: [] };
  }

  private courtyardOf(size: number, gap: number): Built {
    const { depth } = this.params;
    const out: Built = { rects: [], courts: [], lines: [] };
    const spanX = this.maxX - this.east - (this.minX + this.west);
    const spanY = this.maxY - this.north - (this.minY + this.south);
    const nx = Math.floor((spanX + gap) / (size + gap));
    const ny = Math.floor((spanY + gap) / (size + gap));
    if (nx < 1 || ny < 1) return out;
    const x0 = this.minX + this.west + (spanX - (nx * size + (nx - 1) * gap)) / 2;
    const y0 = this.minY + this.south + (spanY - (ny * size + (ny - 1) * gap)) / 2;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const x = x0 + i * (size + gap);
        const y = y0 + j * (size + gap);
        const inner = size - 2 * depth;
        const strips: Rect[] = [
          { cx: x + size / 2, cy: y + depth / 2, w: size, d: depth },
          { cx: x + size / 2, cy: y + size - depth / 2, w: size, d: depth },
          { cx: x + depth / 2, cy: y + size / 2, w: depth, d: inner },
          { cx: x + size - depth / 2, cy: y + size / 2, w: depth, d: inner },
        ];
        const ok = strips.filter((s) => this.fits(s));
        if (ok.length < 2) continue;
        for (const s of ok) out.rects.push(this.placed(s));
        if (ok.length >= 3) out.courts.push({ cx: x + size / 2, cy: y + size / 2, w: inner, d: inner });
      }
    }
    for (let i = 0; i + 1 < nx; i++) {
      const lx = x0 + (i + 1) * size + i * gap + gap / 2;
      out.lines.push({ a: { x: lx, y: this.minY }, b: { x: lx, y: this.maxY } });
    }
    for (let j = 0; j + 1 < ny; j++) {
      const ly = y0 + (j + 1) * size + j * gap + gap / 2;
      out.lines.push({ a: { x: this.minX, y: ly }, b: { x: this.maxX, y: ly } });
    }
    return out;
  }

  /** 设施地块排不下常规楼栋时，把楼缩小到能放下（不超过点式楼尺寸和密度上限），按面积从大到小找位置。 */
  addFallback(out: Built, coverageCap: number, height: number): void {
    this.setHeight(height);
    const availW = this.maxX - this.east - (this.minX + this.west);
    const availD = this.maxY - this.north - (this.minY + this.south);
    const [baseW, baseD] = this.params.tower;
    const maxW = Math.min(baseW, availW);
    const maxD = Math.min(baseD, availD);
    if (maxW < 4 || maxD < 4) return;
    const maxArea = Math.max(0, coverageCap * 0.98);
    const factors = [1, 0.88, 0.76, 0.64, 0.52, 0.42, 0.34, 0.27, 0.2];
    const sizes: { w: number; d: number }[] = [];
    const sideMax = Math.min(baseW, baseD, availW, availD);
    if (sideMax >= 4) {
      for (const f of factors) {
        const s = sideMax * f;
        if (s * s <= maxArea + 1e-6) sizes.push({ w: s, d: s });
      }
    }
    for (const fw of factors) {
      for (const fd of factors) {
        for (const [w, d] of [[maxW * fw, maxD * fd], [maxD * fd, maxW * fw]] as const) {
          if (w < 4 || d < 4 || w > availW + 1e-6 || d > availD + 1e-6 || w * d > maxArea + 1e-6) continue;
          sizes.push({ w, d });
        }
      }
    }
    sizes.sort((a, b) => b.w * b.d - a.w * a.d || b.w - a.w || b.d - a.d);
    const step = Math.max(1, Math.min(availW, availD) / 20);
    const xs = positions(this.minX + this.west, this.maxX - this.east, step);
    const ys = positions(this.minY + this.south, this.maxY - this.north, step);
    let lastKey = '';
    for (const { w, d } of sizes) {
      const key = `${Math.round(w * 100)}x${Math.round(d * 100)}`;
      if (key === lastKey) continue;
      lastKey = key;
      for (const cy of ys) {
        for (const cx of xs) {
          const r: Rect = { cx, cy, w, d };
          if (this.fits(r)) {
            out.rects.push(this.placed(r));
            return;
          }
        }
      }
    }
  }

  private placed(r: Rect): PlacedRect {
    return { ...r, kind: this.params.kind, floors: 1 };
  }

  /** 居住和商住混合地块配社区服务站、幼儿园：把离人行门（没有就车行门）最近的几栋换成小楼。 */
  private addService(out: Built): void {
    const use = this.params.kind === 'residential';
    if (!use) return;
    const area = this.parcel.area;
    const wants: ServiceKind[] = [];
    if (area >= COMMUNITY_MIN_AREA) wants.push('community');
    if (area >= KINDERGARTEN_MIN_AREA) wants.push('kindergarten');
    const anchors = this.doorsLocal.filter((d) => d.kind === 'pedestrian');
    const from = anchors.length > 0 ? anchors : this.doorsLocal;
    const near = (r: Rect) => (from.length === 0 ? 0 : Math.min(...from.map((d) => Math.hypot(d.p.x - r.cx, d.p.y - r.cy))));
    for (const kind of wants) {
      if (out.rects.filter((r) => !r.service).length < 3 + wants.length) return;
      const cands = out.rects.filter((r) => !r.service);
      cands.sort((a, b) => near(a) - near(b));
      const r = cands[0]!;
      const size = kind === 'kindergarten' ? [36, 16] : [24, 12];
      const w = Math.min(r.w, size[0]!);
      const d = Math.min(r.d, size[1]!);
      const i = out.rects.indexOf(r);
      out.rects[i] = { cx: r.cx, cy: r.cy, w, d, kind: 'residential', service: kind, floors: 1 };
    }
  }

  mainFootprint(built: Built): number {
    return built.rects.reduce((s, r) => (r.service ? s : s + r.w * r.d), 0);
  }

  /** 配套设施的建筑面积（固定层数）。 */
  serviceArea(built: Built): number {
    return built.rects.reduce((s, r) => (r.service ? s + r.w * r.d * (r.service === 'kindergarten' ? 3 : 2) : s), 0);
  }

  toBuilding(r: PlacedRect, p: UseParams): MassBuilding {
    const floorHeight = r.service ? 3.6 : p.floorHeight;
    return {
      center: this.toWorld({ x: r.cx, y: r.cy }),
      angle: this.angle,
      width: r.w,
      depth: r.d,
      floors: r.floors,
      height: r.floors * floorHeight,
      kind: r.kind,
      ...(r.service ? { service: r.service } : {}),
    };
  }

  /** 内部路：沿红线内 setback/2 的一圈环路、楼排之间的路（去掉压在楼上和出了地块的部分）、门到环路的短连接；禁排区里不放。 */
  roads(built: Built): MassRoad[] {
    const out: MassRoad[] = [];
    const inset = this.params.setback / 2;
    // 街坊转角是圆弧，顶点很密；环路只留间距 8 m 以上的顶点
    const ring = thin(offsetRing(this.parcel.polygon, inset), 8);
    for (let i = 0; i < ring.length; i++) this.pushRingRoad(out, ring[i]!, ring[(i + 1) % ring.length]!, ROAD_WIDTH - 1);
    const boxes = built.rects.map((r) => ({ cx: r.cx, cy: r.cy, w: r.w + 2, d: r.d + 2 }));
    const free = (q: Vec2): boolean => {
      if (!this.inside(q)) return false;
      if (this.rings.some((r) => distanceToPolygonBoundary(q, r) < inset - 0.5)) return false;
      if (boxes.some((b) => Math.abs(q.x - b.cx) < b.w / 2 && Math.abs(q.y - b.cy) < b.d / 2)) return false;
      return this.roadClear(q, ROAD_WIDTH);
    };
    for (const line of built.lines) {
      const len = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y);
      const n = Math.max(1, Math.ceil(len / 2));
      let start: Vec2 | null = null;
      let prev: Vec2 | null = null;
      for (let i = 0; i <= n; i++) {
        const q = { x: line.a.x + ((line.b.x - line.a.x) * i) / n, y: line.a.y + ((line.b.y - line.a.y) * i) / n };
        if (free(q)) {
          start ??= q;
          prev = q;
        } else if (start && prev) {
          if (Math.hypot(prev.x - start.x, prev.y - start.y) >= 6) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width: ROAD_WIDTH });
          start = null;
          prev = null;
        }
      }
      if (start && prev && Math.hypot(prev.x - start.x, prev.y - start.y) >= 6) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width: ROAD_WIDTH });
    }
    // 门到环路：车行门、人行门各一段；断头路成的门本身是路，不画
    for (const d of this.doorsLocal) {
      if (d.kind === 'road') continue;
      const width = d.kind === 'vehicle' ? ROAD_WIDTH : 3;
      const b = { x: d.p.x - d.out.x * (inset + 0.5), y: d.p.y - d.out.y * (inset + 0.5) };
      this.pushRoadRun(out, d.p, b, width);
    }
    return out;
  }

  /** 环路的一段：整段都在禁排区外时原样保留（两端圆头衔接），部分在禁排区里时只留外面的几段。 */
  private pushRingRoad(out: MassRoad[], a: Vec2, b: Vec2, width: number): void {
    if (!this.roadMask) {
      out.push({ a: this.toWorld(a), b: this.toWorld(b), width, ring: true });
      return;
    }
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / 2));
    let allClear = true;
    let start: Vec2 | null = null;
    let prev: Vec2 | null = null;
    for (let i = 0; i <= n; i++) {
      const q = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
      if (this.roadClear(q, width)) {
        start ??= q;
        prev = q;
      } else {
        allClear = false;
        if (start && prev && Math.hypot(prev.x - start.x, prev.y - start.y) >= 4) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width, ring: true });
        start = null;
        prev = null;
      }
    }
    if (allClear) out.push({ a: this.toWorld(a), b: this.toWorld(b), width, ring: true });
    else if (start && prev && Math.hypot(prev.x - start.x, prev.y - start.y) >= 4) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width, ring: true });
  }

  /** 门到环路的短连接：整段在禁排区外时原样保留，否则只留外面的一截。 */
  private pushRoadRun(out: MassRoad[], a: Vec2, b: Vec2, width: number): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (!this.roadMask || (this.roadClear(a, width) && this.roadClear(mid, width) && this.roadClear(b, width))) {
      out.push({ a: this.toWorld(a), b: this.toWorld(b), width });
      return;
    }
    const n = Math.max(1, Math.ceil(len));
    let start: Vec2 | null = null;
    let prev: Vec2 | null = null;
    for (let i = 0; i <= n; i++) {
      const q = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
      if (this.roadClear(q, width)) {
        start ??= q;
        prev = q;
      } else if (start && prev) {
        if (Math.hypot(prev.x - start.x, prev.y - start.y) >= 1) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width });
        start = null;
        prev = null;
      }
    }
    if (start && prev && Math.hypot(prev.x - start.x, prev.y - start.y) >= 1) out.push({ a: this.toWorld(start), b: this.toWorld(prev), width });
  }

  gardens(built: Built): Vec2[][] {
    const out: Vec2[][] = [];
    for (const c of built.courts) {
      const m = 3;
      const hw = c.w / 2 - m;
      const hd = c.d / 2 - m;
      if (hw < 3 || hd < 3) continue;
      if (this.roadMask && !this.roadMask.rectClear(c.cx - hw, c.cy - hd, c.cx + hw, c.cy + hd)) continue;
      out.push(
        [
          { x: c.cx - hw, y: c.cy - hd },
          { x: c.cx + hw, y: c.cy - hd },
          { x: c.cx + hw, y: c.cy + hd },
          { x: c.cx - hw, y: c.cy + hd },
        ].map((q) => this.toWorld(q)),
      );
    }
    if (out.length === 0 && built.rects.length > 0) {
      const g = this.clearestDisc(built);
      if (g) out.push(g);
    }
    return out;
  }

  /** 空地最大处的一块圆形花园：到红线、各栋楼和禁排区都最远的点。 */
  private clearestDisc(built: Built): Vec2[] | null {
    const step = Math.max(3, Math.sqrt(this.parcel.area) / 25);
    let best: { q: Vec2; r: number } | null = null;
    for (let x = this.minX; x <= this.maxX; x += step) {
      for (let y = this.minY; y <= this.maxY; y += step) {
        const q = { x, y };
        if (!this.inside(q)) continue;
        if (this.roadMask?.pointBlocked(q)) continue;
        let r = Math.min(...this.rings.map((ring) => distanceToPolygonBoundary(q, ring)));
        for (const b of built.rects) {
          const dx = Math.max(Math.abs(q.x - b.cx) - b.w / 2, 0);
          const dy = Math.max(Math.abs(q.y - b.cy) - b.d / 2, 0);
          r = Math.min(r, Math.hypot(dx, dy));
        }
        if (this.roadMask) r = Math.min(r, this.roadMask.clearHalf(q, 20));
        if (!best || r > best.r) best = { q, r };
      }
    }
    if (!best || best.r < 7) return null;
    const radius = Math.min(best.r - 2, 16);
    const out: Vec2[] = [];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      out.push(this.toWorld({ x: best.q.x + Math.cos(a) * radius, y: best.q.y + Math.sin(a) * radius }));
    }
    return out;
  }
}

/** 办公点式楼平面：长条地块用板楼；较方整地块高容积率用方塔、中档用矩形塔、低档也用方塔。 */
function officePlan(far: number, aspect: number): readonly [number, number] {
  if (aspect >= OFFICE_ELONGATED) return OFFICE_PLANS.slab;
  if (far >= OFFICE_TOWER_FAR) return OFFICE_PLANS.tower;
  if (far >= OFFICE_BLOCK_FAR) return OFFICE_PLANS.block;
  return OFFICE_PLANS.tower;
}

/** 中心坐标从 lo 到 hi 均匀取点（至少取中点）。 */
function positions(lo: number, hi: number, step: number): number[] {
  if (hi < lo - 1e-6) return [];
  const n = Math.max(1, Math.round((hi - lo) / step));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(lo + ((hi - lo) * i) / n);
  return out;
}

function pointRectDistance(p: Vec2, x0: number, y0: number, x1: number, y1: number): number {
  const dx = p.x < x0 ? x0 - p.x : p.x > x1 ? p.x - x1 : 0;
  const dy = p.y < y0 ? y0 - p.y : p.y > y1 ? p.y - y1 : 0;
  return Math.hypot(dx, dy);
}

/** 线段到轴对齐长方形的距离（相交或端点在长方形里为 0）。 */
function segmentRectDistance(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): number {
  if (pointRectDistance(a, x0, y0, x1, y1) === 0 || pointRectDistance(b, x0, y0, x1, y1) === 0) return 0;
  if (segmentHitsBox(a, b, x0, y0, x1, y1)) return 0;
  let d = Math.min(pointRectDistance(a, x0, y0, x1, y1), pointRectDistance(b, x0, y0, x1, y1));
  for (const c of [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]) d = Math.min(d, distanceToSegment(c, a, b));
  return d;
}

/** 取多边形最长边的方向，折到最接近东西向（−45°～45°）。 */
function mainAngle(poly: readonly Vec2[]): number {
  let best = 0;
  let angle = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > best) {
      best = len;
      angle = Math.atan2(b.y - a.y, b.x - a.x);
    }
  }
  while (angle > Math.PI / 4) angle -= Math.PI / 2;
  while (angle < -Math.PI / 4) angle += Math.PI / 2;
  return angle;
}

function rectPolygon(r: Rect): Vec2[] {
  return [
    { x: r.cx - r.w / 2, y: r.cy - r.d / 2 },
    { x: r.cx + r.w / 2, y: r.cy - r.d / 2 },
    { x: r.cx + r.w / 2, y: r.cy + r.d / 2 },
    { x: r.cx - r.w / 2, y: r.cy + r.d / 2 },
  ];
}

/** 线段是否穿过长方形内部（Liang–Barsky；只擦边不算）。 */
function segmentHitsBox(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - x0],
    [dx, x1 - a.x],
    [-dy, a.y - y0],
    [dy, y1 - a.y],
  ] as const) {
    if (Math.abs(p) < 1e-12) {
      if (q <= 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t1 - t0 > 1e-9;
}

/** 两个凸四边形有面积重叠（分离轴）。 */
function polygonsCross(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      const nx = -(q.y - p.y);
      const ny = q.x - p.x;
      const range = (s: readonly Vec2[]): [number, number] => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of s) {
          const d = v.x * nx + v.y * ny;
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
        return [lo, hi];
      };
      const ra = range(a);
      const rb = range(b);
      const norm = Math.hypot(nx, ny) || 1;
      if (ra[1] - rb[0] <= 1e-6 * norm || rb[1] - ra[0] <= 1e-6 * norm) return false;
    }
  }
  return true;
}

/** 逆时针多边形向内偏 d 米（尖角用斜接，限长）。 */
function offsetRing(poly: readonly Vec2[], d: number): Vec2[] {
  const n = poly.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = poly[(i + n - 1) % n]!;
    const p1 = poly[i]!;
    const p2 = poly[(i + 1) % n]!;
    const l0 = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
    const l1 = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const n0 = { x: -(p1.y - p0.y) / l0, y: (p1.x - p0.x) / l0 };
    const n1 = { x: -(p2.y - p1.y) / l1, y: (p2.x - p1.x) / l1 };
    const k = d / Math.max(0.35, 1 + n0.x * n1.x + n0.y * n1.y);
    out.push({ x: p1.x + (n0.x + n1.x) * k, y: p1.y + (n0.y + n1.y) * k });
  }
  return out;
}

/** 去掉离上一个保留点不足 minGap 的点（首点保留）。 */
function thin(points: readonly Vec2[], minGap: number): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= minGap) out.push(p);
  }
  return out;
}
