import type { HeadlessGame } from '../../api/headless';
import type { ProbeContext } from '../measureProbe';

// 示例探针：对照试算。跑到稳态，复制一份，只在其中一份里改信号，两份各再跑一段时间，比较各信号路口的平均延误。
//   node scripts/measure.mjs --scene corridor --demand 300 --probe src/sim/probes/signalCompare.ts --probe-args warm=600,seconds=600
// --probe-args：warm 稳态前先跑的秒数（默认 600）；seconds 复制后各自再跑的秒数（默认 600）；
//   change 改信号的方式：greenWave（默认，把全部信号路口按 x、y 顺序生成绿波）或 unsignalized（把 node 指定的路口改成无信号）；
//   speed 绿波车速 km/h（默认 40）；node 路口编号（change=unsignalized 时用）。
// 延误取跑完时接口 junctions 查询的值（滑动平均，口径同路口面板）。

interface Row {
  readonly id: number;
  readonly label: string;
  readonly delaySeconds: number | null;
}

async function signalDelays(game: HeadlessGame): Promise<Row[]> {
  const r = await game.api.call('junctions', { control: 'signal', sort: 'id', limit: 1000 });
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('；'));
  return (r.value as { items: Row[] }).items.map(({ id, label, delaySeconds }) => ({ id, label, delaySeconds }));
}

const mean = (xs: readonly number[]): number | null => (xs.length === 0 ? null : Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100);

export default async function signalCompare({ game, args }: ProbeContext): Promise<unknown> {
  const warm = Number(args.warm ?? 600);
  const seconds = Number(args.seconds ?? 600);
  game.run(warm);
  const changed = game.fork();

  const change = args.change ?? 'greenWave';
  const signals = await signalDelays(changed);
  let applied;
  if (change === 'greenWave') {
    // 按沿线位置排序：先 x 后 y，走廊场景里就是行进顺序
    const pos = new Map<number, { x: number; y: number }>();
    for (const { id } of signals) {
      const n = changed.network.getNode(id)!;
      pos.set(id, { x: n.position.x, y: n.position.y });
    }
    const ids = signals.map((s) => s.id).sort((a, b) => pos.get(a)!.x - pos.get(b)!.x || pos.get(a)!.y - pos.get(b)!.y);
    applied = await changed.api.apply('greenWave', { ids, speedKmh: Number(args.speed ?? 40) });
  } else if (change === 'unsignalized') {
    applied = await changed.api.apply('setJunctionControl', { id: Number(args.node), kind: 'unsignalized' });
  } else {
    throw new Error(`change 只支持 greenWave、unsignalized：${change}`);
  }
  if (!applied.ok) throw new Error(applied.errors.map((e) => e.message).join('；'));

  game.run(seconds);
  changed.run(seconds);

  const base = await signalDelays(game);
  const after = await signalDelays(changed);
  const afterById = new Map(after.map((r) => [r.id, r.delaySeconds]));
  const rows = base.map((b) => {
    const a = afterById.get(b.id) ?? null;
    return { id: b.id, label: b.label, base: b.delaySeconds, changed: a, diff: b.delaySeconds === null || a === null ? null : Math.round((a - b.delaySeconds) * 100) / 100 };
  });
  const both = rows.filter((r) => r.diff !== null);
  const [ob, oc] = await Promise.all([game.api.call('overview'), changed.api.call('overview')]);
  const trips = (r: typeof ob) => (r.ok ? (r.value as { completedTrips: number }).completedTrips : null);
  return {
    time: Math.round(game.time * 10) / 10,
    change,
    meanDelay: { base: mean(both.map((r) => r.base!)), changed: mean(both.map((r) => r.changed!)) },
    completedTrips: { base: trips(ob), changed: trips(oc) },
    junctions: rows,
  };
}
