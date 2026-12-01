import type { ApproachSign, JunctionControl, Movement, SignalPhase, SignalPlan } from './types';

// 存档里路口控制（RoadNode.control）的读取：只查结构和类型，取值范围由 validateNetwork 检查。

type Fail = (msg: string) => never;

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function num(x: unknown, what: string, fail: Fail): number {
  if (typeof x !== 'number' || !Number.isFinite(x)) return fail(`${what} 不是有限数字`);
  return x;
}

function arr(x: unknown, what: string, fail: Fail): unknown[] {
  if (!Array.isArray(x)) return fail(`${what} 不是数组`);
  return x as unknown[];
}

function movement(x: unknown, fail: Fail): Movement {
  if (!isObject(x)) return fail('流向不是对象');
  return { from: num(x['from'], 'movement.from', fail), to: num(x['to'], 'movement.to', fail) };
}

function phase(x: unknown, fail: Fail): SignalPhase {
  if (!isObject(x)) return fail('相位不是对象');
  const out: { movements: Movement[]; green: number; minGreen?: number } = {
    movements: arr(x['movements'], 'phase.movements', fail).map((m) => movement(m, fail)),
    green: num(x['green'], 'phase.green', fail),
  };
  if (x['minGreen'] !== undefined) out.minGreen = num(x['minGreen'], 'phase.minGreen', fail);
  return out;
}

function plan(x: unknown, fail: Fail): SignalPlan {
  if (!isObject(x)) return fail('配时方案不是对象');
  const out: {
    phases: SignalPhase[];
    offset: number;
    actuated?: boolean;
    controlledRight?: number[];
    waitingZones?: number[];
    straightWaitingZones?: number[];
    yellow?: number;
    allRed?: number;
  } = {
    phases: arr(x['phases'], 'plan.phases', fail).map((p) => phase(p, fail)),
    offset: num(x['offset'], 'plan.offset', fail),
  };
  if (x['actuated'] !== undefined) {
    if (typeof x['actuated'] !== 'boolean') fail('plan.actuated 不是布尔值');
    out.actuated = x['actuated'] as boolean;
  }
  if (x['yellow'] !== undefined) out.yellow = num(x['yellow'], 'plan.yellow', fail);
  if (x['allRed'] !== undefined) out.allRed = num(x['allRed'], 'plan.allRed', fail);
  if (x['controlledRight'] !== undefined) {
    out.controlledRight = arr(x['controlledRight'], 'plan.controlledRight', fail).map((v) => num(v, 'plan.controlledRight', fail));
  }
  if (x['waitingZones'] !== undefined) {
    out.waitingZones = arr(x['waitingZones'], 'plan.waitingZones', fail).map((v) => num(v, 'plan.waitingZones', fail));
  }
  if (x['straightWaitingZones'] !== undefined) {
    out.straightWaitingZones = arr(x['straightWaitingZones'], 'plan.straightWaitingZones', fail).map((v) =>
      num(v, 'plan.straightWaitingZones', fail),
    );
  }
  return out;
}

function sign(x: unknown, fail: Fail): ApproachSign {
  if (!isObject(x)) return fail('让行标志不是对象');
  const s = x['sign'];
  if (s !== 'yield' && s !== 'stop') return fail(`让行标志的种类 ${String(s)} 不合法`);
  return { approach: num(x['approach'], 'sign.approach', fail), sign: s };
}

export function parseControl(x: unknown, fail: Fail): JunctionControl {
  if (!isObject(x)) return fail('路口控制不是对象');
  if (x['kind'] === 'signal') return x['plan'] === undefined ? { kind: 'signal' } : { kind: 'signal', plan: plan(x['plan'], fail) };
  if (x['kind'] === 'unsignalized') {
    return { kind: 'unsignalized', signs: arr(x['signs'], 'control.signs', fail).map((s) => sign(s, fail)) };
  }
  return fail(`路口控制的种类 ${String(x['kind'])} 不合法`);
}
