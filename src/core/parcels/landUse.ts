import type { Intensity, LandUse, ParcelMarker } from './types';

// 用地性质和强度档（docs/design/zoning.md"三种放法""指标和建筑"）。

export const LAND_USES: readonly LandUse[] = ['residential', 'commercial', 'office', 'industrial', 'green', 'mixed'];
export const INTENSITIES: readonly Intensity[] = ['low', 'mid', 'high'];

export const LAND_USE_NAMES: Readonly<Record<LandUse, string>> = {
  residential: '居住',
  commercial: '商业',
  office: '办公',
  industrial: '工业',
  green: '绿地',
  mixed: '商住混合',
};

/** 对应的用地分类（自然资发〔2023〕234 号）。 */
export const LAND_USE_CODES: Readonly<Record<LandUse, string>> = {
  residential: '0701 城镇住宅用地',
  commercial: '0901 商业用地',
  office: '0902 商务金融用地',
  industrial: '1001 工业用地、1101 物流仓储用地',
  green: '14 绿地与开敞空间用地',
  mixed: '0701 与 0901 混合用地',
};

export const INTENSITY_NAMES: Readonly<Record<Intensity, string>> = { low: '低', mid: '中', high: '高' };

/** 一个强度档的指标。容积率取 farMin～farMax，选档时取 farMax；限高、建筑密度上限、绿地率下限各一个值。 */
export interface IntensitySpec {
  /** 档的说明，如"多层Ⅰ类"。 */
  readonly label: string;
  readonly farMin: number;
  readonly farMax: number;
  /** 建筑密度上限（0～1）。 */
  readonly coverageMax: number;
  /** 绿地率下限（0～1）。 */
  readonly greenMin: number;
  /** 限高（米）。 */
  readonly height: number;
  /** 有国标依据时写出处；暂定值为 null。 */
  readonly source: string | null;
}

const GB50180 = 'GB 50180-2018 表 4.0.2';

/** 居住：GB 50180-2018 表 4.0.2，Ⅲ、Ⅳ、Ⅴ 气候区的多层Ⅰ类、高层Ⅰ类、高层Ⅱ类。 */
const RESIDENTIAL: Readonly<Record<Intensity, IntensitySpec>> = {
  low: { label: '多层Ⅰ类', farMin: 1.3, farMax: 1.6, coverageMax: 0.32, greenMin: 0.3, height: 27, source: GB50180 },
  mid: { label: '高层Ⅰ类', farMin: 2.2, farMax: 2.8, coverageMax: 0.22, greenMin: 0.35, height: 54, source: GB50180 },
  high: { label: '高层Ⅱ类', farMin: 2.9, farMax: 3.1, coverageMax: 0.22, greenMin: 0.35, height: 80, source: GB50180 },
};

/** 非居住地块没有对应的国标强度表，下面全是暂定值。 */
const PROVISIONAL: Readonly<Record<Exclude<LandUse, 'residential' | 'mixed'>, Readonly<Record<Intensity, IntensitySpec>>>> = {
  commercial: {
    low: { label: '暂定', farMin: 1.0, farMax: 1.5, coverageMax: 0.5, greenMin: 0.15, height: 24, source: null },
    mid: { label: '暂定', farMin: 2.0, farMax: 3.0, coverageMax: 0.45, greenMin: 0.2, height: 50, source: null },
    high: { label: '暂定', farMin: 3.5, farMax: 5.0, coverageMax: 0.4, greenMin: 0.2, height: 100, source: null },
  },
  office: {
    low: { label: '暂定', farMin: 1.0, farMax: 1.5, coverageMax: 0.4, greenMin: 0.2, height: 24, source: null },
    mid: { label: '暂定', farMin: 2.0, farMax: 3.0, coverageMax: 0.35, greenMin: 0.25, height: 60, source: null },
    high: { label: '暂定', farMin: 4.0, farMax: 6.0, coverageMax: 0.35, greenMin: 0.25, height: 150, source: null },
  },
  industrial: {
    low: { label: '暂定', farMin: 0.6, farMax: 0.8, coverageMax: 0.45, greenMin: 0.15, height: 15, source: null },
    mid: { label: '暂定', farMin: 1.0, farMax: 1.2, coverageMax: 0.5, greenMin: 0.15, height: 24, source: null },
    high: { label: '暂定', farMin: 1.5, farMax: 2.0, coverageMax: 0.55, greenMin: 0.15, height: 36, source: null },
  },
  green: {
    low: { label: '暂定', farMin: 0, farMax: 0.01, coverageMax: 0.01, greenMin: 0.8, height: 8, source: null },
    mid: { label: '暂定', farMin: 0, farMax: 0.02, coverageMax: 0.02, greenMin: 0.7, height: 10, source: null },
    high: { label: '暂定', farMin: 0, farMax: 0.05, coverageMax: 0.05, greenMin: 0.65, height: 15, source: null },
  },
};

/** 商住混合：容积率、限高、绿地率沿用居住的档，建筑密度上限放宽（暂定）。 */
const MIXED: Readonly<Record<Intensity, IntensitySpec>> = {
  low: { ...RESIDENTIAL.low, label: '暂定', coverageMax: 0.35, source: null },
  mid: { ...RESIDENTIAL.mid, label: '暂定', coverageMax: 0.3, source: null },
  high: { ...RESIDENTIAL.high, label: '暂定', coverageMax: 0.3, source: null },
};

export function intensitySpec(use: LandUse, intensity: Intensity): IntensitySpec {
  if (use === 'residential') return RESIDENTIAL[intensity];
  if (use === 'mixed') return MIXED[intensity];
  return PROVISIONAL[use][intensity];
}

/** 商住混合默认的商业建筑面积占比。 */
export const DEFAULT_COMMERCIAL_SHARE = 0.2;
/** 容积率、限高、商业占比手动改的范围：游戏接口和面板的入口限制，不是规范值。 */
export const FAR_RANGE = { min: 0, max: 20 } as const;
export const HEIGHT_RANGE = { min: 3, max: 500 } as const;
export const SHARE_RANGE = { min: 0.05, max: 0.95 } as const;

/** 刷用地时写进标记点的字段。 */
export type Zoning = Pick<ParcelMarker, 'use' | 'intensity' | 'far' | 'height' | 'commercialShare'>;

/** 按性质和档取默认指标；商住混合带商业占比（不给时取默认值）。 */
export function zoningOf(use: LandUse, intensity: Intensity, commercialShare?: number): Zoning {
  const spec = intensitySpec(use, intensity);
  return {
    use,
    intensity,
    far: spec.farMax,
    height: spec.height,
    ...(use === 'mixed' ? { commercialShare: commercialShare ?? DEFAULT_COMMERCIAL_SHARE } : {}),
  };
}

/** 地上建筑面积（米²）：地块面积 × 容积率；商住混合按占比分成商业和住宅。 */
export function floorArea(m: Pick<ParcelMarker, 'use' | 'far' | 'commercialShare'>, parcelArea: number): { total: number; commercial: number; residential: number } {
  const total = parcelArea * m.far;
  if (m.use === 'mixed') {
    const commercial = total * m.commercialShare!;
    return { total, commercial, residential: total - commercial };
  }
  return { total, commercial: m.use === 'commercial' ? total : 0, residential: m.use === 'residential' ? total : 0 };
}

/** 容积率、限高超出所在档上限时的提示（只提示，不拒绝）。 */
export function indicatorWarnings(m: Pick<ParcelMarker, 'use' | 'intensity' | 'far' | 'height'>): string[] {
  const spec = intensitySpec(m.use, m.intensity);
  const where = spec.source ? `${spec.label}上限，${spec.source}` : `${LAND_USE_NAMES[m.use]}${INTENSITY_NAMES[m.intensity]}档暂定上限`;
  const out: string[] = [];
  if (m.far > spec.farMax + 1e-9) out.push(`容积率 ${round2(m.far)} 超过 ${round2(spec.farMax)}（${where}）`);
  if (m.height > spec.height + 1e-9) out.push(`限高 ${round2(m.height)} m 超过 ${spec.height} m（${where}）`);
  return out;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
