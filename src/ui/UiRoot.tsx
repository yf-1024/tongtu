import type { AppApi } from '../app/AppApi';
import { ActionBar } from './ActionBar';
import { Compass } from './Compass';
import { EditPanel, QuickButtons } from './EditPanel';
import { ProfilePanel } from './ProfilePanel';
import { RoadAnalysisPanel } from './RoadAnalysisPanel';
import { RoadSubPanel } from './RoadSubPanel';
import { StatusBar } from './StatusBar';
import { TrafficLayerLegend } from './TrafficLayerLegend';
import { TrafficSubPanel } from './TrafficSubPanel';
import { VehiclePanel } from './VehiclePanel';
import './ui.css';

/**
 * 天际线式布局，从下往上：通栏状态栏、居中操作栏、道路子面板；交通面板在右侧，从屏幕顶到操作栏上方；
 * 左上角是指北针，选中车辆时指北针下方是车辆信息面板；分析图层打开时侧栏区域左下角（底部面板上方）是图例。
 */
export function UiRoot({ app }: { app: AppApi }) {
  return (
    <>
      <Compass app={app} />
      <VehiclePanel app={app} />
      <RoadAnalysisPanel app={app} />
      <QuickButtons app={app} />
      <div className="tongtu-screen">
        <div className="tongtu-side">
          <TrafficLayerLegend />
          <EditPanel app={app} />
          <TrafficSubPanel app={app} />
        </div>
        <div className="tongtu-dock">
          <div className="tongtu-bottom">
            <ProfilePanel app={app} />
            <RoadSubPanel app={app} />
            <ActionBar app={app} />
          </div>
          <StatusBar app={app} />
        </div>
      </div>
    </>
  );
}
