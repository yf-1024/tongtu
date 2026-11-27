import type { CanvasTexture } from 'three';
import { TRUCK_TYPES, VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { FONT, SIGN_TEXTURE_SIZE as SIZE, ring, slash, speedLimitTexture, toTexture } from './signTextures';

// 按车型的路段标志（docs/modules/junction-signs.md"限速标志""限行标志"）：几块标志横排在一张贴图上，
// 需要辅助标志的画在那块标志下面（GB 5768.2-2022 第 5.8、5.9 条禁令标志，GB 5768.5-2017 第 6.4 条"除小客车外"）。

/** 一张拼好的标志贴图和它的宽、高（以一块标志的边长为 1）：精灵按它定大小，拼起来的每块圆牌与单独一块一样大。 */
export interface SignSheet {
  readonly texture: CanvasTexture;
  readonly width: number;
  readonly height: number;
}

/** 辅助标志的高度与一块标志边长之比。 */
const PLATE_RATIO = 0.42;

/** 限行标志的一块：禁止载货汽车驶入（禁 9）或禁止大型载客汽车驶入（禁 7），plate 是下面的辅助标志文字。 */
export interface BanSignPart {
  readonly kind: 'truck' | 'bus';
  readonly plate: string | null;
}

/** 限行车型掩码对应的标志：货车两种都禁时不加辅助标志，只禁一种时加"小型"/"大型"；大客车另立一块。 */
export function banSignParts(mask: number): BanSignPart[] {
  const out: BanSignPart[] = [];
  const trucks = mask & TRUCK_TYPES;
  if (trucks === TRUCK_TYPES) out.push({ kind: 'truck', plate: null });
  else if (trucks === 1 << VEHICLE_SMALL_TRUCK) out.push({ kind: 'truck', plate: '小型' });
  else if (trucks === 1 << VEHICLE_TRUCK) out.push({ kind: 'truck', plate: '大型' });
  if (mask & (1 << VEHICLE_BUS)) out.push({ kind: 'bus', plate: null });
  return out;
}

/** 限行标志的贴图。 */
export function vehicleBanSheet(mask: number): SignSheet {
  return sheet(banSignParts(mask).map((p) => ({ draw: (g: CanvasRenderingContext2D) => drawBan(g, p.kind), plate: p.plate })));
}

/** 路段限速和"除小客车外"的限速并排：左边是路段限速，右边下面带辅助标志。 */
export function speedPairSheet(kmh: number, otherKmh: number): SignSheet {
  const limit = (v: number) => (g: CanvasRenderingContext2D) => {
    const t = speedLimitTexture(v);
    g.drawImage(t.image as HTMLCanvasElement, 0, 0);
    t.dispose();
  };
  return sheet([
    { draw: limit(kmh), plate: null },
    { draw: limit(otherKmh), plate: '除小客车外' },
  ]);
}

interface SheetPart {
  /** 在 SIZE × SIZE 的格子里画一块标志（原点是格子左上角）。 */
  readonly draw: (g: CanvasRenderingContext2D) => void;
  readonly plate: string | null;
}

function sheet(parts: readonly SheetPart[]): SignSheet {
  const plateH = Math.round(SIZE * PLATE_RATIO);
  const anyPlate = parts.some((p) => p.plate !== null);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE * Math.max(1, parts.length);
  canvas.height = SIZE + (anyPlate ? plateH : 0);
  const g = canvas.getContext('2d')!;
  parts.forEach((p, i) => {
    g.save();
    g.translate(i * SIZE, 0);
    p.draw(g);
    if (p.plate !== null) drawPlate(g, p.plate, SIZE, plateH);
    g.restore();
  });
  return { texture: toTexture(canvas), width: canvas.width / SIZE, height: canvas.height / SIZE };
}

/** 辅助标志：白底黑边黑字的长方形，在格子下面。 */
function drawPlate(g: CanvasRenderingContext2D, text: string, w: number, h: number): void {
  const x = 6;
  const y = SIZE + 2;
  const pw = w - 12;
  const ph = h - 4;
  g.fillStyle = '#ffffff';
  g.fillRect(x, y, pw, ph);
  g.strokeStyle = '#111111';
  g.lineWidth = 3;
  g.strokeRect(x, y, pw, ph);
  g.fillStyle = '#111111';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const size = Math.min(ph * 0.7, (pw * 0.9) / text.length);
  g.font = `bold ${Math.round(size)}px ${FONT}`;
  g.fillText(text, x + pw / 2, y + ph / 2 + size * 0.05);
}

/** 白底红圈里画车的侧影（车头朝左），再压一道红斜杠。 */
function drawBan(g: CanvasRenderingContext2D, kind: 'truck' | 'bus'): void {
  const { c, r } = ring(g);
  g.fillStyle = '#111111';
  const w = r * 1.5;
  const left = c - w / 2;
  const bottom = c + r * 0.3;
  const wheel = r * 0.13;
  if (kind === 'truck') {
    // 驾驶室在左、货箱在右
    const cabW = w * 0.28;
    g.fillRect(left, bottom - r * 0.55, cabW, r * 0.55);
    g.fillRect(left + cabW + r * 0.05, bottom - r * 0.8, w - cabW - r * 0.05, r * 0.8);
    for (const x of [left + cabW * 0.5, left + w * 0.62, left + w * 0.85]) disc(g, x, bottom + wheel * 0.6, wheel);
  } else {
    // 车身一个长方形，上面一排白色车窗
    g.fillRect(left, bottom - r * 0.75, w, r * 0.75);
    g.fillStyle = '#ffffff';
    const winH = r * 0.22;
    const n = 4;
    const gap = r * 0.06;
    const winW = (w - gap * (n + 1)) / n;
    for (let i = 0; i < n; i++) g.fillRect(left + gap + i * (winW + gap), bottom - r * 0.65, winW, winH);
    g.fillStyle = '#111111';
    for (const x of [left + w * 0.2, left + w * 0.8]) disc(g, x, bottom + wheel * 0.6, wheel);
  }
  slash(g, c, r);
}

function disc(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}
