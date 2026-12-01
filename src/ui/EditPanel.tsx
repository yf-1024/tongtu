import type { AppApi } from '../app/AppApi';
import { useUiStore } from './store';
import { BANNABLE_TYPES, SPEED_OPTIONS, otherSpeedOptions, setBan } from './vehicleRuleOptions';
import { JunctionEditPanel } from './JunctionEditPanel';

/** 实线长度每步（米）和上限，与原交通工具的"禁止变道"页一致。 */
const SOLID_STEP = 10;
const SOLID_MAX = 100;

/** 按钮点完就放掉焦点，否则空格（暂停 / 继续）会再按一次这个按钮。 */
const blurAfter = (fn: () => void) => (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.blur();
  fn();
};

/**
 * 点选编辑的右侧面板：编辑模式或修路时选中了路就显示这条路的交通属性（限速、限行、禁止变道、方向、删除），多选时一起改；
 * 选中路口时显示路口的交通编辑（JunctionEditPanel）。换路型在建造菜单里用"替换"。
 */
export function EditPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const info = useUiStore((s) => s.edit);
  const junction = useUiStore((s) => s.junctionEdit);
  if (toolId === 'edit' && (junction.signal !== null || junction.junction !== null || junction.detail !== null || junction.uturn !== null || junction.crossing !== null)) return <JunctionEditPanel app={app} edit={junction} />;
  if (!info || (toolId !== 'edit' && toolId !== 'road')) return null;
  const title =
    info.itemCount > 1
      ? `已选 ${info.itemCount} 处，共 ${info.segmentCount} 段`
      : info.level === 'road'
        ? `整条路（${info.segmentCount} 段）`
        : '一段路';
  const set = (patch: Parameters<AppApi['setRoadTraffic']>[0], label: string) => blurAfter(() => app.setRoadTraffic(patch, label));
  const solid = info.solidLength;
  return (
    <div className="tongtu-panel tongtu-edit-panel">
      <div className="tongtu-edit-title">{title}</div>
      <div className="tongtu-edit-body">
        <div className="tongtu-edit-section">
          <div className="tongtu-edit-label">限速（km/h）{info.speedKmh === null && '（选中的不一致）'}</div>
          <div className="tongtu-segmented tongtu-edit-speeds">
            {SPEED_OPTIONS.filter((v): v is number => v !== null).map((v) => (
              <button key={v} type="button" className={v === info.speedKmh ? 'active' : ''} onClick={blurAfter(() => app.setRoadSpeed(v))}>
                {v}
              </button>
            ))}
          </div>
        </div>
        {info.speedKmh !== null && (
          <div className="tongtu-edit-section">
            <div className="tongtu-edit-label">除小客车外的限速（货车、大客车）{info.otherSpeedKmh === undefined && '（选中的不一致）'}</div>
            <div className="tongtu-segmented tongtu-edit-speeds">
              {otherSpeedOptions(info.speedKmh).map((v) => (
                <button
                  key={v ?? 'same'}
                  type="button"
                  className={v === info.otherSpeedKmh ? 'active' : ''}
                  onClick={set({ otherSpeedLimitKmh: v }, '修改除小客车外的限速')}
                >
                  {v === null ? '同路段' : v}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="tongtu-edit-section">
          <div className="tongtu-edit-label">车型限行</div>
          <div className="tongtu-toggles">
            {BANNABLE_TYPES.map((t) => {
              const on = ((info.bannedAll >> t.type) & 1) === 1;
              const some = !on && ((info.bannedAny >> t.type) & 1) === 1;
              return (
                <button
                  key={t.type}
                  type="button"
                  className={on ? 'tongtu-toggle on' : 'tongtu-toggle'}
                  title={some ? '选中的路段里只有部分禁止；点一下全部禁止（其他车型的禁令也按有禁令的段统一）' : undefined}
                  onClick={set({ bannedVehicleTypes: setBan(info.bannedAny, t.type, !on) }, '修改限行')}
                >
                  禁止{t.name}
                  {some && '（部分）'}
                </button>
              );
            })}
          </div>
        </div>
        <div className="tongtu-edit-section">
          <div className="tongtu-edit-label">禁止变道</div>
          <div className="tongtu-segmented">
            <button type="button" className={info.noLaneChange === 'none' ? 'active' : ''} onClick={set({ noLaneChange: false }, '取消整段禁止变道')}>
              允许变道
            </button>
            <button type="button" className={info.noLaneChange === 'all' ? 'active' : ''} onClick={set({ noLaneChange: true }, '整段禁止变道')}>
              整段禁止{info.noLaneChange === 'mixed' && '（部分）'}
            </button>
          </div>
          <div className="tongtu-traffic-row">
            <span>进口道实线长度</span>
            <div className="tongtu-elev-row">
              <button
                type="button"
                className="tongtu-step"
                disabled={solid === null || solid <= 0}
                onClick={set({ approachSolidLength: Math.max(0, (solid ?? 0) - SOLID_STEP) }, '修改进口道实线长度')}
              >
                −
              </button>
              <span className="tongtu-elev tongtu-solid-value">{solid === null ? '不一致' : `${solid} m`}</span>
              <button
                type="button"
                className="tongtu-step"
                disabled={solid === null || solid >= SOLID_MAX}
                onClick={set({ approachSolidLength: Math.min(SOLID_MAX, (solid ?? 0) + SOLID_STEP) }, '修改进口道实线长度')}
              >
                +
              </button>
            </div>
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

/** 点击处旁边的一排快捷按钮：反转方向、加掉头开口、加人行横道、删除；只在编辑模式、选中一项时显示。 */
export function QuickButtons({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const info = useUiStore((s) => s.edit);
  if (!info?.anchor || toolId !== 'edit') return null;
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
