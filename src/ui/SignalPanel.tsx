import type { AppApi } from '../app/AppApi';
import type { ApproachSignKind, NodeId } from '../core/network/types';
import type { CrosswalkInfo, PedestrianInfo, SignalEditInfo } from '../tools/signalEditTypes';
import { GroupTitle, Segmented } from './components';
import { type CrosswalkReadingInfo, type CrosswalkReadings, useUiStore } from './store';
import './signal.css';
import './panels.css';

// 信号与让行页的部件（docs/modules/traffic-edit.md"信号与让行页"）：无信号时的让行标志、行人过街。
// 控制方式和配时编辑器在 JunctionPanel 里，工具栏"交通"下的信号页只用来放绿波。

const SIGN_ITEMS: readonly { readonly value: 'none' | ApproachSignKind; readonly label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'yield', label: '减速让行' },
  { value: 'stop', label: '停车让行' },
];

export function SignsEditor({ app, signal }: { app: AppApi; signal: SignalEditInfo }) {
  return (
    <>
      <div className="panel-note">{signal.signsBlocked ?? '没有标志的进口先到先走；有标志的进口让其他进口的车先走'}</div>
      <div className="panel-stack">
        {signal.approaches.map((a) => (
          <div key={a.segmentId} className="panel-row">
            <span className="row-label">{a.name}</span>
            <Segmented
              value={a.sign ?? 'none'}
              onChange={(v) => app.editSignal({ kind: 'sign', approach: a.segmentId, sign: v === 'none' ? null : v })}
              items={SIGN_ITEMS.map((o) => ({ ...o, disabled: !!signal.signsBlocked }))}
            />
          </div>
        ))}
      </div>
    </>
  );
}

/** 每条横道的长度和模拟实测的过街人数、平均等待；步行倍数为 0 时还显示按道路等级估计的过街流量。 */
export function PedestrianRow({ info, nodeId }: { info: PedestrianInfo; nodeId: NodeId }) {
  const all = useUiStore((s) => s.crosswalkReadings);
  const walk = useUiStore((s) => s.walkMultiplier);
  const readings = all?.node === nodeId ? all : null;
  return (
    <div className="pedestrians">
      <GroupTitle>行人过街</GroupTitle>
      <div className="crosswalks">
        {info.crosswalks.map((c) => (
          <span key={`${c.segmentId}:${c.end}`} className="panel-note">
            {c.name} {c.length} m{walk === 0 ? ` · 估计 ${c.flow} 人/h` : ''}
            {readingText(reading(readings, c))}
          </span>
        ))}
      </div>
    </div>
  );
}

function reading(readings: CrosswalkReadings | null, c: CrosswalkInfo): CrosswalkReadingInfo | null {
  return readings?.readings.find((r) => r.segmentId === c.segmentId && r.end === c.end) ?? null;
}

/** 模拟实测的部分；横道上没有人（不考虑行人、相位不放行这条横道）时为空。 */
function readingText(r: CrosswalkReadingInfo | null): string {
  if (!r) return '';
  if (r.averageWait === null) return ' · 还没有人过街';
  const left = r.leftovers > 0 ? ` · ${r.leftovers} 次绿灯没放完` : '';
  return ` · 平均等 ${Math.round(r.averageWait)} s · 最长 ${Math.round(r.maxWait)} s · 已过街 ${r.crossed} 人${left}`;
}
