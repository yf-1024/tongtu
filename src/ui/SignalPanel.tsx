import type { AppApi } from '../app/AppApi';
import type { ApproachSignKind, NodeId } from '../core/network/types';
import { CONTROL_COLORS } from '../render/signals/JunctionControlOverlay';
import { type CrosswalkInfo, type PedestrianInfo, type SignalControlChoice, type SignalEditInfo } from '../tools/signalEditTypes';
import type { GreenWaveInfo } from '../tools/greenWaveInfo';
import { GreenWavePanel } from './GreenWavePanel';
import { SignalPlanEditor } from './SignalPlanEditor';
import { GatedButton, blurAfter } from './signalWidgets';
import { type CrosswalkReadingInfo, type CrosswalkReadings, useUiStore } from './store';
import './signal.css';

// 交通面板的"信号与让行"页（docs/modules/traffic-edit.md"信号与让行页"）：控制方式、无信号时的让行标志、信号灯时的配时编辑器。
// 没有选中路口时是图例；"绿波"页（绿波工具）也在信号模式里，这时整个换成绿波面板。

const SIGN_OPTIONS: readonly { readonly value: ApproachSignKind | null; readonly label: string }[] = [
  { value: null, label: '无' },
  { value: 'yield', label: '减速让行' },
  { value: 'stop', label: '停车让行' },
];

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

/** 地图着色的图例，颜色与 JunctionControlOverlay 相同。 */
function Legend() {
  const items: [keyof typeof CONTROL_COLORS, string][] = [
    ['signal', '信号灯'],
    ['signs', '有让行标志'],
    ['none', '无信号'],
  ];
  return (
    <div className="tongtu-traffic-legend">
      {items.map(([k, label]) => (
        <span key={k}>
          <i className="swatch" style={{ background: hex(CONTROL_COLORS[k].set) }} />
          <i className="swatch" style={{ background: hex(CONTROL_COLORS[k].auto) }} />
          {label}
        </span>
      ))}
      <span>深色：手动设置 · 浅色：自动</span>
    </div>
  );
}

export function SignalPanel({ app, signal, wave }: { app: AppApi; signal: SignalEditInfo | null; wave: GreenWaveInfo | null }) {
  if (wave) return <GreenWavePanel app={app} wave={wave} />;
  if (!signal) {
    return (
      <div className="tongtu-traffic-edit">
        <Legend />
        <div className="tongtu-traffic-empty">点击一个路口，设定信号灯或让行标志</div>
      </div>
    );
  }
  const choices: { id: SignalControlChoice; label: string; title?: string }[] = [
    { id: 'auto', label: `自动（${signal.autoKind === 'signal' ? '信号灯' : '无信号'}）`, title: '次干路及以上的道路相交时装信号灯并自动配时' },
    { id: 'signal', label: '信号灯' },
    { id: 'unsignalized', label: '无信号' },
  ];
  return (
    <div className="tongtu-traffic-edit tongtu-signal">
      <div className="tongtu-traffic-row">
        <span className="tongtu-signal-control">
          <span>控制方式</span>
          <span className="tongtu-segmented">
            {choices.map((c) => (
              <GatedButton
                key={c.id}
                className={signal.choice === c.id ? 'active' : ''}
                title={c.title}
                pressed={signal.choice === c.id}
                blocked={c.id === 'signal' && signal.choice !== 'signal' ? signal.signalProblem : null}
                onClick={() => app.editSignal({ kind: 'control', choice: c.id })}
              >
                {c.label}
              </GatedButton>
            ))}
          </span>
        </span>
        <button
          type="button"
          className="tongtu-btn tongtu-btn-small"
          disabled={signal.choice === 'auto'}
          onClick={blurAfter(() => app.editSignal({ kind: 'control', choice: 'auto' }))}
        >
          恢复自动
        </button>
      </div>
      {signal.pedestrians ? <PedestrianRow info={signal.pedestrians} nodeId={signal.nodeId} /> : null}
      {signal.plan ? (
        <SignalPlanEditor app={app} signal={signal} plan={signal.plan} />
      ) : (
        <SignsEditor app={app} signal={signal} />
      )}
    </div>
  );
}

function SignsEditor({ app, signal }: { app: AppApi; signal: SignalEditInfo }) {
  return (
    <>
      <div className="tongtu-traffic-note">
        {signal.signsBlocked ?? '没有标志的进口先到先走；有标志的进口让其他进口的车先走'}
      </div>
      <div className="tongtu-signs">
        {signal.approaches.map((a) => (
          <div key={a.segmentId} className="tongtu-approach">
            <span className="tongtu-approach-name">{a.name}</span>
            <div className="tongtu-segmented">
              {SIGN_OPTIONS.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className={a.sign === o.value ? 'active' : ''}
                  disabled={!!signal.signsBlocked}
                  onClick={blurAfter(() => app.editSignal({ kind: 'sign', approach: a.segmentId, sign: o.value }))}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** 每条横道的长度和模拟实测的过街人数、平均等待；步行倍数为 0 时还显示按道路等级估计的过街流量。 */
function PedestrianRow({ info, nodeId }: { info: PedestrianInfo; nodeId: NodeId }) {
  const all = useUiStore((s) => s.crosswalkReadings);
  const walk = useUiStore((s) => s.walkMultiplier);
  const readings = all?.node === nodeId ? all : null;
  return (
    <div className="tongtu-pedestrians">
      <span className="tongtu-signal-control">
        <span>行人过街</span>
      </span>
      <div className="tongtu-crosswalks">
        {info.crosswalks.map((c) => (
          <span key={`${c.segmentId}:${c.end}`} className="tongtu-traffic-note">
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
