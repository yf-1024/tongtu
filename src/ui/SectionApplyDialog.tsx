import { useEffect, useMemo, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import type { SectionApplyKind } from '../tools/roadEditActions';
import { Button, Segmented } from './components';
import { CheckCircleIcon, ErrorIcon, WarningIcon } from './icons';
import { type CrossSectionInfo, useUiStore } from './store';
import './sectionApply.css';

const trim = (x: number) => String(Number(x.toFixed(2)));

/** 套用到已建道路的确认框：选范围、看改动前后的横断面和会受影响的段数、路口，确认后一次改完。 */
export function SectionApplyDialog({ app }: { app: AppApi }) {
  const target = useUiStore((s) => s.sectionApply);
  if (!target) return null;
  return <Applying key={target.targetId} app={app} targetId={target.targetId} />;
}

function Applying({ app, targetId }: { app: AppApi; targetId: string }) {
  const edit = useUiStore((s) => s.edit);
  const sections = useUiStore((s) => s.crossSections);
  const [kind, setKind] = useState<SectionApplyKind>(edit?.level === 'segment' && edit.itemCount === 1 ? 'segment' : 'road');
  const info = useMemo(() => app.planSectionApply(targetId, kind), [app, targetId, kind, edit]);
  const close = () => useUiStore.setState({ sectionApply: null });

  // 确认框打开时不把按键交给当前工具（工具快捷键会换选中）；Esc 只关确认框
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.code !== 'Escape') return;
      e.preventDefault();
      useUiStore.setState({ sectionApply: null });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const sourceInfo = sections.find((c) => c.id === info?.sourceId) ?? null;
  const targetInfo = sections.find((c) => c.id === targetId) ?? null;
  const sourceName = sourceInfo?.fullName ?? null;
  const oneSegment = edit !== null && edit.level === 'segment' && edit.itemCount === 1;
  const noSelection = edit === null;
  const items = [
    { value: 'road' as const, label: '整条路', disabled: noSelection, title: noSelection ? '先在编辑模式选中一条路' : '选中的整条路（到路口或路头为止）' },
    {
      value: 'segment' as const,
      label: '只这一段',
      disabled: !oneSegment,
      title: oneSegment ? '只改选中的这一段' : '先点圆盘「在此分段」切出这一段，或者再点一次这条路缩到一段',
    },
    {
      value: 'sameSection' as const,
      label: sourceName === null ? '所有用了这一种横断面的路' : `所有用了「${sourceName}」的路`,
      disabled: noSelection,
      title: noSelection ? '先在编辑模式选中一条路' : '这个存档里所有现在用这种横断面的路，和这条路一起改',
    },
  ];

  const main =
    info && info.ok
      ? info.changed === 0
        ? info.skipped > 0
          ? null
          : '选中的路已经是这种横断面，不用改'
        : `改动 ${info.changed} 段${info.laneLinksReset > 0 ? `，${info.laneLinksReset} 个路口的车道连接恢复默认` : '，车道连接保留'}`
      : null;
  const widthNote = sourceInfo && targetInfo ? widthChange(sourceInfo.width, targetInfo.width) : '';
  const applyTitle = !info
    ? '先在编辑模式选中一条路'
    : !info.ok
      ? '先处理红色的问题'
      : info.changed === 0
        ? info.skipped > 0
          ? '选中的路改不了这种横断面，原因见上'
          : '选中的路已经是这种横断面'
        : '改成这种横断面，一次改完';

  return (
    <div className="tongtu-sa-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="tongtu-panel tongtu-sa" role="dialog" aria-modal="true" aria-label="套用到已建道路">
        <div className="tongtu-sa-head">
          <div>
            <div className="tongtu-sa-title">套用到已建道路</div>
            <div className="tongtu-sa-sub">改动先在这里看清楚；套用后一次改完，可以一步撤销</div>
          </div>
          <Button kind="text" aria-label="关闭" onClick={close}>关闭</Button>
        </div>

        <div className="tongtu-sa-row">
          <span className="tongtu-sa-label">范围</span>
          <Segmented value={kind} onChange={setKind} items={items} />
        </div>

        {sourceInfo && targetInfo ? (
          <div className="tongtu-sa-strips">
            <div className="tongtu-sa-side">
              <div className="tongtu-sa-side-name">改动前 · {sourceInfo.name}</div>
              <Strip info={sourceInfo} />
              <div className="tongtu-sa-width">红线 {trim(sourceInfo.width)} m</div>
            </div>
            <div className="tongtu-sa-arrow" aria-hidden>→</div>
            <div className="tongtu-sa-side">
              <div className="tongtu-sa-side-name">改动后 · {targetInfo.name}</div>
              <Strip info={targetInfo} />
              <div className="tongtu-sa-width">红线 {trim(targetInfo.width)} m{widthNote}</div>
            </div>
          </div>
        ) : (
          <div className="tongtu-sa-empty">先回到地图，在编辑模式选中一条路</div>
        )}

        <ul className="tongtu-sa-lines">
          {info?.errors.map((e, i) => (
            <li key={`e${i}`} className="error">
              <ErrorIcon size={14} />
              <span>{e}</span>
            </li>
          ))}
          {main && (
            <li className="ok">
              <CheckCircleIcon size={14} />
              <span>{main}</span>
            </li>
          )}
          {info && info.controlReset > 0 && (
            <li className="warn">
              <WarningIcon size={14} />
              <span>建议：{info.controlReset} 个路口的信号配时按新的车道重新整理</span>
            </li>
          )}
          {info?.warnings.map((w, i) => (
            <li key={`w${i}`} className="warn">
              <WarningIcon size={14} />
              <span>{w}</span>
            </li>
          ))}
          {info && info.skippedText && (
            <li className="warn">
              <WarningIcon size={14} />
              <span>{info.skippedText}</span>
            </li>
          )}
          {info && info.unchanged > 0 && (
            <li className="muted">
              <span>有 {info.unchanged} 段已经是这种横断面，不改</span>
            </li>
          )}
        </ul>

        <div className="tongtu-sa-foot">
          <span className="tongtu-sa-note">有拒绝项时整批不改；成功后是一个变更集，一步撤销。</span>
          <Button onClick={close}>取消</Button>
          <Button kind="primary" disabled={!info || !info.ok || info.changed === 0} onClick={() => app.applySection(targetId, kind)} title={applyTitle}>
            套用
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 改动前后的红线宽度差：中心线不动，两侧各变一半。 */
function widthChange(before: number, after: number): string {
  const d = after - before;
  if (Math.abs(d) < 1e-9) return '（宽度不变）';
  return d > 0 ? `（每侧加宽 ${trim(d / 2)} m，中心线不动）` : `（每侧变窄 ${trim(-d / 2)} m，中心线不动）`;
}

/** 横断面示意条：每段一个色块，按宽度分配，标线画在左边缘。 */
function Strip({ info }: { info: CrossSectionInfo }) {
  return (
    <div className="tongtu-sa-strip" aria-label={info.fullName}>
      {info.strip.map((p, i) => (
        <span
          key={i}
          className="tongtu-sa-seg"
          style={{ flexGrow: p.width, background: p.color, boxShadow: p.divider ? `inset 2px 0 0 ${p.divider}` : undefined }}
        />
      ))}
    </div>
  );
}
