import { MOTOR_TYPE_COUNT } from '../../core/vehicleTypes';
import type { ObjectSpec } from '../schema';
import type { RuntimeHost, RuntimeSettings } from '../types';

// 运行设置：出行率、倍速、步行和自行车倍数、交通组成、快进。不是路网数据，不进撤销栈，不能撤销。

export const RUNTIME_ACTION = {
  name: 'setRuntime',
  title: '改运行设置',
  params: {
    type: 'object',
    description: '改模拟的运行设置，只改给出的项；预览只返回改后的值，不生效',
    fields: {
      demandPerMinute: { type: 'number', min: 0, max: 3000, unit: '辆/分钟', description: '出行率', optional: true },
      speed: {
        type: 'enum',
        values: ['0', '1', '2', '4', '6'],
        valueNotes: { '0': '暂停' },
        description: '模拟倍速',
        optional: true,
      },
      walkMultiplier: { type: 'number', min: 0, max: 5, description: '步行倍数：步行出行率 = 倍数 × 出行率；步行出行关闭（&pedestrians=off）时不能设', optional: true },
      bikeMultiplier: { type: 'number', min: 0, max: 5, description: '自行车倍数：自行车出行率 = 倍数 × 出行率；自行车关闭（&bikes=off）时不能设', optional: true },
      vehicleMixPercent: {
        type: 'array',
        items: { type: 'integer', min: 0, max: 100, description: '一种车型占的百分比' },
        maxItems: MOTOR_TYPE_COUNT,
        description: '交通组成：小客车、小货车、大货车、大客车各占的整数百分比，共 4 项，和为 100；只影响之后生成的出行',
        optional: true,
      },
      fastForwardSeconds: {
        type: 'number',
        min: 0,
        max: 7200,
        unit: '模拟秒',
        description: '不按真实时间限速快进这么多模拟秒，约 240 倍速；设置其他项之后执行，推进完成才返回；页面在后台时不推进',
        optional: true,
      },
    },
  } satisfies ObjectSpec,
  returns: '{ before, after }：改前、改后的运行设置（demandPerMinute、speed、walkMultiplier、bikeMultiplier、vehicleMixPercent、time）',
} as const;

export interface RuntimeArgs {
  demandPerMinute?: number;
  speed?: '0' | '1' | '2' | '4' | '6';
  walkMultiplier?: number;
  bikeMultiplier?: number;
  vehicleMixPercent?: number[];
  fastForwardSeconds?: number;
}

/** 改后的设置（不生效）。快进只改 time，预览时不推进，time 保持不变。 */
export function previewRuntime(before: RuntimeSettings, a: RuntimeArgs): RuntimeSettings {
  return {
    demandPerMinute: a.demandPerMinute ?? before.demandPerMinute,
    speed: a.speed === undefined ? before.speed : (Number(a.speed) as RuntimeSettings['speed']),
    walkMultiplier: a.walkMultiplier ?? before.walkMultiplier,
    bikeMultiplier: a.bikeMultiplier ?? before.bikeMultiplier,
    vehicleMixPercent: a.vehicleMixPercent ?? before.vehicleMixPercent,
    time: before.time,
  };
}

/** 设置不可用的原因；可用返回 null。 */
export function runtimeProblems(before: RuntimeSettings, a: RuntimeArgs): string[] {
  const out: string[] = [];
  if (a.walkMultiplier !== undefined && before.walkMultiplier === null) out.push('步行出行已关闭，不能设 walkMultiplier');
  if (a.bikeMultiplier !== undefined && before.bikeMultiplier === null) out.push('自行车出行已关闭，不能设 bikeMultiplier');
  if (a.vehicleMixPercent !== undefined) {
    if (a.vehicleMixPercent.length !== MOTOR_TYPE_COUNT) out.push(`vehicleMixPercent 要 ${MOTOR_TYPE_COUNT} 项，收到 ${a.vehicleMixPercent.length} 项`);
    else if (a.vehicleMixPercent.reduce((s, x) => s + x, 0) !== 100) out.push('vehicleMixPercent 的和要等于 100');
  }
  if (Object.values(a).every((v) => v === undefined)) out.push('没有要改的项');
  return out;
}

export async function applyRuntime(host: RuntimeHost, a: RuntimeArgs): Promise<RuntimeSettings> {
  if (a.demandPerMinute !== undefined) host.setDemandPerMinute(a.demandPerMinute);
  if (a.speed !== undefined) host.setSpeed(Number(a.speed) as RuntimeSettings['speed']);
  if (a.walkMultiplier !== undefined) host.setWalkMultiplier(a.walkMultiplier);
  if (a.bikeMultiplier !== undefined) host.setBikeMultiplier(a.bikeMultiplier);
  if (a.vehicleMixPercent !== undefined) host.setVehicleMix(a.vehicleMixPercent);
  if (a.fastForwardSeconds !== undefined && a.fastForwardSeconds > 0) await host.fastForward(a.fastForwardSeconds);
  return host.get();
}
