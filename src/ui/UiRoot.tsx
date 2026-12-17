import type { AppApi } from '../app/AppApi';
import { ActionBar } from './ActionBar';
import { InfoViewPanel } from './InfoViewPanel';
import { MenuButton } from './MenuButton';
import { Compass } from './Compass';
import { EditBottomPanel, EditPanel } from './EditPanel';
import { ProfilePanel } from './ProfilePanel';
import { RoadAnalysisPanel } from './RoadAnalysisPanel';
import { RoadSubPanel } from './RoadSubPanel';
import { SectionApplyDialog } from './SectionApplyDialog';
import { SectionEditor } from './SectionEditor';
import { DevStatusInfo, HintBar, NoticeBar, StatusInfo } from './StatusBar';
import { TrafficBar } from './TrafficBar';
import { TrafficSubPanel } from './TrafficSubPanel';
import { VehiclePanel } from './VehiclePanel';
import { ZoningPanel } from './ZoningPanel';
import { useUiStore } from './store';
import './ui.css';

/**
 * 布局，从下往上：居中工具条、操作提示条、道路子面板；右侧面板从屏幕顶到工具条上方；
 * 左上角是指北针和看地下的按钮；右上角是路况条和菜单，选中车辆或路段时面板出现在它们下方；顶部居中是通知；右下角是水深，开发者信息在操作提示条上方靠右。
 */
export function UiRoot({ app }: { app: AppApi }) {
  const devMode = useUiStore((s) => s.devMode);
  return (
    <>
      <Compass app={app} />
      <TrafficBar app={app} />
      <MenuButton app={app} />
      <NoticeBar />
      <StatusInfo />
      <VehiclePanel app={app} />
      <RoadAnalysisPanel app={app} />
      <SectionApplyDialog app={app} />
      <div className="tongtu-screen">
        <div className="tongtu-side">
          <InfoViewPanel app={app} />
          <EditPanel app={app} />
          <TrafficSubPanel app={app} />
          <ZoningPanel app={app} />
        </div>
        <div className="tongtu-dock">
          <div className="tongtu-bottom">
            <ProfilePanel app={app} />
            <SectionEditor app={app} />
            <RoadSubPanel app={app} />
            <EditBottomPanel app={app} />
            {devMode && <DevStatusInfo />}
            <HintBar />
            <ActionBar app={app} />
          </div>
        </div>
      </div>
    </>
  );
}
