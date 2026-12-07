import { type BandCurbs, bandCurbs, curbsAt } from '../../core/geometry/crossingCurbs';
import type { CrossingBand } from '../../core/geometry/crossings';
import { type Refuge, refugeMid } from '../../core/geometry/crossingRefuge';
import type { SegmentEnd } from '../../core/geometry/types';
import type { Vec2 } from '../../core/math/types';
import { PERSON_GAIT_FLOATS, writeGait } from './gait';

const _curbs: [number, number] = [0, 0];

// 横道上过街的人画在哪里（docs/modules/pedestrians.md"画面"）。纯计算，不依赖 three。
// 位置只用最近一份快照和显示时间算：在走的人 x = (显示时间 − 起步时刻) × 步速，与模拟里车辆让行用的是同一个式子。
// x 从横道 x = 0 一端量起，世界坐标 = 横道带 origin + 左向 ×（x − 长度 / 2）+ inward × 深度，左向 = (−inward.y, inward.x)。
// 画面上横道两端的路缘按横道带轮廓取（crossingCurbs.ts）：横道多在转角圆弧范围内，路缘往路口里张开。
// 在走的人按模拟里的 x / 长度 的比例从一侧路缘走到另一侧。排队的人站在横道端的转角人行道上：
// 路缘是斜的圆弧，按路缘外一排排开会沿圆弧排成一条线，所以在人行道范围内按六边形排列的位置由近到远占位，铺成一群。
// 一个转角的人行道由相邻两条横道的端口分用：站位只取离自己横道端明显比离别的横道端近的位置，两群人之间留出空隙。
// 排满后在六边形的三角形空隙里加站位，再排满就从头叠放：人多时挤在一起、互相重叠，不往绿地和相邻横道端口漫。

/** 一条横道画人要用的几何。两端路缘见 BandCurbs。 */
export interface CrosswalkFrame extends BandCurbs {
  readonly originX: number;
  readonly originY: number;
  /** 路口路面高程。 */
  readonly z: number;
  /** 指向路口里的单位向量。 */
  readonly inX: number;
  readonly inY: number;
  /** 人行横道近边、远边离端口的距离。 */
  readonly near: number;
  readonly far: number;
  /** 横道长度（横穿的车行道宽），模拟里 x 的取值范围。 */
  readonly length: number;
  /** 两端（dir 0 出发的 x = 0 一端、dir 1 出发的另一端）：中线深度处的路缘，即步行网络里横道边的端点。 */
  readonly ends: readonly [Vec2, Vec2];
  /** 两端（dir 0 出发的 x = 0 一端、dir 1 出发的另一端）排队的站位，世界坐标 x、y 依次排列，按排队先后占用。 */
  readonly waits: readonly [Float64Array, Float64Array];
  /**
   * 0 = 整条横道，1 … n + 1 = 带 n 个方框的横道按横道 x 从小到大分的各段：length 是这一段的长度，
   * ends、waits 在方框一端的落在方框里。
   */
  readonly leg: number;
  /** 这一段的起点、终点是方框时，方框中点的横向位置（相对端口中点，向左为正）；是路缘时为 null。 */
  readonly boxFrom: number | null;
  readonly boxTo: number | null;
  /** 带方框的横道按段排好的各段；没有方框为 null。 */
  readonly legs: readonly CrosswalkFrame[] | null;
}

/** 排队：相邻两人的距离、第一排离路缘的距离、站位离人行道边线至少多远（米；半个身宽 0.25 m 加错位）。 */
const QUEUE_GAP = 0.75;
/** 站位离自己横道端要比离同一路口别的横道端近这么多（米）：相邻横道端口的两群人之间留出空隙。 */
const QUEUE_SPLIT = 1;
const QUEUE_FIRST_ROW = 0.55;
const QUEUE_EDGE_MARGIN = 0.45;
/** 排队站位候选：沿横道方向每侧几列、往外几排。 */
const QUEUE_COLUMNS = 8;
const QUEUE_ROWS = 10;
/** 站位按外观编号在 x、y 上各错开至多这么多（米），不排成整齐的格子。 */
const QUEUE_JITTER = 0.05;
/** 站位从头叠放时每一轮错开的距离（米）：叠上去的人不正好和下面的人重合，看得出是两个人。 */
const QUEUE_STACK_SHIFT = 0.2;
/** 从横道端走到排队位置的步速（米/秒）。 */
const STEP_SPEED = 1.3;
/** 前面一批人起步后，后面在等的人往前挪最多用这么久（秒）；只用来跳过不需要算的情况。 */
const SHIFT_TIME = 10;
/** 起步时从排队位置走上横道追上模拟位置时，比本人步速快的部分（米/秒）。 */
const CATCH_UP_EXTRA = 0.5;

/**
 * 一个路口各条横道带的画面几何（与 bands 同序）：origin、inward、近边远边、长度，由轮廓（outline）取的两端路缘，以及两端排队的站位。
 * sidewalks 是路口的转角人行道多边形（JunctionGeometry.sidewalkCorners）：站位只取在它们里面、离边线 QUEUE_EDGE_MARGIN 以上、
 * 离自己横道端比离这个路口别的横道端近 QUEUE_SPLIT 以上的位置；人行道里一个站位也没有时，才用横道宽度范围内、人行道外的位置。
 */
export function crosswalkFrames(
  bands: readonly CrossingBand[],
  lengths: readonly number[],
  z: number,
  sidewalks: readonly (readonly Vec2[])[],
  refuges: readonly (readonly Refuge[])[] = [],
): CrosswalkFrame[] {
  const bases = bands.map((b, i) => frameBase(b, lengths[i]!, z));
  const walks = sidewalks.map(withBox);
  const ends = bases.flatMap((f) => [crosswalkEnd(f, 0), crosswalkEnd(f, 1)]);
  return bases.map((f, i) => {
    const own: [Vec2, Vec2] = [ends[i * 2]!, ends[i * 2 + 1]!];
    const others = (k: number) => ends.filter((_, e) => e !== i * 2 + k);
    const whole: CrosswalkFrame = {
      ...f,
      ends: own,
      waits: [waitSlots(f, -1, own[0], walks, others(0)), waitSlots(f, 1, own[1], walks, others(1))],
      leg: 0,
      boxFrom: null,
      boxTo: null,
      legs: null,
    };
    const list = refuges[i] ?? [];
    return list.length > 0 ? { ...whole, legs: splitAtBoxes(whole, list) } : whole;
  });
}

/** 方框里排队站位的列间距、行间距（米）和离方框边线的距离。 */
const BOX_SPACING = 0.6;
const BOX_MARGIN = 0.25;

/** 带方框的横道按方框中点分成各段（x 从小到大）；方框里的站位按人进方框的一侧分成两半，相邻两段各用一半。 */
function splitAtBoxes(f: CrosswalkFrame, refuges: readonly Refuge[]): CrosswalkFrame[] {
  const half = f.length / 2;
  const depth = (f.near + f.far) / 2;
  const at = (u: number, d: number): Vec2 => ({ x: f.originX - f.inY * u + f.inX * d, y: f.originY + f.inX * u + f.inY * d });
  // 一半方框里的站位：横向 [a, b]、整个横道宽度（留边）里排格点，由中心往外
  const slots = (a: number, b: number): Float64Array => {
    const cols = Math.max(1, Math.floor((b - a - 2 * BOX_MARGIN) / BOX_SPACING) + 1);
    const rows = Math.max(1, Math.floor((f.far - f.near - 2 * BOX_MARGIN) / BOX_SPACING) + 1);
    const list: { x: number; y: number; score: number }[] = [];
    for (let r = 0; r < rows; r++) {
      const d = depth + (r - (rows - 1) / 2) * BOX_SPACING;
      for (let c = 0; c < cols; c++) {
        const u = (a + b) / 2 + (c - (cols - 1) / 2) * BOX_SPACING;
        const p = at(u, d);
        list.push({ ...p, score: Math.abs(d - depth) });
      }
    }
    list.sort((x, y) => x.score - y.score);
    const out = new Float64Array(list.length * 2);
    list.forEach((q, k) => {
      out[k * 2] = q.x;
      out[k * 2 + 1] = q.y;
    });
    return out;
  };
  const parts = refuges.map((r) => {
    const u0 = r.from - half;
    const u1 = r.to - half;
    const mid = refugeMid(r);
    const box = mid - half;
    return { u0, u1, box, entry: at(box, depth), near: slots(u0, box), far: slots(box, u1) };
  });
  const bounds = [0, ...refuges.map(refugeMid), f.length];
  return bounds.slice(0, -1).map((from, i): CrosswalkFrame => {
    const to = bounds[i + 1]!;
    const before = parts[i - 1];
    const after = parts[i];
    return {
      ...f,
      leg: i + 1,
      boxFrom: before ? before.box : null,
      boxTo: after ? after.box : null,
      legs: null,
      length: to - from,
      ends: [before ? before.entry : f.ends[0], after ? after.entry : f.ends[1]],
      waits: [before ? before.near : f.waits[0], after ? after.far : f.waits[1]],
    };
  });
}

type FrameBase = Omit<CrosswalkFrame, 'waits' | 'ends' | 'leg' | 'boxFrom' | 'boxTo' | 'legs'>;

function frameBase(band: CrossingBand, length: number, z: number): FrameBase {
  return {
    originX: band.origin.x,
    originY: band.origin.y,
    z,
    inX: band.inward.x,
    inY: band.inward.y,
    near: band.near,
    far: band.far,
    length,
    ...bandCurbs(band, length / 2),
  };
}

/** 横道 dir 方向出发的一端：中线深度处的路缘（步行网络里横道边的端点）。 */
function crosswalkEnd(f: FrameBase, dir: 0 | 1): Vec2 {
  const mid = (f.near + f.far) / 2;
  curbsAt(f, mid, _curbs);
  const lateral = dir === 0 ? -_curbs[0] : _curbs[1];
  return { x: f.originX - f.inY * lateral + f.inX * mid, y: f.originY + f.inX * lateral + f.inY * mid };
}

/**
 * 一端的排队站位：横道端路缘外的六边形格点，按离横道端（中线深度处的路缘）的远近排序，往外的距离多算 20%；
 * 后面接两层六边形三角形空隙的中心（各自也按远近排序），三层合起来人距约 QUEUE_GAP ÷ √3。sign 为 −1 时是 x = 0 一端；own 是这一端，others 是同一路口别的横道端。
 */
function waitSlots(f: FrameBase, sign: -1 | 1, own: Vec2, sidewalks: readonly BoxedPolygon[], others: readonly Vec2[]): Float64Array {
  const mid = (f.near + f.far) / 2;
  const leftX = -f.inY;
  const leftY = f.inX;
  const rowGap = (QUEUE_GAP * Math.sqrt(3)) / 2;
  const curbs: [number, number] = [0, 0];
  const layers: { x: number; y: number; score: number }[][] = [];
  const spare: { x: number; y: number; score: number }[] = [];
  // 三层：六边形格点、向上和向下两种三角形空隙的中心（格点平移 (½ 间距, ⅓ 排距)、(0, ⅔ 排距)）
  for (const [shiftAlong, shiftBack] of [[0, 0], [0.5, 1 / 3], [0, 2 / 3]] as const) {
    const layer: { x: number; y: number; score: number }[] = [];
    for (let r = 0; r < QUEUE_ROWS; r++) {
      const back = QUEUE_FIRST_ROW + (r + shiftBack) * rowGap;
      for (let c = -QUEUE_COLUMNS; c <= QUEUE_COLUMNS; c++) {
        const along = (c + (r % 2) * 0.5 + shiftAlong) * QUEUE_GAP;
        const d = mid + along;
        curbsAt(f, d, curbs);
        const lateral = sign * ((sign < 0 ? curbs[0] : curbs[1]) + back);
        const x = f.originX + leftX * lateral + f.inX * d;
        const y = f.originY + leftY * lateral + f.inY * d;
        const score = Math.hypot(along, back * 1.2);
        const mine = Math.hypot(x - own.x, y - own.y);
        if (others.some((o) => Math.hypot(x - o.x, y - o.y) < mine + QUEUE_SPLIT)) continue;
        if (sidewalks.some((poly) => insideBy(poly, x, y, QUEUE_EDGE_MARGIN))) layer.push({ x, y, score });
        // 人行道里没有站位时的后备只用横道宽度范围内的格点：范围外按端点外推的路缘不准，可能落进车行道
        else if (shiftAlong === 0 && shiftBack === 0 && d >= f.near + QUEUE_EDGE_MARGIN && d <= f.far - QUEUE_EDGE_MARGIN) spare.push({ x, y, score });
      }
    }
    layers.push(layer.sort((a, b) => a.score - b.score));
  }
  const slots = layers[0]!.length > 0 ? layers.flat() : spare.sort((a, b) => a.score - b.score);
  const out = new Float64Array(slots.length * 2);
  slots.forEach((q, i) => {
    out[i * 2] = q.x;
    out[i * 2 + 1] = q.y;
  });
  return out;
}

/** 多边形和它的包围盒。 */
interface BoxedPolygon {
  readonly pts: readonly Vec2[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function withBox(pts: readonly Vec2[]): BoxedPolygon {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { pts, minX, minY, maxX, maxY };
}

/** 点 (x, y) 在多边形里，并且离每条边至少 margin。 */
function insideBy(box: BoxedPolygon, x: number, y: number, margin: number): boolean {
  // 包围盒外的点不在多边形里：一个路口的站位候选上千个，逐边判断要十几毫秒（M5.7-P23）
  if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) return false;
  const poly = box.pts;
  let inside = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const a = poly[i]!;
    const b = poly[k]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a.x + dx * t - x, a.y + dy * t - y) < margin) return false;
  }
  return inside;
}

export { curbsAt };

/** 快照里读行人记录的那几项（SnapshotView 满足）。 */
export interface PeopleSource {
  readonly personCount: number;
  personNode(p: number): number;
  personSegment(p: number): number;
  personEnd(p: number): SegmentEnd;
  /** 带方框的横道的哪一段：0 = 整条，1 … n + 1 = 各段。 */
  personLeg(p: number): number;
  personDir(p: number): 0 | 1;
  personArrive(p: number): number;
  personStart(p: number): number;
  personLook(p: number): number;
  /** 本人过横道的步速（m/s）。 */
  personSpeed(p: number): number;
  /** 步行出行的人的编号；泊松到达的人为 -1。 */
  personId(p: number): number;
}

/** 快照里读人行道行人记录的那几项（SnapshotView 满足）。 */
export interface WalkerSource {
  /** 快照的模拟时刻。 */
  readonly time: number;
  readonly walkerCount: number;
  walkerId(k: number): number;
  walkerX(k: number): number;
  walkerY(k: number): number;
  walkerZ(k: number): number;
  walkerHeading(k: number): number;
  walkerSpeed(k: number): number;
  walkerBack(k: number): number;
  walkerLook(k: number): number;
}

/** 每人输出的数：x、y、z、朝向（core 坐标，弧度，从 +x 起逆时针）。 */
export const PERSON_POSE_FLOATS = 4;

/** 人离横道两侧边线至少这么远（米）：肩宽约 0.45 m 的一半再留一点。 */
const EDGE_MARGIN = 0.35;
/** 同时起步的一批人在横道宽度上分道的最小间距（米）；排不下的落后 RANK_GAP 一排。 */
const LANE_GAP = 0.6;
const RANK_GAP = 0.7;
/** 落后的排在离对端路缘这么远（米）以内逐渐追平，走完横道时与模拟位置一致，接着在人行道上画时不跳。 */
const LAG_FADE = 3;
/** 过街的人在所在道上按外观编号错开至多这么多（米）。 */
const LANE_JITTER = 0.05;

/** 外观编号的低 16 位映射到 [−1, 1)。 */
function jitterLow(look: number): number {
  return (look & 0xffff) / 0x8000 - 1;
}

/** 高 16 位映射到 [−1, 1)。 */
function jitterHigh(look: number): number {
  return ((look >>> 16) & 0xffff) / 0x8000 - 1;
}

/** n 条道从中间往两边依次占用：第 k 个人用的道号（0 … n−1）。 */
function centerOut(k: number, n: number): number {
  const c = (n - 1) / 2;
  const step = Math.ceil(k / 2) * (k % 2 === 1 ? -1 : 1);
  return Math.min(n - 1, Math.max(0, Math.round(c + step)));
}

const _a: [number, number, number] = [0, 0, 0];
const _b: [number, number, number] = [0, 0, 0];
const _c: [number, number, number] = [0, 0, 0];

/**
 * 占第 k 个排队站位的人到达后 since 秒的位置（世界 x、y）和朝向，写进 out：站位带外观编号的错位；
 * 刚到时从横道端（中线深度处的路缘，步行网络里横道边的端点）按 STEP_SPEED 走过去，站定后面向横道。
 */
/** 这个方向的人在方框里等（方框是路面上的画线，不抬高）；其余在路缘人行道上等。 */
const queueHeight = (f: CrosswalkFrame, dir: 0 | 1, curbHeight: number) => ((dir === 1 ? f.boxTo : f.boxFrom) !== null ? 0 : curbHeight);

function queuePoint(f: CrosswalkFrame, dir: 0 | 1, k: number, look: number, since: number, out: [number, number, number]): void {
  const w = f.waits[dir]!;
  const count = w.length / 2;
  const i = k % count;
  // 站位排满后从头叠放，每一轮沿横道方向错开一点
  const stack = (Math.floor(k / count) % 3) * QUEUE_STACK_SHIFT;
  const sx = w[i * 2]! + jitterLow(look) * QUEUE_JITTER + f.inX * stack;
  const sy = w[i * 2 + 1]! + jitterHigh(look) * QUEUE_JITTER + f.inY * stack;
  const ex = f.ends[dir].x;
  const ey = f.ends[dir].y;
  const walkIn = Math.hypot(sx - ex, sy - ey) / STEP_SPEED;
  if (since < walkIn) {
    const a = since / walkIn;
    out[0] = ex + (sx - ex) * a;
    out[1] = ey + (sy - ey) * a;
    out[2] = Math.atan2(sy - ey, sx - ex);
    return;
  }
  out[0] = sx;
  out[1] = sy;
  out[2] = dir === 0 ? Math.atan2(f.inX, -f.inY) : Math.atan2(-f.inX, f.inY);
}

/**
 * 同一批起步的第 rank 个人站第几排、哪条道（道号 0 … lanes − 1，可带 0.5），写进 out[0]、out[1]。
 * 相邻两排错开半条道，两个方向的第一排也错开半条道，迎面走过时不正好穿过对方；错开的排比整道的排少一个位置。
 */
function crossSlot(rank: number, lanes: number, dir: 0 | 1, out: [number, number, number]): void {
  let left = rank;
  for (let row = 0; ; row++) {
    const half = lanes > 1 && (row + dir) % 2 === 1;
    const size = half ? lanes - 1 : lanes;
    if (left < size) {
      out[0] = row;
      out[1] = centerOut(left, size) + (half ? 0.5 : 0);
      return;
    }
    left -= size;
  }
}

/** 落后 lag 米的人画在横道上走了多少米：离对端 LAG_FADE 以内逐渐追平。 */
function drawnWalked(walked: number, lag: number, length: number): number {
  return Math.max(0, walked - lag * Math.min(1, (length - walked) / LAG_FADE));
}

/**
 * 过街的人在横道上的位置（世界 x、y）：沿横道走了 walked 米（按 x / 长度 的比例从出发端路缘走到对端路缘），深度 depth。
 */
function crossPoint(f: CrosswalkFrame, dir: 0 | 1, walked: number, depth: number, out: [number, number, number]): void {
  const x = dir === 0 ? walked : f.length - walked;
  curbsAt(f, depth, _curbs);
  // 分段的横道：从这一段的起点（方框中点或 x = 0 一端的路缘）走到终点（方框中点或另一端路缘）
  const from = f.boxFrom ?? -_curbs[0];
  const to = f.boxTo ?? _curbs[1];
  const lateral = from + ((to - from) * x) / f.length;
  out[0] = f.originX - f.inY * lateral + f.inX * depth;
  out[1] = f.originY + f.inX * lateral + f.inY * depth;
}

/**
 * 把快照里的人按显示时间 t 摆好。输出到 poses（每人 PERSON_POSE_FLOATS 个数）、looks 和 gaits（每人 PERSON_GAIT_FLOATS 个数：
 * 相位、摆幅，见 gait.ts），返回画的人数。
 * 不画：到达时刻晚于 t 的人（显示时间比快照晚一步左右，他还没到）、已经走完横道的人、找不到横道几何的人（换图前后）。
 * 排队（frame.waits 的站位，抬高 curbHeight）：快照里已起步但起步时刻晚于 t 的人排在前面，按同批起步的先后占站位；
 * 还在等的人接在后面按记录顺序占。同一时刻起步的人按先后在横道宽度上分道（从中间往两边），排不下的落后 RANK_GAP 一排；
 * 排过队的人从起步那一刻所在的位置比本人步速快 CATCH_UP_EXTRA 走上横道，追上模拟里的位置后再按模拟走。
 */
export function placePeople(
  s: PeopleSource,
  t: number,
  frameOf: (node: number, segment: number, end: SegmentEnd, leg: number) => CrosswalkFrame | undefined,
  curbHeight: number,
  poses: Float32Array,
  looks: Uint32Array,
  ids: Int32Array,
  gaits: Float32Array,
): number {
  let n = 0;
  let lastNode = -1;
  let lastSegment = -1;
  let lastEnd: SegmentEnd | null = null;
  let lastLeg = -1;
  let f: CrosswalkFrame | undefined;
  // 这条横道两个方向：快照里已起步、t 时还没起步的人数（站在最前面），还在等的已经排了几个
  const pending = [0, 0];
  const queued = [0, 0];
  // 两个方向最近一批已起步的时刻和其中排过队的人数：这批人起步后，后面在等的人从这批人身后往前挪
  const lastStart = [-Infinity, -Infinity];
  const lastSize = [0, 0];
  // 两个方向上一批起步的时刻和这一批已经摆了几个人
  const groupStart = [NaN, NaN];
  const groupRank = [0, 0];
  for (let p = 0; p < s.personCount; p++) {
    const node = s.personNode(p);
    const segment = s.personSegment(p);
    const end = s.personEnd(p);
    const leg = s.personLeg(p);
    if (node !== lastNode || segment !== lastSegment || end !== lastEnd || leg !== lastLeg) {
      lastNode = node;
      lastSegment = segment;
      lastEnd = end;
      lastLeg = leg;
      f = frameOf(node, segment, end, leg);
      queued[0] = 0;
      queued[1] = 0;
      groupStart[0] = NaN;
      groupStart[1] = NaN;
      // 同一横道的记录连在一起，先数一遍还没起步的在走记录
      pending[0] = 0;
      pending[1] = 0;
      lastStart[0] = -Infinity;
      lastStart[1] = -Infinity;
      for (let q = p; q < s.personCount && s.personNode(q) === node && s.personSegment(q) === segment && s.personEnd(q) === end && s.personLeg(q) === leg; q++) {
        const st = s.personStart(q);
        const d = s.personDir(q);
        if (st > t && st !== Infinity && s.personArrive(q) <= t) pending[d]!++;
        if (st <= t && st > s.personArrive(q)) {
          if (st > lastStart[d]!) {
            lastStart[d] = st;
            lastSize[d] = 0;
          }
          if (st === lastStart[d]) lastSize[d]!++;
        }
      }
    }
    if (!f || s.personArrive(p) > t) continue;
    const dir = s.personDir(p);
    const look = s.personLook(p);
    const start = s.personStart(p);
    const arrive = s.personArrive(p);
    let px: number;
    let py: number;
    let z = f.z;
    // dir 0 朝 x 增大的方向（左向），dir 1 相反
    let heading = dir === 0 ? Math.atan2(f.inX, -f.inY) : Math.atan2(-f.inX, f.inY);
    // 步态只跟着实际走起来的距离：在等、还没起步、从横道端走向站位的人摆幅 0，腿并拢站着
    let speed = 0;
    let moved = 0;
    if (start === Infinity) {
      const k = pending[dir]! + queued[dir]!++;
      queuePoint(f, dir, k, look, t - arrive, _b);
      px = _b[0];
      py = _b[1];
      heading = _b[2];
      z += queueHeight(f, dir, curbHeight);
      const since = t - lastStart[dir]!;
      if (arrive < lastStart[dir]! && since < SHIFT_TIME) {
        // 前面一批刚起步：从起步前的站位（排在那批人后面）往前挪到现在的站位
        queuePoint(f, dir, k + lastSize[dir]!, look, lastStart[dir]! - arrive, _a);
        const shift = Math.hypot(px - _a[0], py - _a[1]) / STEP_SPEED;
        if (since < shift) {
          const a = since / shift;
          heading = Math.atan2(py - _a[1], px - _a[0]);
          px = _a[0] + (px - _a[0]) * a;
          py = _a[1] + (py - _a[1]) * a;
        }
      }
    } else {
      if (start !== groupStart[dir]) {
        groupStart[dir] = start;
        groupRank[dir] = 0;
      }
      const rank = groupRank[dir]!++;
      if (start > t) {
        queuePoint(f, dir, rank, look, t - arrive, _b);
        px = _b[0];
        py = _b[1];
        heading = _b[2];
        z += queueHeight(f, dir, curbHeight);
      } else {
        speed = s.personSpeed(p);
        const walked = (t - start) * speed;
        moved = walked;
        if (walked >= f.length) continue;
        const usable = Math.max(0, f.far - f.near - 2 * EDGE_MARGIN);
        const lanes = Math.floor(usable / LANE_GAP) + 1;
        crossSlot(rank, lanes, dir, _c);
        const lag = _c[0] * RANK_GAP;
        const depth = f.near + EDGE_MARGIN + (lanes > 1 ? (usable * _c[1]) / (lanes - 1) : usable / 2) + jitterLow(look) * LANE_JITTER;
        crossPoint(f, dir, drawnWalked(walked, lag, f.length), depth, _a);
        px = _a[0];
        py = _a[1];
        if (start > arrive) {
          // 起步那一刻在排队站位上（或还在走向站位的路上），站位大致在出发端路缘后面，追的人比模拟位置快 CATCH_UP_EXTRA
          queuePoint(f, dir, rank, look, start - arrive, _b);
          crossPoint(f, dir, 0, depth, _c);
          const catchUp = Math.hypot(_b[0] - _c[0], _b[1] - _c[1]) / CATCH_UP_EXTRA;
          if (t - start < catchUp) {
            crossPoint(f, dir, drawnWalked(catchUp * speed, lag, f.length), depth, _a);
            const k = (t - start) / catchUp;
            px = _b[0] + (_a[0] - _b[0]) * k;
            py = _b[1] + (_a[1] - _b[1]) * k;
            z += queueHeight(f, dir, curbHeight) * (1 - k);
          }
        }
      }
    }
    const o = n * PERSON_POSE_FLOATS;
    poses[o] = px;
    poses[o + 1] = py;
    poses[o + 2] = z;
    poses[o + 3] = heading;
    looks[n] = look;
    ids[n] = s.personId(p);
    writeGait(gaits, n * PERSON_GAIT_FLOATS, look, speed, moved);
    n++;
  }
  return n;
}

/**
 * 把人行道上的人按显示时间 t 摆好，接在 poses、looks、ids、gaits 的第 from 个之后，返回摆好后的总人数。
 * 快照记录的是快照时刻的位置；显示时间早于快照时刻时沿走向往回推 (快照时刻 − t) × 速度，不超过在这条边上已走的距离
 * （不推到上一条边上去）。z 抬高 curbHeight 站在人行道上。步态的相位按在这条边上已走的距离算。
 */
export function placeWalkers(
  s: WalkerSource,
  t: number,
  curbHeight: number,
  from: number,
  poses: Float32Array,
  looks: Uint32Array,
  ids: Int32Array,
  gaits: Float32Array,
): number {
  let n = from;
  const lag = Math.max(0, s.time - t);
  for (let k = 0; k < s.walkerCount; k++) {
    const h = s.walkerHeading(k);
    const speed = s.walkerSpeed(k);
    const back = Math.min(lag * speed, s.walkerBack(k));
    const o = n * PERSON_POSE_FLOATS;
    poses[o] = s.walkerX(k) - Math.cos(h) * back;
    poses[o + 1] = s.walkerY(k) - Math.sin(h) * back;
    poses[o + 2] = s.walkerZ(k) + curbHeight;
    poses[o + 3] = h;
    looks[n] = s.walkerLook(k);
    ids[n] = s.walkerId(k);
    writeGait(gaits, n * PERSON_GAIT_FLOATS, s.walkerLook(k), speed, s.walkerBack(k) - back);
    n++;
  }
  return n;
}
