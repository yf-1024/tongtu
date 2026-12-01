import { useState } from "react";
import type { AppApi } from "../app/AppApi";
import type { TrafficEditInfo, TrafficMode } from "../tools/trafficEditTypes";
import { JunctionStats } from "./RoadAnalysisPanel";
import { SignalPanel } from "./SignalPanel";
import {
  JunctionDetailPanel,
  LaneLinksPanel,
  MidCrossingPanel,
  UturnOpeningPanel,
} from "./TrafficEditPanels";

/** 路口面板的页：信号与让行、车道功能、掉头与人行横道（地图上点路口选中后直接改）。 */
const PAGES: readonly { readonly id: TrafficMode; readonly label: string }[] = [
  { id: "signal", label: "信号与让行" },
  { id: "links", label: "车道功能" },
  { id: "detail", label: "掉头与人行横道" },
];

/**
 * 选中路口（道路编辑模式下点路口）时的右侧面板：这个路口的交通编辑，统计只是最下面一小块（默认收起）。
 * 沿用交通面板的样式类，信号页的配时编辑器靠它们分区滚动。
 */
export function JunctionEditPanel({
  app,
  edit,
}: {
  app: AppApi;
  edit: TrafficEditInfo;
}) {
  const [statsOpen, setStatsOpen] = useState(false);
  const page = edit.mode;
  const small = page === "uturn" || page === "crossing";
  const node =
    edit.signal?.nodeId ??
    edit.junction?.nodeId ??
    edit.detail?.nodeId ??
    edit.uturn?.nodeId ??
    edit.crossing?.nodeId;
  return (
    <div
      className={`tongtu-panel tongtu-subpanel tongtu-traffic${page === "signal" ? " signal" : ""}`}
    >
      <div className="tongtu-edit-title">
        {page === "uturn"
          ? "掉头开口"
          : page === "crossing"
            ? "路段人行横道"
            : "路口"}
        {node !== undefined && ` #${node}`}
      </div>
      {!small && (
        <div className="tongtu-tabs" role="tablist" aria-label="路口编辑页">
          {PAGES.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === page}
              className={p.id === page ? "tongtu-tab active" : "tongtu-tab"}
              onClick={(e) => {
                e.currentTarget.blur();
                app.setJunctionPage(p.id);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      {page === "uturn" ? (
        <div className="tongtu-traffic-scroll">
          <UturnOpeningPanel app={app} opening={edit.uturn} />
        </div>
      ) : page === "crossing" ? (
        <div className="tongtu-traffic-scroll">
          <MidCrossingPanel app={app} crossing={edit.crossing} />
        </div>
      ) : page === "signal" ? (
        <SignalPanel app={app} signal={edit.signal} wave={null} />
      ) : page === "detail" ? (
        <div className="tongtu-traffic-scroll">
          <JunctionDetailPanel app={app} detail={edit.detail} />
        </div>
      ) : (
        <div className="tongtu-traffic-scroll">
          <LaneLinksPanel app={app} junction={edit.junction} />
        </div>
      )}
      {!small && (
        <div className="tongtu-junction-stats">
          <button
            type="button"
            className="tongtu-btn tongtu-btn-small"
            aria-expanded={statsOpen}
            onClick={() => setStatsOpen(!statsOpen)}
          >
            统计 {statsOpen ? "▾" : "▸"}
          </button>
          {statsOpen && <JunctionStats />}
        </div>
      )}
    </div>
  );
}
