import { useMemo, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { crossSectionInfo } from '../app/crossSectionInfo';
import { totalWidth, widthCells } from '../core/network/crossSections';
import { CUSTOM_ROAD_CLASSES, crossSectionProblems, rejectProblems } from '../core/network/customSection';
import { isWholeCells } from '../core/network/crossSections';
import { SPEED_LIMIT_MAX_KMH, SPEED_LIMIT_MIN_KMH } from '../core/network/rules';
import type { CrossSectionElement, LaneDirection, LaneUse, MedianStyle } from '../core/network/types';
import { Button, Segmented, Stepper } from './components';
import { ErrorIcon, WarningIcon } from './icons';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import {
  PARTS,
  type SectionDraft,
  elementName,
  insertPart,
  moveElement,
  padTarget,
  padToWholeCell,
  patchElement,
  removeElement,
  stepWidth,
  toCrossSection,
} from './sectionDraft';
import { useUiStore } from './store';
import './sectionEditor.css';

const trim = (x: number) => String(Number(x.toFixed(2)));

/**
 * 横断面编辑器（issue #449）：条状预览、元件库、选中元素的属性、检查列表。
 * 草稿只存在本组件里，点"保存预设"才注册成新的自定义横断面；已有的预设不能改，改了就是存成新的一份。
 * 在修路、替换工具下显示在修路面板上方。
 */
export function SectionEditor({ app }: { app: AppApi }) {
  const editor = useUiStore((s) => s.sectionEditor);
  const toolId = useUiStore((s) => s.activeToolId);
  if (!editor || (toolId !== 'road' && toolId !== 'replace' && toolId !== 'edit')) return null;
  return <Editing key={editor.seed} app={app} baseId={editor.baseId} apply={editor.apply} />;
}

function Editing({ app, baseId, apply }: { app: AppApi; baseId: string; apply: boolean }) {
  const [draft, setDraft] = useState<SectionDraft | null>(() => app.newSectionDraft(baseId));
  const [selected, setSelected] = useState<number | null>(null);
  const toolId = useUiStore((s) => s.activeToolId);
  const panel = useUiStore((s) => s.edit);
  // 从圆盘打开、且仍然选着路时，底部多一个"保存并套用到选中的路"
  const applyMode = apply && toolId === 'edit' && panel !== null && panel.itemCount === 1;
  const close = () => useUiStore.setState({ sectionEditor: null });
  const cs = useMemo(() => (draft ? toCrossSection(draft, 'draft') : null), [draft]);
  const info = useMemo(() => (cs ? crossSectionInfo(cs) : null), [cs]);
  const problems = useMemo(() => (cs ? crossSectionProblems(cs) : []), [cs]);
  if (!draft || !cs || !info) return null;

  const rejects = rejectProblems(problems);
  const total = totalWidth(cs);
  const sel = selected !== null ? draft.elements[selected] : undefined;
  const edit = (next: SectionDraft, nextSelected: number | null = selected) => {
    setDraft(next);
    setSelected(nextSelected);
  };
  const add = (kind: (typeof PARTS)[number]['kind']) => {
    const at = selected === null ? draft.elements.length : selected + 1;
    edit(insertPart(draft, at, kind), at);
  };
  // 保存会重做卡片列表并关掉编辑器；apply 为真时接着打开"套用到已建道路"确认框
  const save = (apply: boolean) => {
    const id = app.saveCustomSection(draft);
    if (id !== null && apply) useUiStore.setState({ sectionApply: { targetId: id } });
  };

  return (
    <div className="tongtu-panel tongtu-section-editor ui-scope" role="dialog" aria-label="横断面编辑器">
      <div className="tongtu-se-head">
        <div>
          <div className="tongtu-se-title">{applyMode ? '改横断面' : '新建预设'}</div>
          <div className="tongtu-se-sub">
            {applyMode ? '从这条路现在的横断面改起，存成新的一份再套用；原来的预设不会被改' : '从选中的路型改起，存成新的一份；已有的预设不会被改'}
          </div>
        </div>
        <Button kind="text" aria-label="关闭" onClick={close}>关闭</Button>
      </div>

      <div className="tongtu-se-strip" role="listbox" aria-label="横断面，从左到右">
        {draft.elements.map((e, i) => (
          <button
            key={i}
            type="button"
            role="option"
            aria-selected={i === selected}
            className={i === selected ? 'tongtu-se-part active' : 'tongtu-se-part'}
            style={{ flexGrow: e.width, background: info.strip[i]!.color, boxShadow: info.strip[i]!.divider ? `inset 2px 0 0 ${info.strip[i]!.divider}` : undefined }}
            title={`${elementName(e)} ${trim(e.width)} m`}
            onClick={() => setSelected(i === selected ? null : i)}
          >
            <span className="tongtu-se-part-width">{trim(e.width)}</span>
          </button>
        ))}
      </div>
      <div className="tongtu-se-axis">
        <span>← 左（面向终点看）</span>
        <span>
          红线 {trim(total)} m · {trim(widthCells(cs))} 格
          {!isWholeCells(total) && (
            <Button kind="text" onClick={() => edit(padToWholeCell(draft, padTarget(draft)), selected)} title="把最宽的非车道元素加宽，让红线正好是整格">
              补到整格
            </Button>
          )}
        </span>
        <span>右 →</span>
      </div>

      <div className="tongtu-se-row">
        <span className="tongtu-se-label">元件库</span>
        <div className="tongtu-se-library">
          {PARTS.map((p) => (
            <Button key={p.kind} onClick={() => add(p.kind)} title={p.title}>
              {`+ ${p.label}`}
              {p.kind === 'bus' && <small className="tongtu-se-note">暂不限行</small>}
            </Button>
          ))}
        </div>
      </div>

      <div className="tongtu-se-row">
        <span className="tongtu-se-label">选中的</span>
        {sel && selected !== null ? (
          <div className="tongtu-se-props">
            <b>{elementName(sel)}</b>
            <Stepper
              text={`${trim(sel.width)} m`}
              title="宽度，一次 0.25 m"
              minusDisabled={sel.width <= 0.25}
              onMinus={() => edit(stepWidth(draft, selected, -1))}
              onPlus={() => edit(stepWidth(draft, selected, 1))}
            />
            {sel.kind === 'lane' && (
              <>
                <Segmented<LaneUse>
                  value={sel.use}
                  onChange={(use) => edit(patchElement(draft, selected, { use }))}
                  items={[
                    { value: 'car', label: '机动车道' },
                    { value: 'bus', label: '公交专用道', title: '暂不限行：模拟里和机动车道一样' },
                    { value: 'bike', label: '非机动车道' },
                  ]}
                />
                <Segmented<LaneDirection>
                  value={sel.direction}
                  onChange={(direction) => edit(patchElement(draft, selected, { direction }))}
                  items={[
                    { value: 'backward', label: '向左行驶', title: '反向车道，必须都在正向车道左边' },
                    { value: 'forward', label: '向右行驶', title: '正向车道，沿修路方向行驶' },
                  ]}
                />
              </>
            )}
            {sel.kind === 'median' && (
              <Segmented<MedianStyle>
                value={sel.style}
                onChange={(style) => edit(patchElement(draft, selected, { style } as Partial<CrossSectionElement>))}
                items={[
                  { value: 'paint', label: '路缘带' },
                  { value: 'green', label: '绿化带' },
                  { value: 'barrier', label: '护栏' },
                ]}
              />
            )}
            <Button aria-label="向左挪" disabled={selected === 0} onClick={() => edit(moveElement(draft, selected, -1), selected - 1)}>←</Button>
            <Button aria-label="向右挪" disabled={selected === draft.elements.length - 1} onClick={() => edit(moveElement(draft, selected, 1), selected + 1)}>→</Button>
            <Button kind="danger" onClick={() => edit(removeElement(draft, selected), null)}>删除</Button>
          </div>
        ) : (
          <span className="tongtu-se-muted">点上面的条选一段，新加的元件放在选中那段的右边</span>
        )}
      </div>

      <div className="tongtu-se-row">
        <span className="tongtu-se-label">名称</span>
        <input
          className="tongtu-se-name"
          value={draft.name}
          maxLength={20}
          aria-label="预设名称"
          onChange={(e) => edit({ ...draft, name: e.target.value })}
        />
        <Segmented
          value={draft.roadClass}
          onChange={(roadClass) => edit({ ...draft, roadClass })}
          items={CUSTOM_ROAD_CLASSES.map((rc) => ({ value: rc, label: ROAD_CLASS_NAMES[rc] }))}
        />
        <Stepper
          text={`限速 ${draft.speedLimitKmh}`}
          title="限速（km/h），一次 10"
          minusDisabled={draft.speedLimitKmh <= SPEED_LIMIT_MIN_KMH}
          plusDisabled={draft.speedLimitKmh >= SPEED_LIMIT_MAX_KMH}
          onMinus={() => edit({ ...draft, speedLimitKmh: Math.max(SPEED_LIMIT_MIN_KMH, draft.speedLimitKmh - 10) })}
          onPlus={() => edit({ ...draft, speedLimitKmh: Math.min(SPEED_LIMIT_MAX_KMH, draft.speedLimitKmh + 10) })}
        />
      </div>

      {problems.length > 0 && (
        <ul className="tongtu-se-problems" aria-label="检查结果">
          {problems.map((p, i) => (
            <li key={i} className={p.level === 'reject' ? 'reject' : 'advise'}>
              <button type="button" disabled={p.elementIndex === undefined} onClick={() => p.elementIndex !== undefined && setSelected(p.elementIndex)}>
                {p.level === 'reject' ? <ErrorIcon size={16} /> : <WarningIcon size={16} />}
                <span>{p.message}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="tongtu-se-foot">
        <span className="tongtu-se-muted">
          {rejects.length > 0 ? `有 ${rejects.length} 处必须改才能保存` : problems.length > 0 ? '黄色的只是提醒，不影响保存' : '检查通过'}
        </span>
        <Button onClick={close}>取消</Button>
        <Button kind={applyMode ? 'secondary' : 'primary'} disabled={rejects.length > 0} onClick={() => save(false)} title={rejects.length > 0 ? '先改掉红色的问题' : '存成新的预设，只在当前存档里'}>
          保存预设
        </Button>
        {applyMode && (
          <Button kind="primary" disabled={rejects.length > 0} onClick={() => save(true)} title={rejects.length > 0 ? '先改掉红色的问题' : '存成新的预设，选好范围后套用到选中的路'}>
            保存并套用到选中的路
          </Button>
        )}
      </div>
    </div>
  );
}
