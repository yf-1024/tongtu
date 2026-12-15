import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { isCombinedSectionId } from '../core/network/combinedSection';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import { RAMP_DESIGN_SPEEDS } from '../core/network/rampConstants';
import type { RoadClass } from '../core/network/types';
import type { SnapSettings } from '../core/snapping/types';
import { Chip, Segmented, Stepper } from './components';
import { InterchangeIcon, RoadIcon } from './icons';
import { InterchangeCards, InterchangeOptions } from './InterchangeSubPanel';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { RoadCard } from './RoadCard';
import { MY_PRESETS_TITLE, cardForTab, roadCardGroups } from './roadPanelCards';
import { RoundaboutCards, RoundaboutOptions } from './RoundaboutSubPanel';
import { type CrossSectionInfo, type RoadPanelInfo, useUiStore } from './store';

/** 平行路的间距选项（米）：0 为红线贴合。 */
const GAP_OPTIONS = [0, 1, 2, 4, 8, 16];

/** 标签页顺序和分类名（国标道路等级加匝道）。 */
const CLASS_ORDER: readonly RoadClass[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'];

const SNAP_TOGGLES: readonly { key: keyof SnapSettings; label: string; title: string }[] = [
  { key: 'grid', label: '格点', title: '空地吸附到格点' },
  { key: 'align', label: '对齐', title: '对齐已有道路、延长线和平行线' },
  { key: 'angle', label: '角度', title: '15° 角和整格长度' },
];

/**
 * 选中"道路"时出现在操作栏上方：分类标签、道路卡片、工具选项。选匝道横断面后，修路笔按点的位置修出口、入口、连接匝道、分岔。
 * 修路、立交两种模式共用这个面板：立交模式把卡片和选项换成立交的，面板的位置和大小不变。
 */
export function RoadSubPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const road = useUiStore((s) => s.road);
  const sections = useUiStore((s) => s.crossSections);
  const snap = useUiStore((s) => s.snap);
  const interchange = useUiStore((s) => s.interchange);
  const roundabout = useUiStore((s) => s.roundabout);
  const shownId = road.crossSectionId;
  const rampSelected = sections.find((c) => c.id === road.crossSectionId)?.roadClass === 'ramp';
  const rampLanes = sections.find((c) => c.id === road.crossSectionId)?.lanes ?? 1;
  const rampSpeed = road.rampSpeedKmh ?? sections.find((c) => c.id === road.crossSectionId)?.speedLimitKmh;
  const roadClass: RoadClass = sections.find((c) => c.id === shownId)?.roadClass ?? 'local';
  // 主辅路卡片用单条笔一笔修成，平行开关不生效
  const mainSide = isCombinedSectionId(road.crossSectionId);
  const parallelOn = road.parallel && !mainSide;
  const [tab, setTab] = useState<RoadClass>(roadClass);
  // 选中的道路预设换了分类（如读档后）时跟过去
  useEffect(() => setTab(roadClass), [roadClass]);

  // 每个分类上次用过的卡片：切换标签时选中它，没用过就选第一张，画面上的高亮和实际修的路一致
  const lastUsed = useRef(new Map<RoadClass, string>());
  const penClass: RoadClass = sections.find((c) => c.id === road.crossSectionId)?.roadClass ?? 'local';
  useEffect(() => {
    lastUsed.current.set(penClass, road.crossSectionId);
  }, [penClass, road.crossSectionId]);
  const selectTab = (rc: RoadClass) => {
    setTab(rc);
    const pick = cardForTab(sections, rc, lastUsed.current.get(rc));
    if (pick) app.setRoadCrossSection(pick);
  };

  if (toolId !== 'road' && toolId !== 'interchange' && toolId !== 'roundabout' && toolId !== 'replace') return null;
  const rb = toolId === 'roundabout';
  const ic = toolId === 'interchange';
  const replacing = toolId === 'replace';
  // 立交、环岛模式把卡片和选项换成自己的，面板的位置和大小不变
  const other = ic || rb;
  // 只显示有预设的分类，预设列表由 core 决定
  const classes = CLASS_ORDER.filter((rc) => sections.some((c) => c.roadClass === rc));

  return (
    <div className="tongtu-panel tongtu-subpanel tongtu-road-panel">
      <div className="tongtu-tabs" role="tablist">
        {ic && <span className="tongtu-tab tongtu-tab-title">立交形式</span>}
        {rb && <span className="tongtu-tab tongtu-tab-title">环岛</span>}
        {!other && classes.map((rc) => (
          <button
            key={rc}
            type="button"
            role="tab"
            aria-selected={rc === tab}
            className={rc === tab ? 'tongtu-tab active' : 'tongtu-tab'}
            onClick={() => selectTab(rc)}
          >
            {ROAD_CLASS_NAMES[rc]}
          </button>
        ))}
        <div className="tongtu-tabs-end" role="group" aria-label="工具">
          <IconButton icon={<RoadIcon />} label="修路" title="修路" active={!other && !replacing} onClick={() => app.setActiveTool('road')} />
          <IconButton label="替换" title="替换为当前路型" active={replacing} onClick={() => app.setActiveTool('replace')} />
          <IconButton icon={<InterchangeIcon />} label="立交" title="点跨线处放立交" active={ic} onClick={() => app.setActiveTool('interchange')} />
          <IconButton label="环岛" title="在路口点圆心建环岛" active={rb} onClick={() => app.setActiveTool('roundabout')} />
        </div>
      </div>
      <div className="tongtu-subpanel-body">
        {/* 所有分类的卡片叠在同一格里、只显示当前的：面板宽度由最宽的分类定，切换标签时不变 */}
        <div className="tongtu-cards-stack">
          {classes.map((rc) => (
            <div key={rc} className={rc === tab && !other ? 'tongtu-cards' : 'tongtu-cards inactive'} aria-hidden={rc !== tab || other}>
              {roadCardGroups(sections, rc).map((g, gi) => (
                <div key={g.title ?? `g${gi}`} className="tongtu-card-group">
                  {g.title && <div className="tongtu-card-group-title">{g.title}</div>}
                  {g.cards.map((c) => (
                    <RoadCard
                      key={c.key}
                      info={c.info}
                      selected={c.crossSectionId === shownId}
                      onSelect={() => app.setRoadCrossSection(c.crossSectionId)}
                    />
                  ))}
                  {g.title === MY_PRESETS_TITLE && <NewPresetCard base={newPresetBase(sections, rc, shownId, roadClass)} />}
                </div>
              ))}
            </div>
          ))}
          <InterchangeCards app={app} info={interchange} shown={ic} />
          <RoundaboutCards shown={rb} />
        </div>
        <div className="tongtu-options ui-scope">
          {/* 立交、环岛的选项比修路的少：不渲染修路选项，由选项区的最小高度保证切换模式时面板高度不变 */}
          <div className="tongtu-options-stack">
            {ic && (
              <div className="tongtu-options-layer">
                <InterchangeOptions app={app} info={interchange} />
              </div>
            )}
            {rb && (
              <div className="tongtu-options-layer">
                <RoundaboutOptions app={app} info={roundabout} />
              </div>
            )}
            {!other && (
              <div className="tongtu-options-layer">
                {/* 普通道路 3 行 × 1 列（形状、高度、吸附）；选匝道时右列多出设计速度、出入口车道，仍是 3 行高 */}
                <div className={rampSelected ? 'tongtu-options-grid' : 'tongtu-options-grid single-col'}>
                  {/* 形状：匝道笔的线形一律两端相切，没有模式；开平行时匝道类路按平行路画，模式照常生效 */}
                  <OptionRow label="形状">
                    <Segmented
                      value={road.mode}
                      onChange={(mode) => app.setRoadMode(mode)}
                      items={[
                        { value: 'straight', label: '直线', keyHint: '1', disabled: rampSelected && !parallelOn, title: '直线（1）' },
                        { value: 'curve', label: '曲线', keyHint: '2', disabled: rampSelected && !parallelOn, title: '曲线（2）' },
                      ]}
                    />
                    <Chip
                      selected={road.curveFree}
                      onChange={(on) => app.setRoadCurveFree(on)}
                      disabled={rampSelected || road.mode !== 'curve'}
                      title="手放控制点画曲线"
                    >
                      自由
                    </Chip>
                    <Chip
                      selected={parallelOn}
                      onChange={(on) => app.setRoadParallel({ parallel: on })}
                      disabled={mainSide}
                      title={mainSide ? '主辅路不用平行' : '一笔修 2～4 条平行路'}
                    >
                      平行
                    </Chip>
                  </OptionRow>
                  {rampSelected && (
                    <OptionRow label="设计速度" title="决定半径、纵坡和限速">
                      <Segmented
                        value={String(rampSpeed ?? '')}
                        onChange={(v) => app.setRampSpeed(Number(v))}
                        items={RAMP_DESIGN_SPEEDS.map((v) => ({ value: String(v), label: String(v), title: `${v} km/h` }))}
                      />
                    </OptionRow>
                  )}
                  <OptionRow label="高度" title="0 为地面，正高架，负隧道">
                    <Stepper
                      text={road.height === 0 ? '地面' : road.height > 0 ? `${road.height.toFixed(0)} m（高架）` : `−${Math.abs(road.height).toFixed(0)} m（隧道）`}
                      minusDisabled={road.height <= MIN_HEIGHT_ABOVE_GROUND}
                      plusDisabled={road.height >= 30}
                      onMinus={() => app.adjustRoadHeight(-1)}
                      onPlus={() => app.adjustRoadHeight(1)}
                    />
                    <kbd className="ui-kbd" title="降低和升高高度">PgDn/PgUp</kbd>
                  </OptionRow>
                  {rampSelected && (
                    <OptionRow label="出入口车道">
                      <Segmented
                        value={road.junctionLanes}
                        onChange={(v) => app.setJunctionLanes(v)}
                        items={[
                          { value: 'single', label: '1车道', title: '单车道变速车道', disabled: rampLanes !== 2 },
                          { value: 'double', label: '2车道', title: '双车道变速车道', disabled: rampLanes !== 2 },
                        ]}
                      />
                    </OptionRow>
                  )}
                  <OptionRow label="吸附">
                    {SNAP_TOGGLES.map((t) => (
                      <Chip key={t.key} selected={snap[t.key]} onChange={(on) => app.setSnapSetting(t.key, on)} title={t.title}>
                        {t.label}
                      </Chip>
                    ))}
                  </OptionRow>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {!other && parallelOn && <ParallelOptions app={app} road={road} sections={sections} />}
    </div>
  );
}

/** 新建预设的起点：选中的卡片就是这个分类里的普通路时用它，否则取这个分类的第一张普通路卡片。 */
function newPresetBase(sections: readonly CrossSectionInfo[], rc: RoadClass, shownId: string, shownClass: RoadClass): string | null {
  if (shownClass === rc && !isCombinedSectionId(shownId)) return shownId;
  return sections.find((c) => c.roadClass === rc && !isCombinedSectionId(c.id))?.id ?? null;
}

/** "我的预设"组末尾的新建按钮：打开横断面编辑器，从选中的路型改起。 */
function NewPresetCard({ base }: { base: string | null }) {
  return (
    <button
      type="button"
      className="tongtu-card tongtu-card-new"
      disabled={base === null}
      title="从当前路型新建预设"
      onClick={() => base && useUiStore.setState({ sectionEditor: { seed: Date.now(), baseId: base, apply: false } })}
    >
      <div className="tongtu-card-new-title">+ 新建预设</div>
      <div className="tongtu-card-meta">改自当前路型</div>
    </button>
  );
}

function IconButton(props: { icon?: ReactNode; label?: string; title: string; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={props.active ? 'tongtu-icon-button active' : 'tongtu-icon-button'}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={(e) => {
        e.currentTarget.blur();
        props.onClick();
      }}
    >
      {props.icon}
      {props.label}
    </button>
  );
}

/** 右侧选项的一行：组名在左，选项在右。 */
export function OptionRow({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="tongtu-option-row" role="group" aria-label={label} title={title}>
      <span className="tongtu-option-label">{label}</span>
      {children}
    </div>
  );
}

/** 平行路的条数、间距、每条的横断面（默认与主笔相同）：浮在面板上方，不撑高面板。 */
function ParallelOptions({ app, road, sections }: { app: AppApi; road: RoadPanelInfo; sections: readonly CrossSectionInfo[] }) {
  const count = road.parallelSections.length;
  const setCount = (n: number) => {
    const next = Array.from({ length: n }, (_, i) => road.parallelSections[i] ?? null);
    app.setRoadParallel({ parallelSections: next });
  };
  const setSection = (i: number, id: string) => {
    const next = [...road.parallelSections];
    next[i] = id === '' ? null : id;
    app.setRoadParallel({ parallelSections: next });
  };
  return (
    <div className="tongtu-panel tongtu-parallel-pop" title="左侧单向路反向，右侧同向">
      <div className="tongtu-parallel-head">
        <span>平行路</span>
        <div className="tongtu-segmented" title="平行路条数">
          {[2, 3, 4].map((n) => (
            <button key={n} type="button" className={count === n ? 'active' : ''} onClick={() => setCount(n)}>
              {n} 条
            </button>
          ))}
        </div>
        <label className="tongtu-parallel-gap" title="红线间距，0 为贴合">
          间距
          <select value={road.parallelGap} onChange={(e) => app.setRoadParallel({ parallelGap: Number(e.target.value) })}>
            {GAP_OPTIONS.map((g) => (
              <option key={g} value={g}>
                {g === 0 ? '贴合' : `${g} m`}
              </option>
            ))}
          </select>
        </label>
      </div>
      {road.parallelSections.map((id, i) => (
        <select key={i} value={id ?? ''} onChange={(e) => setSection(i, e.target.value)}>
          <option value="">{`第 ${i + 1} 条 · 同主笔`}</option>
          {sections.filter((c) => !isCombinedSectionId(c.id)).map((c) => (
            <option key={c.id} value={c.id}>{`第 ${i + 1} 条 · ${c.fullName}`}</option>
          ))}
        </select>
      ))}
    </div>
  );
}
