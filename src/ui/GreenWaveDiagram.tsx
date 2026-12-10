import type { GreenWaveDiagram as Diagram } from '../tools/greenWaveInfo';
import './signal.css';

// 绿波的时距图（docs/modules/green-wave.md"时距图"）：横轴是两个周期内的时间，纵轴是沿线距离（第一个路口在下），
// 每个路口一行，绿色线段是沿协调方向直行的绿灯；斜的浅绿带是按车速推进的绿波带。

const W = 520;
const LEFT = 74;
const RIGHT = 8;
const TOP = 10;
const BOTTOM = 22;
const ROW_GAP_MIN = 26;
const BAR = 6;

function tickStep(window: number): number {
  for (const s of [10, 20, 30, 60, 120]) if (window / s <= 8) return s;
  return 240;
}

export function GreenWaveDiagram({ diagram }: { diagram: Diagram }) {
  const { window, rows, band } = diagram;
  const total = rows[rows.length - 1]!.distance || 1;
  const plotH = Math.max(110, (rows.length - 1) * ROW_GAP_MIN);
  const H = TOP + plotH + BOTTOM;
  const plotW = W - LEFT - RIGHT;
  const x = (t: number) => LEFT + (t / window) * plotW;
  const y = (d: number) => TOP + plotH - (d / total) * plotH;

  const bands: string[] = [];
  if (band) {
    const travel = total / band.speed;
    const first = Math.floor((-band.width - travel - band.start) / band.period);
    const last = Math.ceil((window - band.start) / band.period);
    for (let n = first; n <= last; n++) {
      const t0 = band.start + n * band.period;
      bands.push(
        [
          [x(t0), y(0)],
          [x(t0 + band.width), y(0)],
          [x(t0 + band.width + travel), y(total)],
          [x(t0 + travel), y(total)],
        ]
          .map(([a, b]) => `${a!.toFixed(1)},${b!.toFixed(1)}`)
          .join(' '),
      );
    }
  }
  const step = tickStep(window);
  const ticks: number[] = [];
  for (let t = 0; t <= window + 1e-9; t += step) ticks.push(t);

  return (
    <svg className="wave-diagram" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="绿波时距图">
      <defs>
        <clipPath id="wave-clip">
          <rect x={LEFT} y={0} width={plotW} height={H} />
        </clipPath>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={x(t)} x2={x(t)} y1={TOP - 4} y2={TOP + plotH + 4} />
          <text className="tick" x={x(t)} y={H - 6} textAnchor="middle">
            {t}
          </text>
        </g>
      ))}
      <text className="tick" x={W - RIGHT} y={H - 6} textAnchor="end">
        s
      </text>
      <g clipPath="url(#wave-clip)">
        {bands.map((p, i) => (
          <polygon key={i} className="band" points={p} />
        ))}
      </g>
      {rows.map((r, i) => (
        <g key={r.nodeId}>
          <text className="label" x={LEFT - 6} y={y(r.distance) + 4} textAnchor="end">
            {i + 1} · {Math.round(r.distance)} m
          </text>
          <rect className="red" x={x(0)} y={y(r.distance) - BAR / 2} width={plotW} height={BAR} />
          {r.greens.map(([a, b]) => (
            <rect key={a} className="green" x={x(a)} y={y(r.distance) - BAR / 2} width={x(b) - x(a)} height={BAR} />
          ))}
        </g>
      ))}
    </svg>
  );
}
