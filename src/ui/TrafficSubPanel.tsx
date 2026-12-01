import { useEffect, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { SignalPanel } from './SignalPanel';
import { useUiStore } from './store';
import { JunctionDetailPanel, LaneLinksPanel, SolidLinePanel, SpeedLimitPanel, MidCrossingPanel, TRAFFIC_GROUPS, type TrafficPage, UturnOpeningPanel, VehicleBanPanel, WideningPanel } from './TrafficEditPanels';

/** 选中"交通"时出现在屏幕右侧：顶部两行是分组和组里的页，下面是当前页的内容。 */
export function TrafficSubPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'traffic');
  const edit = useUiStore((s) => s.trafficEdit);
  // 每组上次看的页：点分组回到这一页
  const [lastPages, setLastPages] = useState<readonly TrafficPage[]>(() => TRAFFIC_GROUPS.map((g) => g.pages[0]!.id));
  const page: TrafficPage = edit.mode === 'signal' && edit.greenWave ? 'wave' : edit.mode;
  // 没选中对象（stats）时不属于任何一组，面板显示第一组的页签和一句操作说明
  const found = TRAFFIC_GROUPS.findIndex((g) => g.pages.some((p) => p.id === page));
  const groupIndex = Math.max(0, found);
  // 绿波的"完成"、Esc 也会换页，所以按当前页记，而不是只在点页签时记
  useEffect(() => {
    if (found >= 0) setLastPages((old) => old.map((p, i) => (i === found ? page : p)));
  }, [page, found]);
  if (!active) return null;
  const group = TRAFFIC_GROUPS[groupIndex]!;
  const open = (next: TrafficPage) => {
    if (next === page) return;
    if (next === 'wave') {
      app.setTrafficMode('signal');
      app.editGreenWave({ kind: 'enter' });
    } else if (page === 'wave' && next === 'signal') {
      app.editGreenWave({ kind: 'exit' });
    } else {
      app.setTrafficMode(next);
    }
  };
  const modeClass = page === 'signal' || page === 'wave' ? ` ${page === 'wave' ? 'signal' : page}` : '';
  return (
    <div className={`tongtu-panel tongtu-subpanel tongtu-traffic${modeClass}`}>
      <div className="tongtu-tabs" role="tablist" aria-label="交通面板分组">
        {TRAFFIC_GROUPS.map((g, gi) => (
          <button
            key={g.label}
            type="button"
            role="tab"
            aria-selected={found >= 0 && gi === groupIndex}
            className={found >= 0 && gi === groupIndex ? 'tongtu-tab active' : 'tongtu-tab'}
            onClick={(e) => {
              e.currentTarget.blur();
              open(lastPages[gi]!);
            }}
          >
            {g.label}
          </button>
        ))}
      </div>
      {group.pages.length > 1 && (
        <div className="tongtu-tabs tongtu-subtabs" role="tablist" aria-label={group.label}>
          {group.pages.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === page}
              className={p.id === page ? 'tongtu-tab active' : 'tongtu-tab'}
              onClick={(e) => {
                e.currentTarget.blur();
                open(p.id);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      {edit.mode === 'signal' ? (
        // 信号与让行、绿波页的标题行、配时编辑器各自分区滚动（signal.css）
        <SignalPanel app={app} signal={edit.signal} wave={edit.greenWave} />
      ) : (
        <div className="tongtu-traffic-scroll">
          {edit.mode === 'stats' && <div className="tongtu-traffic-idle">点路口改信号、让行、车道功能，点路段改限速、车型限行等；看全城交通数据用左下角的“信息视图”。</div>}
          {edit.mode === 'links' && <LaneLinksPanel app={app} junction={edit.junction} />}
          {edit.mode === 'detail' && <JunctionDetailPanel app={app} detail={edit.detail} />}
          {edit.mode === 'solid' && <SolidLinePanel app={app} segment={edit.segment} />}
          {edit.mode === 'speed' && <SpeedLimitPanel app={app} segment={edit.segment} />}
          {edit.mode === 'ban' && <VehicleBanPanel app={app} segment={edit.segment} />}
          {edit.mode === 'widen' && <WideningPanel app={app} segment={edit.segment} />}
          {edit.mode === 'uturn' && <UturnOpeningPanel app={app} opening={edit.uturn} />}
          {edit.mode === 'crossing' && <MidCrossingPanel app={app} crossing={edit.crossing} />}
        </div>
      )}
    </div>
  );
}
