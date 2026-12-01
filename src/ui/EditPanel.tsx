import type { AppApi } from '../app/AppApi';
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
        {info.parts && (
          <div className="tongtu-edit-section">
            <div className="tongtu-edit-label">主辅路合幅：选一幅（从左到右）</div>
            <div className="tongtu-segmented">
              {info.parts.map((p, i) => (
                <button key={i} type="button" className={i === info.part ? 'active' : ''} onClick={() => app.selectRoadPart(i)}>
                  {p.name} · {p.speedKmh}
                </button>
              ))}
            </div>
          </div>
        )}
        {!info.parts && (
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
        )}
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
