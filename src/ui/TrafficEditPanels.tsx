import type { AppApi } from '../app/AppApi';
import type { JunctionDetailInfo, JunctionEditInfo, SegmentEditInfo, MidCrossingInfo, TrafficMode, UturnOpeningInfo, WideningEndInfo } from '../tools/trafficEditTypes';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { BANNABLE_TYPES, SPEED_OPTIONS, otherSpeedOptions, setBan } from './vehicleRuleOptions';

// 交通子面板里车道连接、实线、限速、限行、掉头开口模式的内容（docs/modules/traffic-edit.md）；信号模式在 SignalPanel.tsx。

/** 交通面板的页：交通模式，另加绿波（信号模式里的绿波工具）。 */
export type TrafficPage = TrafficMode | 'wave';

/** 交通面板的分组和页，页名按规范叫法定（理由见 docs/design/traffic.md"交通面板"）。 */
export const TRAFFIC_GROUPS: readonly { readonly label: string; readonly pages: readonly { readonly id: TrafficPage; readonly label: string }[] }[] = [
  { label: '交通统计', pages: [{ id: 'stats', label: '交通统计' }] },
  {
    label: '路口设置',
    pages: [
      { id: 'signal', label: '信号与让行' },
      { id: 'wave', label: '绿波' },
      { id: 'links', label: '车道功能' },
      { id: 'detail', label: '掉头与人行横道' },
    ],
  },
  {
    label: '路段设置',
    pages: [
      { id: 'solid', label: '禁止变道' },
      { id: 'speed', label: '限速' },
      { id: 'ban', label: '车型限行' },
      { id: 'widen', label: '进口道加车道' },
      { id: 'uturn', label: '路段掉头' },
      { id: 'crossing', label: '路段人行横道' },
    ],
  },
];

const SOLID_STEP = 10;
const SOLID_MAX = 100;

/** 按钮点完就放掉焦点，否则空格（暂停 / 继续）会再按一次这个按钮。 */
function blurAfter(fn: () => void) {
  return (e: { currentTarget: HTMLElement }) => {
    e.currentTarget.blur();
    fn();
  };
}

export function LaneLinksPanel({ app, junction }: { app: AppApi; junction: JunctionEditInfo | null }) {
  if (!junction) return <div className="tongtu-traffic-empty">点击一个路口，查看和编辑车道连接</div>;
  return (
    <div className="tongtu-traffic-edit">
      <div className="tongtu-traffic-legend">
        <span><i className="dot in" />驶入车道</span>
        <span><i className="dot out" />驶出车道</span>
        <span><i className="bar straight" />直行</span>
        <span><i className="bar left" />左转</span>
        <span><i className="bar right" />右转</span>
        <span><i className="bar uturn" />掉头</span>
      </div>
      <div className="tongtu-approaches">
        {junction.approaches.map((a) => (
          <div key={a.segmentId} className="tongtu-approach">
            <span className="tongtu-approach-name">{a.name}</span>
            <div className="tongtu-toggles">
              <button
                type="button"
                className={a.noLeft ? 'tongtu-toggle on' : 'tongtu-toggle'}
                disabled={!a.canLeft}
                title={a.canLeft ? undefined : '这个进口本来就不能左转'}
                onClick={blurAfter(() => app.setTurnBan(a.segmentId, 'left', !a.noLeft))}
              >
                禁止左转
              </button>
              <button
                type="button"
                className={a.noUturn ? 'tongtu-toggle on' : 'tongtu-toggle'}
                disabled={!a.canUturn}
                title={a.canUturn ? undefined : '这个进口本来就不能掉头'}
                onClick={blurAfter(() => app.setTurnBan(a.segmentId, 'uturn', !a.noUturn))}
              >
                禁止掉头
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="tongtu-traffic-actions">
        <span className="tongtu-traffic-note">{junction.edited ? '车道连接已修改' : '默认车道连接'}</span>
        <button type="button" className="tongtu-btn" disabled={!junction.edited} onClick={blurAfter(() => app.resetLaneLinks())}>
          恢复默认
        </button>
      </div>
    </div>
  );
}

function SegmentTitle({ segment }: { segment: SegmentEditInfo }) {
  return (
    <div className="tongtu-traffic-note">
      选中：{ROAD_CLASS_NAMES[segment.roadClass]} · {segment.crossSectionName}
      {segment.curveSpeedKmh !== null && <div className="tongtu-traffic-warn">急弯限速 {segment.curveSpeedKmh} km/h</div>}
      {segment.gradeSpeedKmh !== null && <div className="tongtu-traffic-warn">陡坡限速 {segment.gradeSpeedKmh} km/h</div>}
    </div>
  );
}

export function SolidLinePanel({ app, segment }: { app: AppApi; segment: SegmentEditInfo | null }) {
  if (!segment) return <div className="tongtu-traffic-empty">点击一段路，设定进口道实线长度和整段禁止变道</div>;
  const len = segment.approachSolidLength;
  const setLen = (v: number) => app.setSegmentTraffic({ approachSolidLength: v });
  return (
    <div className="tongtu-traffic-edit">
      <SegmentTitle segment={segment} />
      <div className="tongtu-traffic-row">
        <span>进口道实线长度</span>
        <div className="tongtu-elev-row">
          <button type="button" className="tongtu-step" disabled={len <= 0} onClick={blurAfter(() => setLen(Math.max(0, len - SOLID_STEP)))}>
            −
          </button>
          <span className="tongtu-elev tongtu-solid-value">
            {len} m{segment.approachSolidCustom ? '' : '（默认）'}
          </span>
          <button
            type="button"
            className="tongtu-step"
            disabled={len >= SOLID_MAX}
            onClick={blurAfter(() => setLen(Math.min(SOLID_MAX, len + SOLID_STEP)))}
          >
            +
          </button>
        </div>
      </div>
      <div className="tongtu-traffic-row">
        <span>整段禁止变道</span>
        <div className="tongtu-segmented">
          <button
            type="button"
            className={segment.noLaneChange ? '' : 'active'}
            onClick={blurAfter(() => app.setSegmentTraffic({ noLaneChange: false }))}
          >
            允许变道
          </button>
          <button
            type="button"
            className={segment.noLaneChange ? 'active' : ''}
            onClick={blurAfter(() => app.setSegmentTraffic({ noLaneChange: true }))}
          >
            禁止变道
          </button>
        </div>
      </div>
    </div>
  );
}

export function SpeedLimitPanel({ app, segment }: { app: AppApi; segment: SegmentEditInfo | null }) {
  if (!segment) return <div className="tongtu-traffic-empty">点击一段路设定限速；路段中间的标志是现在的限速</div>;
  return (
    <div className="tongtu-traffic-edit">
      <SegmentTitle segment={segment} />
      <div className="tongtu-speed-options">
        {SPEED_OPTIONS.map((v) => {
          const active = v === segment.speedLimitKmh;
          return (
            <button
              key={v ?? 'default'}
              type="button"
              className={active ? 'tongtu-speed-option active' : 'tongtu-speed-option'}
              onClick={blurAfter(() => app.setSegmentTraffic({ speedLimitKmh: v }))}
            >
              {v === null ? `按道路默认（${segment.defaultSpeedKmh}）` : v}
            </button>
          );
        })}
      </div>
      <div className="tongtu-traffic-row">
        <span>除小客车外</span>
      </div>
      <div className="tongtu-speed-options">
        {otherSpeedOptions(segment.speedLimitKmh ?? segment.defaultSpeedKmh).map((v) => (
          <button
            key={v ?? 'same'}
            type="button"
            className={v === segment.otherSpeedLimitKmh ? 'tongtu-speed-option active' : 'tongtu-speed-option'}
            onClick={blurAfter(() => app.setSegmentTraffic({ otherSpeedLimitKmh: v }))}
          >
            {v === null ? '同路段限速' : v}
          </button>
        ))}
      </div>
      <div className="tongtu-traffic-note">单位 km/h；"除小客车外"对小货车、大货车、大客车生效</div>
    </div>
  );
}

export function VehicleBanPanel({ app, segment }: { app: AppApi; segment: SegmentEditInfo | null }) {
  if (!segment) return <div className="tongtu-traffic-empty">点击一段路设定禁止驶入的车型；路段中间的标志是现在的限行</div>;
  const mask = segment.bannedVehicleTypes;
  return (
    <div className="tongtu-traffic-edit">
      <SegmentTitle segment={segment} />
      <div className="tongtu-toggles">
        {BANNABLE_TYPES.map((t) => {
          const on = ((mask >> t.type) & 1) === 1;
          return (
            <button
              key={t.type}
              type="button"
              className={on ? 'tongtu-toggle on' : 'tongtu-toggle'}
              onClick={blurAfter(() => app.setSegmentTraffic({ bannedVehicleTypes: setBan(mask, t.type, !on) }))}
            >
              禁止{t.name}
            </button>
          );
        })}
      </div>
      <div className="tongtu-traffic-note">被禁的车型绕行；起点在这段路上的这类出行不出发</div>
    </div>
  );
}

const WIDENING_STEP = 10;
const TAPER_STEP = 5;
const ZONE_STEP = 5;
const CROSSWALK_SHIFT_STEP = 1;

/** 展宽模式：路段两端各一行，选加左转或右转专用车道、调展宽段长度（docs/modules/approach-widening.md）。 */
export function WideningPanel({ app, segment }: { app: AppApi; segment: SegmentEditInfo | null }) {
  if (!segment) return <div className="tongtu-traffic-empty">点击一段路，在它连着路口的一端加左转或右转专用车道</div>;
  return (
    <div className="tongtu-traffic-edit">
      <SegmentTitle segment={segment} />
      {segment.widening.length === 0 && <div className="tongtu-traffic-note">这段路两端的进口道都不能加车道：要连着平面路口、有驶入路口的机动车道，并且没有附加车道和端点偏移</div>}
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
    <div className="tongtu-widening">
      <div className="tongtu-traffic-row">
        <span>{w.name}</span>
        <div className="tongtu-segmented">
          <button type="button" className={cur ? '' : 'active'} onClick={blurAfter(() => app.setApproachWidening(w.end, null))}>
            无
          </button>
          {w.options.map((o) => {
            const off = o.reasons.length > 0 && o.turn !== cur?.turn;
            return (
              <button
                key={o.turn}
                type="button"
                className={cur?.turn === o.turn ? 'active' : ''}
                disabled={off}
                title={off ? o.reasons.join('；') : undefined}
                onClick={blurAfter(() => app.setApproachWidening(w.end, o.turn))}
              >
                加{o.turn === 'left' ? '左转' : '右转'}专用车道
              </button>
            );
          })}
        </div>
      </div>
      {cur && (
        <>
          <div className="tongtu-traffic-row">
            <span>展宽段长度</span>
            <div className="tongtu-elev-row">
              <button
                type="button"
                className="tongtu-step"
                disabled={cur.length - WIDENING_STEP < w.minLength}
                onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { length: cur.length - WIDENING_STEP }))}
              >
                −
              </button>
              <span className="tongtu-elev tongtu-solid-value">{cur.length} m</span>
              <button
                type="button"
                className="tongtu-step"
                disabled={cur.length + WIDENING_STEP > w.maxLength}
                onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { length: cur.length + WIDENING_STEP }))}
              >
                +
              </button>
            </div>
          </div>
          <div className="tongtu-traffic-row">
            <span>渐变段长度</span>
            <div className="tongtu-elev-row">
              <button
                type="button"
                className="tongtu-step"
                disabled={cur.taper - TAPER_STEP < w.minTaper}
                onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { taper: cur.taper - TAPER_STEP }))}
              >
                −
              </button>
              <span className="tongtu-elev tongtu-solid-value">{cur.taper} m</span>
              <button
                type="button"
                className="tongtu-step"
                disabled={cur.taper + TAPER_STEP > w.maxTaper}
                onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { taper: cur.taper + TAPER_STEP }))}
              >
                +
              </button>
            </div>
          </div>
          <div className="tongtu-traffic-row">
            <span>做法</span>
            <div className="tongtu-segmented">
              <button type="button" className={w.chosenMethod === null ? 'active' : ''} title="按压缩中央分隔带、中线偏移、缩窄进口车道的次序选第一个放得下的" onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { method: null }))}>
                自动
              </button>
              {w.methods.map((m) => (
                <button
                  key={m.method}
                  type="button"
                  className={w.chosenMethod === m.method ? 'active' : ''}
                  disabled={m.reasons.length > 0}
                  title={m.reasons.length > 0 ? m.reasons.join('；') : undefined}
                  onClick={blurAfter(() => app.setApproachWidening(w.end, cur.turn, { method: m.method }))}
                >
                  {m.name}
                </button>
              ))}
            </div>
          </div>
          <div className="tongtu-traffic-note">
            现在用：{w.method}
            {w.exitNote ? ` · ${w.exitNote}` : ''}
          </div>
        </>
      )}
      {blocked.map((o) => (
        <div key={o.turn} className="tongtu-traffic-note tongtu-widening-reason">
          不能加{o.turn === 'left' ? '左转' : '右转'}专用车道：{o.reasons.join('；')}
        </div>
      ))}
    </div>
  );
}

export function UturnOpeningPanel({ app, opening }: { app: AppApi; opening: UturnOpeningInfo | null }) {
  if (!opening) return <div className="tongtu-traffic-empty">点击路段放掉头开口，点已有开口选中</div>;
  return (
    <div className="tongtu-traffic-edit">
      <div className="tongtu-approaches">
        {opening.directions.map((d) => (
          <div key={d.segmentId} className="tongtu-approach">
            <span className="tongtu-approach-name">{d.name}</span>
            <div className="tongtu-toggles">
              <button
                type="button"
                className={d.on ? 'tongtu-toggle on' : 'tongtu-toggle'}
                disabled={!d.canToggle}
                title={d.canToggle ? undefined : '至少留一个方向能掉头；不要开口时删除它'}
                onClick={blurAfter(() => app.setUturnDirection(d.segmentId, !d.on))}
              >
                允许掉头
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="tongtu-traffic-actions">
        <span className="tongtu-traffic-note">掉头车让对向直行车，不受信号灯控制</span>
        <button type="button" className="tongtu-btn" onClick={blurAfter(() => app.removeUturnOpening())}>
          删除开口
        </button>
      </div>
    </div>
  );
}

export function MidCrossingPanel({ app, crossing }: { app: AppApi; crossing: MidCrossingInfo | null }) {
  if (!crossing) return <div className="tongtu-traffic-empty">点击路段放人行横道，点已有横道选中。路段超过 300 m 没有过街设施时，光标旁会提示</div>;
  return (
    <div className="tongtu-traffic-edit">
      <div className="tongtu-approaches">
        <div className="tongtu-approach">
          <span className="tongtu-approach-name">控制方式</span>
          <div className="tongtu-toggles">
            <button type="button" className={crossing.control === 'zebra' ? 'tongtu-toggle on' : 'tongtu-toggle'} onClick={blurAfter(() => app.setMidCrossingControl('zebra'))}>
              斑马线
            </button>
            <button type="button" className={crossing.control === 'button' ? 'tongtu-toggle on' : 'tongtu-toggle'} onClick={blurAfter(() => app.setMidCrossingControl('button'))}>
              行人按钮信号
            </button>
          </div>
        </div>
      </div>
      <div className="tongtu-traffic-actions">
        <span className="tongtu-traffic-note">{crossing.control === 'zebra' ? '车辆在横道前让行人' : '没人按按钮时车辆一直绿灯，有人按了才放行行人'}</span>
        <button type="button" className="tongtu-btn" onClick={blurAfter(() => app.removeMidCrossing())}>
          删除横道
        </button>
      </div>
    </div>
  );
}

const UTURN_CHOICES = [
  { id: 'zone', label: '路段掉头段', hint: '在进口道前一段路上掉头，路口里不掉头（默认）' },
  { id: 'inside', label: '路口内掉头', hint: '在路口路面里掉头' },
  { id: 'none', label: '禁止掉头', hint: '这个路口所有进口道都不能掉头' },
] as const;

/** 路口细项页：选中路口的掉头方式、掉头段长度和每条臂的人行横道。 */
export function JunctionDetailPanel({ app, detail }: { app: AppApi; detail: JunctionDetailInfo | null }) {
  if (!detail) return <div className="tongtu-traffic-empty">点击一个路口，设掉头方式、删除或挪动人行横道</div>;
  return (
    <div className="tongtu-traffic-edit">
      <div className="tongtu-traffic-row">
        <span>掉头方式</span>
        <div className="tongtu-segmented">
          {UTURN_CHOICES.map((c) => (
            <button key={c.id} type="button" className={detail.uturn === c.id ? 'active' : ''} title={c.hint} onClick={blurAfter(() => app.setJunctionUturn(c.id))}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      {detail.uturn === 'zone' && (
        <>
          <div className="tongtu-traffic-row">
            <span>掉头段长度</span>
            <div className="tongtu-elev-row">
              <button
                type="button"
                className="tongtu-step"
                disabled={detail.zoneLength - ZONE_STEP < detail.zoneMin}
                onClick={blurAfter(() => app.setJunctionUturn('zone', detail.zoneLength - ZONE_STEP))}
              >
                −
              </button>
              <span className="tongtu-elev tongtu-solid-value">{detail.zoneLength} m</span>
              <button
                type="button"
                className="tongtu-step"
                disabled={detail.zoneLength + ZONE_STEP > detail.zoneMax}
                onClick={blurAfter(() => app.setJunctionUturn('zone', detail.zoneLength + ZONE_STEP))}
              >
                +
              </button>
            </div>
          </div>
          {detail.noZoneArms.length > 0 && <div className="tongtu-traffic-note">{detail.noZoneArms.join('、')}的路段太短或车道不够，放不下掉头段，改在路口里掉头</div>}
        </>
      )}
      <div className="tongtu-traffic-note">人行横道：删掉后行人绕行；可往路口里挪，最多 {detail.crosswalks[0]?.shiftMax ?? 0} m</div>
      {detail.crosswalks.length === 0 && <div className="tongtu-traffic-note">这个路口没有人行横道（臂上没有人行道）</div>}
      {detail.crosswalks.map((c) => (
        <div key={c.segmentId} className="tongtu-traffic-row">
          <span>{c.name}</span>
          <div className="tongtu-elev-row">
            <button
              type="button"
              className="tongtu-step"
              disabled={c.removed || c.shift - CROSSWALK_SHIFT_STEP < 0}
              onClick={blurAfter(() => app.setJunctionCrosswalk(c.segmentId, { shift: c.shift - CROSSWALK_SHIFT_STEP }))}
            >
              −
            </button>
            <span className="tongtu-elev tongtu-solid-value">{c.removed ? '已删除' : c.shift === 0 ? '默认位置' : `内移 ${c.shift} m`}</span>
            <button
              type="button"
              className="tongtu-step"
              disabled={c.removed || c.shift + CROSSWALK_SHIFT_STEP > c.shiftMax}
              onClick={blurAfter(() => app.setJunctionCrosswalk(c.segmentId, { shift: c.shift + CROSSWALK_SHIFT_STEP }))}
            >
              +
            </button>
            <button
              type="button"
              className="tongtu-toggle"
              onClick={blurAfter(() => app.setJunctionCrosswalk(c.segmentId, c.removed ? null : { removed: true }))}
            >
              {c.removed ? '恢复' : '删除'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
