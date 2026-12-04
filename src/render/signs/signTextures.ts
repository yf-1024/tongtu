import { CanvasTexture, SRGBColorSpace } from 'three';

// 交通标志的贴图，按 GB 5768.2 的样式：禁令标志白底、红圈、红斜杠、黑色图形；限速标志白底红圈黑字；
// 减速让行是红边白底的倒三角、黑字"让"，停车让行是红色八角形、白字"停"。信号灯的箭头灯也在这里。
// 用 canvas 现画，不引入图片资源。

export const SIGN_TEXTURE_SIZE = 128;
const SIZE = SIGN_TEXTURE_SIZE;
const RED = '#d8231f';

export function makeCanvas(): { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  return { canvas, g: canvas.getContext('2d')! };
}

export function toTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** 白底红圈；返回圆心和内圈半径。 */
export function ring(g: CanvasRenderingContext2D): { c: number; r: number } {
  const c = SIZE / 2;
  const outer = SIZE / 2 - 2;
  const width = outer * 0.2;
  g.beginPath();
  g.arc(c, c, outer, 0, Math.PI * 2);
  g.fillStyle = RED;
  g.fill();
  g.beginPath();
  g.arc(c, c, outer - width, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  return { c, r: outer - width };
}

/** 红斜杠：左上到右下，压在图形上面。 */
export function slash(g: CanvasRenderingContext2D, c: number, r: number): void {
  const d = r * Math.SQRT1_2;
  g.beginPath();
  g.moveTo(c - d, c - d);
  g.lineTo(c + d, c + d);
  g.strokeStyle = RED;
  g.lineWidth = r * 0.22;
  g.lineCap = 'butt';
  g.stroke();
}

/** dir 是箭头指向的单位向量；wing 是箭头两翼相对 size 的宽度系数。 */
function arrowHead(g: CanvasRenderingContext2D, tipX: number, tipY: number, dirX: number, dirY: number, size: number, wing: number, color: string): void {
  const nx = -dirY;
  const ny = dirX;
  g.beginPath();
  g.moveTo(tipX, tipY);
  g.lineTo(tipX - dirX * size + nx * size * wing, tipY - dirY * size + ny * size * wing);
  g.lineTo(tipX - dirX * size - nx * size * wing, tipY - dirY * size - ny * size * wing);
  g.closePath();
  g.fillStyle = color;
  g.fill();
}

/** 禁止左转：竖直向上的箭杆，向左弯成水平，箭头指向左。 */
export function noLeftTurnTexture(): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const { c, r } = ring(g);
  const w = r * 0.2;
  g.strokeStyle = '#111111';
  g.lineWidth = w;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(c + r * 0.25, c + r * 0.75);
  g.lineTo(c + r * 0.25, c - r * 0.05);
  g.arcTo(c + r * 0.25, c - r * 0.3, c, c - r * 0.3, r * 0.25);
  g.lineTo(c - r * 0.35, c - r * 0.3);
  g.stroke();
  arrowHead(g, c - r * 0.72, c - r * 0.3, -1, 0, r * 0.4, 0.75, '#111111');
  slash(g, c, r);
  return toTexture(canvas);
}

/** 禁止掉头：箭杆向上，绕成半圆向左下回转，箭头朝下。 */
export function noUturnTexture(): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const { c, r } = ring(g);
  const w = r * 0.2;
  const turnR = r * 0.3;
  const right = c + r * 0.3;
  const left = right - turnR * 2;
  const top = c - r * 0.2;
  g.strokeStyle = '#111111';
  g.lineWidth = w;
  g.beginPath();
  g.moveTo(right, c + r * 0.75);
  g.lineTo(right, top);
  g.arc(right - turnR, top, turnR, 0, Math.PI, true);
  g.lineTo(left, c + r * 0.15);
  g.stroke();
  arrowHead(g, left, c + r * 0.55, 0, 1, r * 0.4, 0.75, '#111111');
  slash(g, c, r);
  return toTexture(canvas);
}

/** 限速标志：白底红圈，中间黑色数字。 */
export function speedLimitTexture(kmh: number): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const { c, r } = ring(g);
  const text = String(kmh);
  g.fillStyle = '#111111';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const size = text.length >= 3 ? r * 0.95 : r * 1.2;
  g.font = `bold ${Math.round(size)}px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`;
  g.fillText(text, c, c + size * 0.05);
  return toTexture(canvas);
}

export const FONT = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

/** 减速让行：倒三角，红色宽边、白底、黑字"让"。 */
export function yieldSignTexture(): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const tri = (inset: number) => {
    // 倒三角：上边水平，尖朝下；inset 是向内收的距离（按边的法向近似）
    const top = 10 + inset;
    const half = SIZE / 2 - 4 - inset * 1.73;
    g.beginPath();
    g.moveTo(SIZE / 2 - half, top);
    g.lineTo(SIZE / 2 + half, top);
    g.lineTo(SIZE / 2, top + half * 1.73);
    g.closePath();
  };
  tri(0);
  g.fillStyle = RED;
  g.fill();
  tri(12);
  g.fillStyle = '#ffffff';
  g.fill();
  g.fillStyle = '#111111';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold 34px ${FONT}`;
  g.fillText('让', SIZE / 2, 50);
  return toTexture(canvas);
}

/** 辅助标志"让行人"（GB 5768.2-2022 第 12 章）：白底、黑字、黑边框的横向矩形，宽高比 2:1，挂在减速让行、停车让行标志下面。 */
export function pedestrianAuxTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE / 2;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#111111';
  g.fillRect(2, 2, SIZE - 4, SIZE / 2 - 4);
  g.fillStyle = '#ffffff';
  g.fillRect(6, 6, SIZE - 12, SIZE / 2 - 12);
  g.fillStyle = '#111111';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold 30px ${FONT}`;
  g.fillText('让行人', SIZE / 2, SIZE / 4 + 1);
  return toTexture(canvas);
}

/** 停车让行：红色八角形，白色细边，白字"停"。 */
export function stopSignTexture(): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const octagon = (r: number) => {
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i * Math.PI) / 4;
      const x = SIZE / 2 + r * Math.cos(a);
      const y = SIZE / 2 + r * Math.sin(a);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
  };
  octagon(SIZE / 2 - 2);
  g.fillStyle = '#ffffff';
  g.fill();
  octagon(SIZE / 2 - 7);
  g.fillStyle = RED;
  g.fill();
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold 60px ${FONT}`;
  g.fillText('停', SIZE / 2, SIZE / 2 + 3);
  return toTexture(canvas);
}

export type LampArrow = 'left' | 'straight' | 'right';

/**
 * 信号灯的箭头灯：黑色圆盘、白色箭头，圆盘外透明。材质颜色（按实例的灯色）乘上贴图，箭头就成了绿、黄、红色，圆盘仍是黑的。
 * 箭头朝向是驾驶员看灯面时的方向：直行朝上、左转朝左。
 */
export function signalLampTexture(arrow: LampArrow): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const c = SIZE / 2;
  g.beginPath();
  g.arc(c, c, SIZE / 2 - 2, 0, Math.PI * 2);
  g.fillStyle = '#000000';
  g.fill();
  const r = SIZE / 2 - 2;
  g.strokeStyle = '#ffffff';
  g.lineWidth = r * 0.26;
  g.lineJoin = 'round';
  g.beginPath();
  if (arrow === 'straight') {
    g.moveTo(c, c + r * 0.7);
    g.lineTo(c, c - r * 0.2);
    g.stroke();
    arrowHead(g, c, c - r * 0.75, 0, -1, r * 0.55, 0.7, '#ffffff');
  } else {
    const s = arrow === 'left' ? -1 : 1;
    g.moveTo(c - s * r * 0.15, c + r * 0.7);
    g.lineTo(c - s * r * 0.15, c);
    g.arcTo(c - s * r * 0.15, c - r * 0.3, c + s * r * 0.15, c - r * 0.3, r * 0.3);
    g.lineTo(c + s * r * 0.2, c - r * 0.3);
    g.stroke();
    arrowHead(g, c + s * r * 0.75, c - r * 0.3, s, 0, r * 0.55, 0.7, '#ffffff');
  }
  return toTexture(canvas);
}

/** 黄底黑边的正三角形警告牌底图（GB 5768.2）。 */
function warningTriangle(g: CanvasRenderingContext2D): void {
  const tri = (inset: number) => {
    const bottom = SIZE - 10 - inset;
    const half = SIZE / 2 - 4 - inset * 1.73;
    g.beginPath();
    g.moveTo(SIZE / 2 - half, bottom);
    g.lineTo(SIZE / 2 + half, bottom);
    g.lineTo(SIZE / 2, bottom - half * 1.73);
    g.closePath();
  };
  tri(0);
  g.fillStyle = '#111111';
  g.fill();
  tri(6);
  g.fillStyle = '#f5c400';
  g.fill();
}

/** 车道数变少的一侧（驾驶员看标志时）：右侧车道收掉（向左并入）或左侧车道收掉。 */
export type LaneReductionSide = 'left' | 'right';

/**
 * 注意车道数变少（GB 5768.2 警告标志）：黄底、黑边的正三角形，图形是一条路一侧向里收窄，中间的车道分界线到收窄处结束。
 * 用于快速路时按 GB 51038-2015 第 8.18.3 条改为绿底、白图形、白边（这里画成方牌）。side 是收掉车道的一侧。
 */
export function laneReductionTexture(side: LaneReductionSide, expressway: boolean): CanvasTexture {
  const { canvas, g } = makeCanvas();
  const ink = expressway ? '#ffffff' : '#111111';
  if (expressway) {
    g.fillStyle = '#ffffff';
    g.fillRect(4, 4, SIZE - 8, SIZE - 8);
    g.fillStyle = '#0f7a3c';
    g.fillRect(9, 9, SIZE - 18, SIZE - 18);
  } else {
    warningTriangle(g);
  }
  // 图形按右侧收窄画，左侧收窄时左右镜像
  const c = SIZE / 2;
  const s = side === 'right' ? 1 : -1;
  const bottom = expressway ? SIZE - 24 : SIZE - 26;
  const top = expressway ? 24 : 52;
  const waist = (top + bottom) / 2;
  g.strokeStyle = ink;
  g.lineCap = 'butt';
  g.lineJoin = 'miter';
  g.lineWidth = expressway ? 7 : 6;
  // 不收窄的一侧：直的路边
  g.beginPath();
  g.moveTo(c - s * 18, bottom);
  g.lineTo(c - s * 18, top);
  g.stroke();
  // 收窄的一侧：下半段直，往上斜着收到中间
  g.beginPath();
  g.moveTo(c + s * 18, bottom);
  g.lineTo(c + s * 18, waist);
  g.lineTo(c + s * 2, top + (waist - top) * 0.35);
  g.lineTo(c + s * 2, top);
  g.stroke();
  // 车道分界线：虚线，到收窄处为止
  g.lineWidth = expressway ? 4 : 3.5;
  g.setLineDash([6, 5]);
  g.beginPath();
  g.moveTo(c, bottom);
  g.lineTo(c, waist + 2);
  g.stroke();
  g.setLineDash([]);
  return toTexture(canvas);
}

/** 宽高比 2:1 的指路牌底图：白边、底色框，之后写白字。 */
function guideBoard(color: string): { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE * 2;
  canvas.height = SIZE;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(2, 2, SIZE * 2 - 4, SIZE - 4);
  g.fillStyle = color;
  g.fillRect(8, 8, SIZE * 2 - 16, SIZE - 16);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  return { canvas, g };
}

/** 出口预告牌（绿底白字方牌，宽高比 2:1，GB 5768.2 的指路标志样式）：写"出口"和距离；0 m 的画斜向右下的箭头。 */
export function exitSignTexture(distance: number, left = false): CanvasTexture {
  const { canvas, g } = guideBoard('#0f7a3c');
  g.font = 'bold 52px sans-serif';
  if (distance === 0) {
    g.fillText('出口', left ? SIZE * 1.15 : SIZE * 0.85, SIZE / 2);
    // 斜向右下的箭头：杆加三角箭头；左侧出口水平镜像成斜向左下
    if (left) {
      g.translate(SIZE * 2, 0);
      g.scale(-1, 1);
    }
    g.strokeStyle = '#ffffff';
    g.lineWidth = 12;
    g.lineCap = 'butt';
    g.beginPath();
    g.moveTo(SIZE * 1.55, SIZE * 0.28);
    g.lineTo(SIZE * 1.8, SIZE * 0.53);
    g.stroke();
    g.beginPath();
    g.moveTo(SIZE * 1.9, SIZE * 0.63);
    g.lineTo(SIZE * 1.9 - 34, SIZE * 0.63 - 6);
    g.lineTo(SIZE * 1.9 - 6, SIZE * 0.63 - 34);
    g.closePath();
    g.fill();
  } else {
    g.fillText('出口', SIZE, SIZE * 0.35);
    g.font = 'bold 40px sans-serif';
    g.fillText(distance >= 1000 ? `${distance / 1000} km` : `${distance} m`, SIZE, SIZE * 0.72);
  }
  return toTexture(canvas);
}

/**
 * 对外出入口的指路牌（宽高比 2:1，GB 5768.2 的指路标志样式）：写去往的方向（"往北"等），左侧一个向上的箭头。
 * 高速公路、快速路绿底，其余道路蓝底。
 */
export function borderSignTexture(text: string, green: boolean): CanvasTexture {
  const { canvas, g } = guideBoard(green ? '#0f7a3c' : '#1f4fa8');
  g.font = `bold 56px ${FONT}`;
  g.fillText(text, SIZE * 1.18, SIZE / 2 + 2);
  // 向上的箭头：杆加三角箭头
  g.fillRect(SIZE * 0.36 - 6, SIZE * 0.42, 12, SIZE * 0.38);
  g.beginPath();
  g.moveTo(SIZE * 0.36, SIZE * 0.18);
  g.lineTo(SIZE * 0.36 - 22, SIZE * 0.46);
  g.lineTo(SIZE * 0.36 + 22, SIZE * 0.46);
  g.closePath();
  g.fill();
  return toTexture(canvas);
}

/**
 * 文字加斜箭头的指路牌（宽高比 2:1）：主辅路的地点方向标志"辅路"（蓝底，箭头斜向下，GB 51038-2015 第 8.6.3 条路侧低柱）、
 * 出口标志"出口"（绿底，箭头斜向上，第 9.9 节）。toLeft 时箭头指向左侧、画在牌面左边，文字在右边。
 */
export function guideArrowTexture(text: string, green: boolean, up: boolean, toLeft: boolean): CanvasTexture {
  const { canvas, g } = guideBoard(green ? '#0f7a3c' : '#1f4fa8');
  g.font = `bold 52px ${FONT}`;
  g.fillText(text, toLeft ? SIZE * 1.2 : SIZE * 0.8, SIZE / 2 + 2);
  const cx = toLeft ? SIZE * 0.38 : SIZE * 1.62;
  const cy = SIZE / 2;
  const dx = (toLeft ? -1 : 1) * Math.SQRT1_2;
  const dy = (up ? -1 : 1) * Math.SQRT1_2;
  const half = SIZE * 0.24;
  const head = 30;
  g.strokeStyle = '#ffffff';
  g.lineWidth = 12;
  g.lineCap = 'butt';
  g.beginPath();
  g.moveTo(cx - dx * half, cy - dy * half);
  g.lineTo(cx + dx * (half - head * 0.8), cy + dy * (half - head * 0.8));
  g.stroke();
  arrowHead(g, cx + dx * half, cy + dy * half, dx, dy, head, 0.6, '#ffffff');
  return toTexture(canvas);
}

/** 注意合流（黄底黑边三角警告牌，GB 5768.2）：竖直的主线，一条斜线从左下并入；左侧入口水平镜像，从右下并入。 */
export function mergeWarningTexture(left = false): CanvasTexture {
  const { canvas, g } = makeCanvas();
  if (left) {
    g.translate(SIZE, 0);
    g.scale(-1, 1);
  }
  warningTriangle(g);
  g.strokeStyle = '#111111';
  g.lineWidth = 7;
  g.lineCap = 'butt';
  g.beginPath();
  g.moveTo(SIZE / 2 + 8, SIZE - 28);
  g.lineTo(SIZE / 2 + 8, 52);
  g.stroke();
  g.beginPath();
  g.moveTo(SIZE / 2 - 22, SIZE - 28);
  g.lineTo(SIZE / 2 - 22, SIZE - 52);
  g.lineTo(SIZE / 2 + 8, 62);
  g.stroke();
  return toTexture(canvas);
}
