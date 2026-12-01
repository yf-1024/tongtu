import type { AppApi } from '../app/AppApi';
import type { EditPanelInfo } from '../tools/RoadEditor';
import type { RoadClass } from '../core/network/types';
import { RoadCard } from './RoadCard';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { roadCardGroups } from './roadPanelCards';
import { useUiStore } from './store';
import { SPEED_OPTIONS } from './vehicleRuleOptions';

const CLASS_ORDER: readonly RoadClass[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'];

/** 点选编辑的右侧面板：不拿工具或修路时选中了路就显示，改选中路段的横断面、限速、方向，或删除。 */
export function EditPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const info = useUiStore((s) => s.edit);
  const sections = useUiStore((s) => s.crossSections);
  if (!info || (toolId !== 'browse' && toolId !== 'road')) return null;
  const allowed = new Set(info.options);
  const title =
    info.itemCount > 1
      ? `已选 ${info.itemCount} 处，共 ${info.segmentCount} 段`
      : info.level === 'road'
        ? `整条路（${info.segmentCount} 段）`
        : '一段路';
  const classes = CLASS_ORDER.filter((rc) => sections.some((c) => c.roadClass === rc && (c.id === info.crossSectionId || allowed.has(c.id))));
  return (
    <div className="tongtu-panel tongtu-edit-panel">
      <div className="tongtu-edit-title">{title}</div>
      <div className="tongtu-edit-body">
        <div className="tongtu-edit-section">
          <div className="tongtu-edit-label">横断面{info.crossSectionId === null && '（选中的不一致）'}</div>
          <div className="tongtu-edit-cards">
            {classes.map((rc) =>
              roadCardGroups(sections, rc).map((g) => {
                const cards = g.cards.filter((c) => c.crossSectionId === info.crossSectionId || allowed.has(c.crossSectionId));
                if (cards.length === 0) return null;
                return (
                  <div key={`${rc}-${g.title ?? ''}`} className="tongtu-edit-group">
                    <div className="tongtu-card-group-title-row">{g.title ?? ROAD_CLASS_NAMES[rc]}</div>
                    {cards.map((c) => (
                      <RoadCard key={c.key} info={c.info} selected={c.crossSectionId === info.crossSectionId} onSelect={() => app.changeRoadSection(c.crossSectionId)} />
                    ))}
                  </div>
                );
              }),
            )}
            {classes.length === 0 && <div className="tongtu-edit-note">选中的路类别不同或不能换横断面（拆了重修）</div>}
          </div>
        </div>
        <div className="tongtu-edit-section">
          <div className="tongtu-edit-label">限速（km/h）{info.speedKmh === null && '（选中的不一致）'}</div>
          <div className="tongtu-segmented tongtu-edit-speeds">
            {SPEED_OPTIONS.filter((v): v is number => v !== null).map((v) => (
              <button key={v} type="button" className={v === info.speedKmh ? 'active' : ''} onClick={() => app.setRoadSpeed(v)}>
                {v}
              </button>
            ))}
          </div>
        </div>
        {info.rampLane && <RampLaneSection app={app} lane={info.rampLane} />}
        <div className="tongtu-edit-actions">
          {info.oneWay && (
            <button type="button" className="tongtu-toggle" title="选中的单向路反转行车方向" onClick={() => app.reverseRoad()}>
              反转方向
            </button>
          )}
          <button type="button" className="tongtu-toggle tongtu-edit-delete" title="删除选中的路段（Delete）" onClick={() => app.deleteSelectedRoad()}>
            删除
          </button>
        </div>
      </div>
    </div>
  );
}

const LANE_LENGTH_STEP = 10;

/** 选中分合流点时的变速车道设定：改过的项深色，"恢复自动"回到自动取值；放不下的修改由 core 拒绝并提示。 */
function RampLaneSection({ app, lane }: { app: AppApi; lane: NonNullable<EditPanelInfo['rampLane']> }) {
  const { state, custom } = lane;
  const exit = state.kind === 'exit';
  const isCustom = Object.keys(custom).length > 0;
  const row = (on: boolean) => `tongtu-edit-section tongtu-lane-row${on ? ' custom' : ''}`;
  return (
    <>
      <div className="tongtu-edit-label">{exit ? '分流点变速车道' : '合流点变速车道'}</div>
      {state.form !== null && (
        <div className={row(custom.form !== undefined)}>
          <div className="tongtu-edit-label">形式</div>
          <div className="tongtu-segmented">
            <button type="button" className={state.form === 'direct' ? 'active' : ''} onClick={() => app.changeRampLane({ form: 'direct' })}>
              直接式
            </button>
            <button type="button" className={state.form === 'parallel' ? 'active' : ''} onClick={() => app.changeRampLane({ form: 'parallel' })}>
              平行式
            </button>
          </div>
        </div>
      )}
      {state.length !== null && (
        <div className={row(custom.length !== undefined)}>
          <div className="tongtu-edit-label">长度</div>
          <div className="tongtu-elev-row">
            <button type="button" className="tongtu-step" onClick={() => app.changeRampLane({ length: Math.max(LANE_LENGTH_STEP, Math.round(state.length! / LANE_LENGTH_STEP) * LANE_LENGTH_STEP - LANE_LENGTH_STEP) })}>
              −
            </button>
            <span>{state.length.toFixed(0)} m</span>
            <button type="button" className="tongtu-step" onClick={() => app.changeRampLane({ length: Math.round(state.length! / LANE_LENGTH_STEP) * LANE_LENGTH_STEP + LANE_LENGTH_STEP })}>
              +
            </button>
          </div>
        </div>
      )}
      <div className={row(custom.through !== undefined)}>
        <button type="button" className={`tongtu-toggle${state.through ? ' on' : ''}`} title={exit ? '与下游入口匝道接成一条辅助车道' : '与上游出口匝道接成一条辅助车道'} onClick={() => app.changeRampLane({ through: !state.through })}>
          {exit ? '与下游入口贯通' : '与上游出口贯通'}
        </button>
      </div>
      <div className={row(custom.laneChange !== undefined)}>
        <button type="button" className={`tongtu-toggle${state.laneChange ? ' on' : ''}`} title="主线车道数在这里增减（取消后是普通变速车道）" onClick={() => app.changeRampLane({ laneChange: !state.laneChange })}>
          主线车道数增减
        </button>
      </div>
      {isCustom && (
        <button type="button" className="tongtu-toggle" onClick={() => app.changeRampLane({ form: null, length: null, through: null, laneChange: null })}>
          恢复自动
        </button>
      )}
    </>
  );
}

/** 点击处旁边的一排快捷按钮：反转方向、加掉头开口、加人行横道、删除；只在不拿工具、选中一项时显示。 */
export function QuickButtons({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const info = useUiStore((s) => s.edit);
  if (!info?.anchor || toolId !== 'browse') return null;
  return (
    <div className="tongtu-quick" style={{ left: info.anchor.x + 14, top: info.anchor.y + 14 }}>
      {info.oneWay && (
        <button type="button" title="反转方向" onClick={() => app.reverseRoad()}>
          反转
        </button>
      )}
      <button type="button" title="在点击处加掉头开口" onClick={() => app.addAtClick('uturn')}>
        掉头
      </button>
      <button type="button" title="在点击处加路段人行横道" onClick={() => app.addAtClick('crossing')}>
        人行横道
      </button>
      <button type="button" title="删除选中的路段" onClick={() => app.deleteSelectedRoad()}>
        删除
      </button>
    </div>
  );
}
