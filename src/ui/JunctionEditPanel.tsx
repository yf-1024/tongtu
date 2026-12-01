import type { AppApi } from "../app/AppApi";
import type { TrafficEditInfo } from "../tools/trafficEditTypes";
import { MidCrossingPanel, UturnOpeningPanel } from "./TrafficEditPanels";

/**
 * 选中掉头开口或路段人行横道时的小面板（没有圆盘：位置直接在地图上拖，Delete 删除，面板只放地图上表达不了的设置）。
 * 沿用交通面板的样式类。
 */
export function JunctionEditPanel({
  app,
  edit,
}: {
  app: AppApi;
  edit: TrafficEditInfo;
}) {
  const page = edit.mode;
  if (page !== "uturn" && page !== "crossing") return null;
  const node = edit.uturn?.nodeId ?? edit.crossing?.nodeId;
  return (
    <div className="tongtu-panel tongtu-subpanel tongtu-traffic">
      <div className="tongtu-edit-title">
        {page === "uturn" ? "掉头开口" : "路段人行横道"}
        {node !== undefined && ` #${node}`}
      </div>
      <div className="tongtu-traffic-scroll">
        {page === "uturn" ? (
          <UturnOpeningPanel app={app} opening={edit.uturn} />
        ) : (
          <MidCrossingPanel app={app} crossing={edit.crossing} />
        )}
      </div>
    </div>
  );
}
