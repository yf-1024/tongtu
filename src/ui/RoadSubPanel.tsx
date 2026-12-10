import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { isCombinedSectionId } from '../core/network/combinedSection';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import { RAMP_DESIGN_SPEEDS } from '../core/network/rampConstants';
import type { RoadClass } from '../core/network/types';
import type { SnapSettings } from '../core/snapping/types';
import {
  AlignIcon, AngleIcon, CrossLevelIcon, CrossOverIcon, CrossUnderIcon, CurveIcon, ElevatedIcon, GridIcon, GroundIcon, InterchangeIcon, ParallelIcon, RoadIcon, StraightIcon, TerrainIcon, TunnelIcon,
} from './icons';
import { InterchangeCards, InterchangeOptions } from './InterchangeSubPanel';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { RoadCard } from './RoadCard';
import { cardForTab, roadCardGroups } from './roadPanelCards';
import { type CrossSectionInfo, type RoadPanelInfo, useUiStore } from './store';

/** 平行路的间距选项（米）：0 为红线贴合。 */
const GAP_OPTIONS = [0, 1, 2, 4, 8, 16];

/** 标签页顺序和分类名（国标道路等级加匝道）。 */
const CLASS_ORDER: readonly RoadClass[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'];

const SNAP_TOGGLES: readonly { key: keyof SnapSettings; icon: ReactNode; title: string }[] = [
  { key: 'grid', icon: <GridIcon />, title: '格点：空地上吸附到格点' },
  { key: 'align', icon: <AlignIcon />, title: '对齐：延长线、垂线、平行线、路口对位' },
  { key: 'angle', icon: <AngleIcon />, title: '角度：15° 角度锁定和整格长度' },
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

  if (toolId !== 'road' && toolId !== 'interchange' && toolId !== 'replace') return null;
  const ic = toolId === 'interchange';
  const replacing = toolId === 'replace';
  // 只显示有预设的分类，预设列表由 core 决定
  const classes = CLASS_ORDER.filter((rc) => sections.some((c) => c.roadClass === rc));

  return (
    <div className="tongtu-panel tongtu-subpanel tongtu-road-panel">
      <div className="tongtu-tabs" role="tablist">
        {ic && <span className="tongtu-tab tongtu-tab-title">立交形式（悬停卡片看适用条件和规范依据）</span>}
        {!ic && classes.map((rc) => (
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
          <IconButton icon={<RoadIcon />} label="修路" title="修路" active={!ic && !replacing} onClick={() => app.setActiveTool('road')} />
          <IconButton label="替换" title="选好路型后点地图上已有的路，把它换成这个路型" active={replacing} onClick={() => app.setActiveTool('replace')} />
          <IconButton icon={<InterchangeIcon />} label="立交" title="在两条路的跨线处一次放下整座立交" active={ic} onClick={() => app.setActiveTool('interchange')} />
        </div>
      </div>
      <div className="tongtu-subpanel-body">
        {/* 所有分类的卡片叠在同一格里、只显示当前的：面板宽度由最宽的分类定，切换标签时不变 */}
        <div className="tongtu-cards-stack">
          {classes.map((rc) => (
            <div key={rc} className={rc === tab && !ic ? 'tongtu-cards' : 'tongtu-cards inactive'} aria-hidden={rc !== tab || ic}>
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
                </div>
              ))}
            </div>
          ))}
          <InterchangeCards app={app} info={interchange} shown={ic} />
        </div>
        <div className="tongtu-options">
          {/* 修路选项和立交选项叠在同一格里、只显示当前的：选项栏的宽度和高度在两种模式下相同 */}
          <div className="tongtu-options-stack">
            {ic && (
              <div className="tongtu-options-layer">
                <InterchangeOptions app={app} info={interchange} />
              </div>
            )}
            <div className={ic ? 'tongtu-options-layer inactive' : 'tongtu-options-layer'} aria-hidden={ic}>
              {/* 线形：匝道笔的线形一律两端相切，没有模式；开平行时匝道类路按平行路画，模式照常生效 */}
              <div className="tongtu-icon-row" role="group" aria-label="线形">
                <IconButton
                  icon={<StraightIcon />}
                  title="直线（1）"
                  active={road.mode === 'straight'}
                  disabled={rampSelected && !parallelOn}
                  onClick={() => app.setRoadMode('straight')}
                />
                <IconButton
                  icon={<CurveIcon />}
                  title="曲线（2）"
                  active={road.mode === 'curve'}
                  disabled={rampSelected && !parallelOn}
                  onClick={() => app.setRoadMode('curve')}
                />
                <IconButton
                  label="自由"
                  title="自由曲线：手放控制点，三次点击（曲线下再按 2 切换）"
                  active={road.curveFree}
                  disabled={rampSelected || road.mode !== 'curve'}
                  onClick={() => app.setRoadCurveFree(!road.curveFree)}
                />
                <IconButton
                  icon={<ParallelIcon />}
                  title={mainSide ? '平行：主辅路卡片不能用，主辅路一笔修成' : '平行：一笔同时修 2～4 条独立的平行路'}
                  active={parallelOn}
                  disabled={mainSide}
                  onClick={() => app.setRoadParallel({ parallel: !road.parallel })}
                />
              </div>
              {/* 高度：离地高度、交叉方式、纵断面；匝道时第三行换成设计速度和出入口车道，行数不变 */}
              <div className="tongtu-icon-row" role="group" aria-label="高度">
                <span className="tongtu-height-kind" title="路面离地：正为高架，负为隧道">
                  {road.height < 0 ? <TunnelIcon /> : road.height > 0 ? <ElevatedIcon /> : <GroundIcon />}
                </span>
                <IconButton
                  label="−"
                  title="降低离地高度（PageDown，Shift −5 m）"
                  disabled={road.height <= MIN_HEIGHT_ABOVE_GROUND}
                  onClick={() => app.adjustRoadHeight(-1)}
                />
                <span className="tongtu-elev">
                  {road.height.toFixed(0)} m{road.height < 0 ? '（隧道）' : ''}
                </span>
                <IconButton label="+" title="升高离地高度（PageUp，Shift +5 m）" disabled={road.height >= 30} onClick={() => app.adjustRoadHeight(1)} />
              </div>
              <div className="tongtu-options-stack">
                <div className={rampSelected ? 'tongtu-options-layer inactive' : 'tongtu-options-layer'} aria-hidden={rampSelected}>
                  <div className="tongtu-icon-row" role="group" aria-label="交叉方式">
                    {CROSSING_OPTIONS.map(([mode, icon, title]) => (
                      <IconButton
                        key={mode}
                        icon={icon}
                        title={title}
                        active={road.crossing === mode}
                        disabled={rampSelected || parallelOn}
                        onClick={() => app.setRoadCrossing(mode)}
                      />
                    ))}
                    <span className="tongtu-icon-row-sep" />
                    {PROFILE_OPTIONS.map(([mode, icon, title]) => (
                      <IconButton
                        key={mode}
                        icon={icon}
                        title={title}
                        active={road.profile === mode}
                        disabled={rampSelected || parallelOn}
                        onClick={() => app.setRoadProfile(mode)}
                      />
                    ))}
                    {(road.overWater || road.waterCrossing) && (
                      <>
                        <span className="tongtu-icon-row-sep" />
                        <IconButton
                          label="桥"
                          title="桥：过水段按最低净空抬高，两岸之间自动起坡（快捷方式，修完一笔后复位）"
                          active={road.waterCrossing === 'bridge'}
                          disabled={rampSelected || parallelOn}
                          onClick={() => app.setRoadWaterCrossing('bridge')}
                        />
                        <IconButton
                          label="隧道"
                          title="隧道：过水段按最低覆土压低，两岸之间自动下坡（快捷方式，修完一笔后复位）"
                          active={road.waterCrossing === 'tunnel'}
                          disabled={rampSelected || parallelOn}
                          onClick={() => app.setRoadWaterCrossing('tunnel')}
                        />
                      </>
                    )}
                  </div>
                </div>
                <div className={rampSelected ? 'tongtu-options-layer' : 'tongtu-options-layer inactive'} aria-hidden={!rampSelected}>
                  <div className="tongtu-icon-row" role="group" aria-label="匝道设计速度" title="匝道设计速度（km/h），决定最小半径、最大纵坡和限速">
                    {RAMP_DESIGN_SPEEDS.map((v) => (
                      <IconButton key={v} label={String(v)} title={`设计速度 ${v} km/h`} active={rampSpeed === v} disabled={!rampSelected} onClick={() => app.setRampSpeed(v)} />
                    ))}
                    <span className="tongtu-icon-row-sep" />
                    <IconButton
                      label="1车道"
                      title="出入口单车道变速车道"
                      active={road.junctionLanes === 'single'}
                      disabled={!rampSelected || rampLanes !== 2}
                      onClick={() => app.setJunctionLanes('single')}
                    />
                    <IconButton
                      label="2车道"
                      title="出入口双车道变速车道（双车道匝道，JTG/T D21 第 7.3.1 条）"
                      active={road.junctionLanes === 'double'}
                      disabled={!rampSelected || rampLanes !== 2}
                      onClick={() => app.setJunctionLanes('double')}
                    />
                  </div>
                </div>
              </div>
              {/* 吸附 */}
              <div className="tongtu-icon-row" role="group" aria-label="吸附">
                {SNAP_TOGGLES.map((t) => (
                  <IconButton key={t.key} icon={t.icon} title={t.title} active={snap[t.key]} onClick={() => app.setSnapSetting(t.key, !snap[t.key])} />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
      {!ic && parallelOn && <ParallelOptions app={app} road={road} sections={sections} />}
    </div>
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

const PROFILE_OPTIONS = [
  ['terrain', <TerrainIcon />, '贴地：路面沿地形起伏，只画两端'],
  ['straight', <StraightIcon />, '直线：两端高程连直线，跨谷的桥用它'],
] as const;

const CROSSING_OPTIONS = [
  ['level', <CrossLevelIcon />, '平交：按两路实际高差决定，同高生成路口（3）'],
  ['under', <CrossUnderIcon />, '下穿：平交或净空不足的交点改成立体交叉（3）'],
  ['over', <CrossOverIcon />, '上跨：平交或净空不足的交点改成立体交叉（3）'],
] as const;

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
    <div className="tongtu-panel tongtu-parallel-pop" title="从左到右；笔左侧的单向路与笔反向，右侧的与笔同向">
      <div className="tongtu-parallel-head">
        <span>平行路</span>
        <div className="tongtu-segmented" title="平行路条数">
          {[2, 3, 4].map((n) => (
            <button key={n} type="button" className={count === n ? 'active' : ''} onClick={() => setCount(n)}>
              {n} 条
            </button>
          ))}
        </div>
        <label className="tongtu-parallel-gap" title="相邻平行路红线之间的间距，0 为贴合">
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
