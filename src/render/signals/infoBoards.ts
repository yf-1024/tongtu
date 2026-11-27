import type { JunctionGeometry, SegmentGeometry } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import type { SegmentId } from '../../core/network/types';
import { BoxGeometry, type BufferGeometry, CanvasTexture, Matrix4, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three';
import { THREE_EAST, THREE_NORTH, THREE_UP } from '../coords';
import type { SignalHeadPlacement } from './signalHeads';
import { approachPoleOptions } from './signalPoles';

// 直行待行区的可变信息牌（GB 51038-2015 第 12.6.3 条及条文说明：直行车看不到横向道路已经是左转相位，
// 要在交叉口直行方向的前方设可变电子信息牌，提示驶入待行区）。只算位置，网格和亮灭在 SignalLights.ts。

/** 信息牌的灯杆和已有灯杆算同一根的距离（米）。 */
const SHARE_POLE = 1;

export interface InfoBoardPlacement {
  readonly approach: SegmentId;
  /** 信息牌挂在哪根灯杆上：杆底位置；same 为 null 时是为它单独立的立柱。 */
  readonly base: Vec3;
  /** 挂在这个灯头的灯杆上；单独立柱时为 null。 */
  readonly same: SignalHeadPlacement | null;
  /** 牌面朝向的方位角：对着驶来的车。 */
  readonly heading: number;
}

/** 进口道画出了直行待行区（有直行连接带 waitStop）。 */
export function hasStraightZone(j: Pick<JunctionGeometry, 'connections'>, approach: SegmentId): boolean {
  return j.connections.some((c) => c.from.segment === approach && c.turn === 'straight' && c.waitStop !== undefined);
}

/**
 * 每个画出了直行待行区的进口道一块信息牌，在出口一侧：这个进口道最优先的主灯杆位置（approachPoleOptions 的 main[0]，
 * 直行出口右侧或正对的路缘后）。那里已经有灯杆（任何进口道的，heads 里杆底相距不到 SHARE_POLE）时挂在它上面，
 * 没有（这个进口道的灯头因为重叠改到了别处）时单独立一根立柱。
 */
export function infoBoardPlacements(
  j: JunctionGeometry,
  heads: readonly SignalHeadPlacement[],
  segmentOf: (id: SegmentId) => SegmentGeometry | undefined,
): InfoBoardPlacement[] {
  const out: InfoBoardPlacement[] = [];
  const seen = new Set<SegmentId>();
  for (const arm of j.arms) {
    const s = arm.segmentId;
    if (seen.has(s) || !hasStraightZone(j, s)) continue;
    seen.add(s);
    const options = approachPoleOptions(j, s, segmentOf);
    if (!options) continue;
    const target = options.main[0]!;
    const heading = Math.atan2(arm.direction.y, arm.direction.x);
    const same = heads.find((h) => Math.hypot(h.base.x - target.base.x, h.base.y - target.base.y) < SHARE_POLE) ?? null;
    out.push({ approach: s, base: same ? same.base : target.base, same, heading });
  }
  return out;
}

// ---------- 网格 ----------
// 与灯头一样按"一个发光单元的间距 = 1"建在挂点（杆顶）的局部坐标里，本地 +x（东）是牌面朝向，随镜头距离的放大在着色器里
// （SignalLights 的 uSignalScale），牌子往下挂的距离也放在按实例的 aSlot 里一起放大，放大后不与杆顶的灯头相交。
// 实物约 1.9 m × 0.55 m 的条形屏，一行七个字。

/** 牌面的仰角：与灯面一样斜向上，从俯视的游戏镜头里看得清字。 */
const BOARD_TILT = (45 * Math.PI) / 180;
export const BOARD = { width: 4.4, height: 1.3, depth: 0.25 } as const;
/** 挂在灯杆上时牌子顶边在杆顶以下多少（按单元间距计）：让开杆顶柱式灯头的灯箱（约 1.1）。 */
export const BOARD_DROP_ON_POLE = 1.6;
/** 单独立柱时牌子顶边在柱顶以下多少（按单元间距计）。 */
export const BOARD_DROP_ON_POST = 0.1;
/** 单独立柱的高度（米）。 */
export const BOARD_POST_HEIGHT = 4.5;

/** 牌面坐标系：x 是驾驶员的右侧，y 是牌面上的"上"，z 是牌面法向；原点在牌子顶边中点前方一点。 */
function boardBasis(): Matrix4 {
  const c = Math.cos(BOARD_TILT);
  const s = Math.sin(BOARD_TILT);
  const x = new Vector3().copy(THREE_NORTH);
  const y = new Vector3().copy(THREE_EAST).multiplyScalar(-s).addScaledVector(THREE_UP, c);
  const z = new Vector3().copy(THREE_EAST).multiplyScalar(c).addScaledVector(THREE_UP, s);
  const at = new Vector3()
    .copy(THREE_UP)
    .multiplyScalar(-(BOARD.height / 2) * c)
    .addScaledVector(THREE_EAST, 0.35 + (BOARD.height / 2) * s);
  return new Matrix4().makeBasis(x, y, z).setPosition(at);
}

export function boardHousingGeometry(): BufferGeometry {
  return new BoxGeometry(BOARD.width, BOARD.height, BOARD.depth).applyMatrix4(boardBasis());
}

export function boardFaceGeometry(): BufferGeometry {
  return new PlaneGeometry(BOARD.width - 0.2, BOARD.height - 0.2).translate(0, 0, BOARD.depth / 2 + 0.01).applyMatrix4(boardBasis());
}

/** 牌面贴图：黑底、琥珀色点阵字"直行进入待行区"，乘上按实例的颜色（亮时白色，暗时深灰）。 */
export function infoBoardTexture(): CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#050505';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#ffb020';
  g.font = 'bold 64px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('直行进入待行区', w / 2, h / 2 + 2, w - 24);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  return t;
}
