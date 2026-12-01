import { useEffect, useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import { RAMP_DESIGN_SPEEDS } from '../core/network/rampConstants';
import type { RoadClass } from '../core/network/types';
import type { SnapSettings } from '../core/snapping/types';
import { InterchangeCards, InterchangeOptions } from './InterchangeSubPanel';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { cardForTab, roadCardGroups } from './roadPanelCards';
import { type CrossSectionInfo, type RoadPanelInfo, useUiStore } from './store';

/** 平行路的间距选项（米）：0 为红线贴合。 */
const GAP_OPTIONS = [0, 1, 2, 4, 8, 16];

/** 标签页顺序和分类名（国标道路等级加匝道）。 */
const CLASS_ORDER: readonly RoadClass[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'];

const SNAP_TOGGLES: readonly { key: keyof SnapSettings; label: string; title: string }[] = [
  { key: 'grid', label: '格点', title: '在空地上吸附到格点，让道路红线落在格线上' },
  { key: 'align', label: '对齐', title: '延长线、垂线、平行线、路口对位' },
  { key: 'angle', label: '角度', title: '15° 角度锁定和整格长度' },
];

/**
 * 选中"道路"时出现在操作栏上方：分类标签、道路卡片、工具选项。选匝道横断面后，修路笔按点的位置修出口、入口、连接匝道、分岔。
 * 修路、调整、升级、立交四种模式共用这个面板：立交模式把卡片和选项换成立交的，面板的位置和大小不变。
 */
export function RoadSubPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const road = useUiStore((s) => s.road);
  const sections = useUiStore((s) => s.crossSections);
  const snap = useUiStore((s) => s.snap);
  const adjustInfo = useUiStore((s) => s.adjust);
  const upgrade = useUiStore((s) => s.upgrade);
  const interchange = useUiStore((s) => s.interchange);
  // 调整工具选中了路：卡片显示这条路的横断面，点卡片就是改横断面
  const editing = toolId === 'adjust' ? adjustInfo : null;
  const shownId = editing ? editing.crossSectionId : road.crossSectionId;
  const rampSelected = sections.find((c) => c.id === road.crossSectionId)?.roadClass === 'ramp';
  const rampLanes = sections.find((c) => c.id === road.crossSectionId)?.lanes ?? 1;
  const rampSpeed = road.rampSpeedKmh ?? sections.find((c) => c.id === road.crossSectionId)?.speedLimitKmh;
  const roadClass: RoadClass = sections.find((c) => c.id === shownId)?.roadClass ?? 'local';
  const [tab, setTab] = useState<RoadClass>(roadClass);
  // 选中的道路预设换了分类（如读档后）时跟过去
  useEffect(() => setTab(roadClass), [roadClass]);

  // 每个分类上次用过的卡片：切换标签时选中它，没用过就选第一张，画面上的高亮和实际修的路一致
  const lastUsed = useRef(new Map<RoadClass, string>());
  // 记的是修路笔的横断面，不是调整工具选中的路
  const penClass: RoadClass = sections.find((c) => c.id === road.crossSectionId)?.roadClass ?? 'local';
  useEffect(() => {
    lastUsed.current.set(penClass, road.crossSectionId);
  }, [penClass, road.crossSectionId]);
  const selectTab = (rc: RoadClass) => {
    setTab(rc);
    if (editing) return;
    const pick = cardForTab(sections, rc, lastUsed.current.get(rc));
    if (pick) app.setRoadCrossSection(pick);
  };

  if (toolId !== 'road' && toolId !== 'adjust' && toolId !== 'upgrade' && toolId !== 'interchange') return null;
  // 升级工具开着"反转方向"时卡片不代表目标，不高亮
  const reversing = toolId === 'upgrade' && upgrade.reverse;
  const ic = toolId === 'interchange';
  // 只显示有预设的分类，预设列表由 core 决定
  const classes = CLASS_ORDER.filter((rc) => sections.some((c) => c.roadClass === rc));

  return (
    <div className="tongtu-panel tongtu-subpanel">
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
                      selected={c.crossSectionId === shownId && !reversing}
                      disabled={editing !== null && c.crossSectionId !== shownId && !editing.options.includes(c.crossSectionId)}
                      onSelect={() => {
                        if (editing) return app.changeRoadSection(c.crossSectionId);
                        app.setRoadCrossSection(c.crossSectionId);
                        if (reversing) app.setUpgradeReverse(false);
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          ))}
          <InterchangeCards app={app} info={interchange} shown={ic} />
        </div>
        <div className="tongtu-options">
          <div className="tongtu-segmented">
            <button type="button" className={toolId === 'road' ? 'active' : ''} onClick={() => app.setActiveTool('road')}>
              修路
            </button>
            <button type="button" title="点一条路，拖动圆点重画整条路链、拖节点改形状" className={toolId === 'adjust' ? 'active' : ''} onClick={() => app.setActiveTool('adjust')}>
              调整
            </button>
            <button type="button" title="选一张道路卡片，点一段路或按住拖过一串路，整条改成这种道路" className={toolId === 'upgrade' ? 'active' : ''} onClick={() => app.setActiveTool('upgrade')}>
              升级
            </button>
            <button type="button" title="在两条路的跨线处一次放下整座立交" className={ic ? 'active' : ''} onClick={() => app.setActiveTool('interchange')}>
              立交
            </button>
          </div>
          {/* 修路选项、升级选项和立交选项叠在同一格里、只显示当前的：选项栏的宽度和高度在各模式下相同 */}
          <div className="tongtu-options-stack">
            {ic && (
              <div className="tongtu-options-layer">
                <InterchangeOptions app={app} info={interchange} />
              </div>
            )}
            {toolId === 'upgrade' && (
              <div className="tongtu-options-layer">
                <div className="tongtu-toggles">
                  <button
                    type="button"
                    className={upgrade.reverse ? 'tongtu-toggle on' : 'tongtu-toggle'}
                    title="打开后点或拖过单向路，整条反转行车方向（再选卡片关闭）"
                    onClick={() => app.setUpgradeReverse(!upgrade.reverse)}
                  >
                    反转方向
                  </button>
                </div>
              </div>
            )}
            {/* 升级只用卡片和反转开关，修路选项藏起来但仍占位，选项栏大小不变 */}
            <div className={ic || toolId === 'upgrade' ? 'tongtu-options-layer inactive' : 'tongtu-options-layer'} aria-hidden={ic || toolId === 'upgrade'}>
              {editing?.oneWay && (
                <button type="button" className="tongtu-toggle" title="整条单向路一起反转行车方向" onClick={() => app.reverseRoad()}>
                  反转方向
                </button>
              )}
              {/* 匝道笔的线形一律两端相切，没有模式；开平行时匝道类路按平行路画，模式照常生效 */}
              {(!rampSelected || road.parallel) && (
                <div className="tongtu-segmented">
                  <button
                    type="button"
                    className={road.mode === 'straight' ? 'active' : ''}
                    onClick={() => app.setRoadMode('straight')}
                  >
                    直线 <kbd>1</kbd>
                  </button>
                  <button type="button" className={road.mode === 'curve' ? 'active' : ''} onClick={() => app.setRoadMode('curve')}>
                    曲线 <kbd>2</kbd>
                  </button>
                </div>
              )}
              {/* 曲线的子模式：自动（两端相切自动求）、自由（手放控制点）；平行修路时控制点定整组中心线 */}
              {!rampSelected && road.mode === 'curve' && (
                <div className="tongtu-segmented" title="曲线模式下再按 2 在自动、自由之间切换。自由：起点、控制点（两条切线的交点）、终点三次点击">
                  <button type="button" className={!road.curveFree ? 'active' : ''} onClick={() => app.setRoadCurveFree(false)}>
                    自动
                  </button>
                  <button type="button" className={road.curveFree ? 'active' : ''} onClick={() => app.setRoadCurveFree(true)}>
                    自由
                  </button>
                </div>
              )}
              {rampSelected && (
                <div
                  className="tongtu-segmented"
                  title="匝道设计速度：决定最小半径、最大纵坡的规范对照（城市道路的立交按 CJJ 152 表 5.3.2-1、5.3.3-1，两端都是高速公路的按 JTG/T D21 表 8.2.1、8.3.1）和匝道限速，车按它开；变速车道长度仍按主线设计速度。环形匝道一般 40 km/h，定向匝道 50～80 km/h（JTG/T D21 表 4.3.2）。"
                >
                  <span className="tongtu-segmented-label">设计速度</span>
                  {RAMP_DESIGN_SPEEDS.map((v) => (
                    <button key={v} type="button" className={rampSpeed === v ? 'active' : ''} onClick={() => app.setRampSpeed(v)}>
                      {v}
                    </button>
                  ))}
                </div>
              )}
              {rampSelected && rampLanes === 2 && (
                <div
                  className="tongtu-segmented"
                  title={`出口、入口变速车道的车道数。双车道匝道在设计小时交通量小于单车道设计通行能力时宜取单车道，大于等于时应取双车道（JTG/T D21-2014 第 7.3.1 条）。城市规范没有变速车道长度表，参照公路规范 JTG/T D21 表 10.2.5；接在双车道匝道上时按第 10.4 节（分流取表 10.4.3，合流加 150 m 辅助车道）。`}
                >
                  <button type="button" className={road.junctionLanes === 'single' ? 'active' : ''} onClick={() => app.setJunctionLanes('single')}>
                    出入口 单车道
                  </button>
                  <button type="button" className={road.junctionLanes === 'double' ? 'active' : ''} onClick={() => app.setJunctionLanes('double')}>
                    出入口 双车道变速车道
                  </button>
                </div>
              )}
              <ParallelOptions app={app} road={road} sections={sections} />
              {!rampSelected && !road.parallel && (
                <div
                  className="tongtu-segmented"
                  title="这一笔与已有道路相交时怎么处理。平交（默认）：每个交点按两路实际高差决定，同高生成路口，高差够 5 m 立体交叉，介于两者之间拒绝；高度用 PageUp/PageDown 逐点定，可为负（地下）。下穿、上跨是快捷方式：这一笔里原本平交或净空不足的交点都改成立体交叉，按设计速度对应的规范纵坡自动算纵断面，生成的是普通路段和节点，之后可用调整工具逐个节点修改。设置跨笔保留。按 3 切换。G 输入过坡度时按它的坡度。"
                >
                  <span className="tongtu-segmented-label">交叉</span>
                  {CROSSING_OPTIONS.map(([mode, label]) => (
                    <button key={mode} type="button" className={road.crossing === mode ? 'active' : ''} onClick={() => app.setRoadCrossing(mode)}>
                      {label}
                    </button>
                  ))}
                  <kbd>3</kbd>
                </div>
              )}
              {!rampSelected && !road.parallel && (
                <div
                  className="tongtu-segmented"
                  title="两端都在地面上时路面怎么走。贴地：路面沿平顺后的地形起伏，只画两端，坡度超过 12% 或路面与地面高差超过 6 m 时拒绝；直线：两端高程连直线，离地高的部分是桥，跨谷的桥用它。平地上没有区别。"
                >
                  <span className="tongtu-segmented-label">纵断面</span>
                  {PROFILE_OPTIONS.map(([mode, label]) => (
                    <button key={mode} type="button" className={road.profile === mode ? 'active' : ''} onClick={() => app.setRoadProfile(mode)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <div className="tongtu-toggles">
                {SNAP_TOGGLES.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    title={t.title}
                    aria-pressed={snap[t.key]}
                    className={snap[t.key] ? 'tongtu-toggle on' : 'tongtu-toggle'}
                    onClick={() => app.setSnapSetting(t.key, !snap[t.key])}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="tongtu-elev-row">
                <span title="新放的点比该处地面高出多少">离地</span>
                <button
                  type="button"
                  className="tongtu-step"
                  title="PageDown（Shift −5 m）"
                  onClick={() => app.adjustRoadHeight(-1)}
                  disabled={road.height <= MIN_HEIGHT_ABOVE_GROUND}
                >
                  −
                </button>
                <span className="tongtu-elev">
                  {road.height.toFixed(0)} m{road.height < 0 ? '（隧道）' : ''}
                </span>
                <button
                  type="button"
                  className="tongtu-step"
                  title="PageUp（Shift +5 m）"
                  onClick={() => app.adjustRoadHeight(1)}
                  disabled={road.height >= 30}
                >
                  +
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const PROFILE_OPTIONS = [
  ['terrain', '贴地'],
  ['straight', '直线'],
] as const;

const CROSSING_OPTIONS = [
  ['level', '平交'],
  ['under', '下穿'],
  ['over', '上跨'],
] as const;

function trim(x: number): string {
  return String(Number(x.toFixed(1)));
}

function RoadCard({ info, selected, disabled = false, onSelect }: { info: CrossSectionInfo; selected: boolean; disabled?: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      className={selected ? 'tongtu-card active' : 'tongtu-card'}
      title={disabled ? `${info.fullName}（不能换成这一类，拆了重修）` : info.fullName}
      disabled={disabled}
      onClick={onSelect}
    >
      <div className="tongtu-strip" aria-hidden="true">
        {info.strip.map((p, i) => (
          <span
            key={i}
            style={{
              flexGrow: p.width,
              background: p.color,
              boxShadow: p.divider ? `inset 1px 0 0 ${p.divider}` : undefined,
            }}
          />
        ))}
      </div>
      <div className="tongtu-card-name">{info.name}</div>
      <div className="tongtu-card-meta">
        {info.cells} 格 · {trim(info.width)} m · 限速 {info.speedLimitKmh}
      </div>
    </button>
  );
}

/** 平行开关：条数、间距、每条平行路的横断面（默认与主笔相同）。 */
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
    <div className="tongtu-parallel">
      <button
        type="button"
        className={road.parallel ? 'tongtu-toggle on' : 'tongtu-toggle'}
        aria-pressed={road.parallel}
        title="一笔同时修 2～4 条平行路；笔线是整组中心线，单向路方向以笔为界"
        onClick={() => app.setRoadParallel({ parallel: !road.parallel })}
      >
        平行
      </button>
      {road.parallel && (
        <>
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
          <div className="tongtu-parallel-list" style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: "100%" }} title="从左到右；笔左侧的单向路与笔反向，右侧的与笔同向">
            {road.parallelSections.map((id, i) => (
              <select key={i} style={{ maxWidth: "100%" }} value={id ?? ''} onChange={(e) => setSection(i, e.target.value)}>
                <option value="">{`第 ${i + 1} 条 · 同主笔`}</option>
                {sections.map((c) => (
                  <option key={c.id} value={c.id}>{`第 ${i + 1} 条 · ${c.fullName}`}</option>
                ))}
              </select>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
