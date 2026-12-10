import type { AppApi } from '../app/AppApi';
import type { JunctionMarkInfo, JunctionEditInfo, SegmentEditInfo, MidCrossingInfo, SideOpeningInfo, UturnOpeningInfo, WideningEndInfo } from '../tools/trafficEditTypes';
import { Button, Segmented, Stepper, Switch } from './components';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import './panels.css';

// 交通子面板里车道连接、实线、限速、限行、掉头开口模式的内容（docs/modules/traffic-edit.md）；信号模式在 SignalPanel.tsx。

/** 车道连接页：点选式，连线在地图上点；这里只有恢复默认。 */
export function LaneLinksPanel({ app, junction }: { app: AppApi; junction: JunctionEditInfo | null }) {
  if (!junction) return <div className="panel-note">点击一个路口，查看和编辑车道连接</div>;
  return (
    <div className="panel-stack">
      <div className="panel-row">
        <span className="panel-note">点进口连接点选中，再点出口连接点连上；点连线删除 · {junction.edited ? '车道连接已修改' : '默认车道连接'}</span>
        <Button disabled={!junction.edited} onClick={() => app.resetLaneLinks()}>
          恢复默认
        </Button>
      </div>
    </div>
  );
}

function SegmentTitle({ segment }: { segment: SegmentEditInfo }) {
  return (
    <div className="panel-note">
      选中：{ROAD_CLASS_NAMES[segment.roadClass]} · {segment.crossSectionName}
      {segment.curveSpeedKmh !== null && <div className="panel-warn">急弯限速 {segment.curveSpeedKmh} km/h</div>}
      {segment.gradeSpeedKmh !== null && <div className="panel-warn">陡坡限速 {segment.gradeSpeedKmh} km/h</div>}
    </div>
  );
}

const WIDENING_STEP = 10;
const TAPER_STEP = 5;

/** 展宽模式：路段两端各一行，选加左转或右转专用车道、调展宽段长度（docs/modules/approach-widening.md）。 */
export function WideningPanel({ app, segment }: { app: AppApi; segment: SegmentEditInfo | null }) {
  if (!segment) return <div className="panel-note">点击一段路，在它连着路口的一端加左转或右转专用车道</div>;
  return (
    <div className="panel-stack">
      <SegmentTitle segment={segment} />
      {segment.widening.length === 0 && (
        <div className="panel-note">这段路两端的进口道都不能加车道：要连着平面路口、有驶入路口的机动车道，并且没有附加车道和端点偏移</div>
      )}
      {segment.widening.map((w) => (
        <WideningRow key={w.end} app={app} w={w} />
      ))}
    </div>
  );
}

function WideningRow({ app, w }: { app: AppApi; w: WideningEndInfo }) {
  const cur = w.current;
  const blocked = w.options.filter((o) => o.reasons.length > 0 && o.turn !== cur?.turn);
  return (
    <div className="panel-stack">
      <div className="panel-row">
        <span className="row-label">{w.name}</span>
        <Segmented
          value={cur?.turn ?? 'none'}
          onChange={(v) => app.setApproachWidening(w.end, v === 'none' ? null : v)}
          items={[
            { value: 'none', label: '无' },
            ...w.options.map((o) => {
              const off = o.reasons.length > 0 && o.turn !== cur?.turn;
              return { value: o.turn, label: `加${o.turn === 'left' ? '左转' : '右转'}专用车道`, disabled: off, title: off ? o.reasons.join('；') : undefined };
            }),
          ]}
        />
      </div>
      {cur && (
        <>
          <div className="panel-row">
            <span className="row-label">展宽段长度</span>
            <Stepper
              text={`${Math.round(cur.length * 10) / 10} m`}
              title="展宽段长度"
              minusLabel="展宽段长度减少"
              plusLabel="展宽段长度增加"
              minusDisabled={cur.length - WIDENING_STEP < w.minLength}
              plusDisabled={cur.length + WIDENING_STEP > w.maxLength}
              onMinus={() => app.setApproachWidening(w.end, cur.turn, { length: cur.length - WIDENING_STEP })}
              onPlus={() => app.setApproachWidening(w.end, cur.turn, { length: cur.length + WIDENING_STEP })}
            />
          </div>
          <div className="panel-row">
            <span className="row-label">渐变段长度</span>
            <Stepper
              text={`${cur.taper} m`}
              title="渐变段长度"
              minusLabel="渐变段长度减少"
              plusLabel="渐变段长度增加"
              minusDisabled={cur.taper - TAPER_STEP < w.minTaper}
              plusDisabled={cur.taper + TAPER_STEP > w.maxTaper}
              onMinus={() => app.setApproachWidening(w.end, cur.turn, { taper: cur.taper - TAPER_STEP })}
              onPlus={() => app.setApproachWidening(w.end, cur.turn, { taper: cur.taper + TAPER_STEP })}
            />
          </div>
          <div className="panel-row">
            <span className="row-label">做法</span>
            <Segmented
              value={w.chosenMethod ?? 'auto'}
              onChange={(v) => app.setApproachWidening(w.end, cur.turn, { method: v === 'auto' ? null : v })}
              items={[
                { value: 'auto', label: '自动', title: '按压缩中央分隔带、中线偏移、缩窄进口车道的次序选第一个放得下的' },
                ...w.methods.map((m) => ({ value: m.method, label: m.name, disabled: m.reasons.length > 0, title: m.reasons.length > 0 ? m.reasons.join('；') : undefined })),
              ]}
            />
          </div>
          <div className="panel-note">
            现在用：{w.method}
            {(cur.lanes ?? 1) > 1 ? ` · 新车道 ${cur.lanes} 条` : ''}
            {cur.exitLanes ? ` · 出口道展宽 ${cur.exitLanes} 条` : ''}
            {w.exitNote ? ` · ${w.exitNote}` : ''}
          </div>
        </>
      )}
      {blocked.map((o) => (
        <div key={o.turn} className="panel-note">
          不能加{o.turn === 'left' ? '左转' : '右转'}专用车道：{o.reasons.join('；')}
        </div>
      ))}
    </div>
  );
}

export function UturnOpeningPanel({ app, opening }: { app: AppApi; opening: UturnOpeningInfo | null }) {
  if (!opening) return <div className="panel-note">点击路段放掉头开口，点已有开口选中</div>;
  return (
    <div className="panel-stack">
      <div className="panel-stack">
        {opening.directions.map((d) => (
          <div key={d.segmentId} className="panel-row">
            <span className="row-label">{d.name}</span>
            <Switch
              on={d.on}
              blocked={d.canToggle ? undefined : '至少留一个方向能掉头；不要开口时删除它'}
              onChange={(on) => app.setUturnDirection(d.segmentId, on)}
            >
              允许掉头
            </Switch>
          </div>
        ))}
      </div>
      <div className="panel-row">
        <span className="panel-note">掉头车让对向直行车，不受信号灯控制</span>
        <Button kind="danger" onClick={() => app.removeUturnOpening()}>
          删除开口
        </Button>
      </div>
    </div>
  );
}

export function MidCrossingPanel({ app, crossing }: { app: AppApi; crossing: MidCrossingInfo | null }) {
  if (!crossing) return <div className="panel-note">点击路段放人行横道，点已有横道选中。路段超过 300 m 没有过街设施时，光标旁会提示</div>;
  return (
    <div className="panel-stack">
      <div className="panel-row">
        <span className="row-label">控制方式</span>
        <Segmented
          value={crossing.control}
          onChange={(control) => app.setMidCrossingControl(control)}
          items={[
            { value: 'zebra', label: '斑马线' },
            { value: 'button', label: '行人按钮信号' },
          ]}
        />
      </div>
      <div className="panel-row">
        <span className="panel-note">{crossing.control === 'zebra' ? '车辆在横道前让行人' : '没人按按钮时车辆一直绿灯，有人按了才放行行人'}</span>
        <Button kind="danger" onClick={() => app.removeMidCrossing()}>
          删除横道
        </Button>
      </div>
    </div>
  );
}

export function SideOpeningPanel({ app, side }: { app: AppApi; side: SideOpeningInfo | null }) {
  if (!side) return <div className="panel-note">点主辅路的分隔带放出口、入口，点已有的选中</div>;
  return (
    <div className="panel-stack">
      {side.degrades.map((d) => (
        <span key={d.text} className="panel-warn">
          {d.text}；改法：{d.fix}
        </span>
      ))}
      <span className="panel-note">{side.name === '出口' ? '主路车辆经开口驶入辅路，让辅路直行车' : '辅路车辆经开口驶入主路，让主路直行车'}</span>
      <div className="panel-actions">
        <Button kind="danger" onClick={() => app.removeSideOpening()}>
          删除{side.name}
        </Button>
      </div>
    </div>
  );
}

const UTURN_CHOICES = [
  { id: 'zone', label: '路段掉头段', hint: '在进口道前一段路上掉头，路口里不掉头（默认）' },
  { id: 'inside', label: '路口内掉头', hint: '在路口路面里掉头' },
  { id: 'none', label: '禁止掉头', hint: '这个路口所有进口道都不能掉头' },
] as const;

/** 路口标记页的底部小面板：地图上点、拖标记；这里只放掉头方式（人行横道、待转区全在地图上）。 */
export function JunctionMarkPanel({ app, marks }: { app: AppApi; marks: JunctionMarkInfo | null }) {
  if (!marks) return <div className="panel-note">点击一个路口，在地图上编辑标记</div>;
  if (marks.kind === 'crosswalk') return <div className="panel-note">点人行横道上的圆圈去掉或恢复</div>;
  if (marks.kind === 'zone') return <div className="panel-note">点进口道上的圆圈打开或关闭左转待转区、直行待行区；红圈表示这里放不下</div>;
  return (
    <div className="panel-stack">
      <div className="panel-row">
        <span className="row-label">掉头方式</span>
        <Segmented
          value={marks.uturn}
          onChange={(choice) => app.setJunctionUturn(choice)}
          items={UTURN_CHOICES.map((c) => ({ value: c.id, label: c.label, title: c.hint }))}
        />
      </div>
      {marks.uturn === 'zone' && (
        <div className="panel-note">
          掉头段长 {marks.zoneLength} m{marks.zoneArms > 0 ? ' · 拖地图上掉头段末端的方块改长度' : ''}
        </div>
      )}
      {marks.uturn === 'zone' && marks.fallbackArms.length > 0 && (
        <div className="panel-warn">{marks.fallbackArms.join('、')}：路段太短，放不下掉头段，在路口里掉头</div>
      )}
    </div>
  );
}
