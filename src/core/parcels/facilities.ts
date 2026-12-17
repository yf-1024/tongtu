import type { FacilityKind, ParcelFacility } from './types';

// 公共设施的规模档（docs/design/zoning.md"三种放法"）。
// GB 50180-2018 附录 C 的原文没有收进 docs/standards，下面的用地面积、容积率、限高全是暂定值（source 为 null）；
// 拿到原文后在这里替换数值并填写 source。

export interface FacilityScale {
  /** 规模档 id，存进标记点。 */
  readonly id: string;
  readonly label: string;
  /** 用地面积（米²）：放设施时切出的子地块面积。 */
  readonly landArea: number;
  readonly far: number;
  /** 限高（米）。 */
  readonly height: number;
  /** 有国标依据时写出处；暂定值为 null。 */
  readonly source: string | null;
}

export interface FacilitySpec {
  readonly name: string;
  readonly scales: readonly FacilityScale[];
}

export const FACILITY_KINDS: readonly FacilityKind[] = ['primary', 'middle', 'hospital', 'government', 'police', 'fire'];

export const FACILITIES: Readonly<Record<FacilityKind, FacilitySpec>> = {
  primary: {
    name: '小学',
    scales: [
      { id: '24', label: '24 班', landArea: 12000, far: 0.8, height: 24, source: null },
      { id: '36', label: '36 班', landArea: 17000, far: 0.8, height: 24, source: null },
    ],
  },
  middle: {
    name: '初中',
    scales: [
      { id: '24', label: '24 班', landArea: 15000, far: 0.8, height: 24, source: null },
      { id: '36', label: '36 班', landArea: 21000, far: 0.8, height: 24, source: null },
    ],
  },
  hospital: {
    name: '医院',
    scales: [
      { id: 'community', label: '社区医院', landArea: 6000, far: 1.2, height: 24, source: null },
      { id: 'general', label: '综合医院 300 床', landArea: 30000, far: 1.5, height: 50, source: null },
    ],
  },
  government: {
    name: '政务中心',
    scales: [
      { id: 'street', label: '街道级', landArea: 4000, far: 1.5, height: 24, source: null },
      { id: 'district', label: '区级', landArea: 9000, far: 2.0, height: 36, source: null },
    ],
  },
  police: {
    name: '派出所',
    scales: [
      { id: 'standard', label: '标准', landArea: 2500, far: 1.2, height: 18, source: null },
      { id: 'large', label: '大型', landArea: 4000, far: 1.2, height: 18, source: null },
    ],
  },
  fire: {
    name: '消防站',
    scales: [
      { id: 'level2', label: '二级普通站', landArea: 3600, far: 0.7, height: 18, source: null },
      { id: 'level1', label: '一级普通站', landArea: 4800, far: 0.7, height: 18, source: null },
    ],
  },
};

export function isFacilityKind(x: unknown): x is FacilityKind {
  return typeof x === 'string' && x in FACILITIES;
}

/** 设施的规模档；id 不存在时为 undefined。 */
export function facilityScale(f: ParcelFacility): FacilityScale | undefined {
  return FACILITIES[f.kind].scales.find((s) => s.id === f.scale);
}

export function facilityName(f: ParcelFacility): string {
  return `${FACILITIES[f.kind].name}（${facilityScale(f)?.label ?? f.scale}）`;
}
