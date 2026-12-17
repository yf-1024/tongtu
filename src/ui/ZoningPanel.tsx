import { Fragment } from 'react';
import type { AppApi } from '../app/AppApi';
import { FAR_RANGE, HEIGHT_RANGE, INTENSITIES, INTENSITY_NAMES, LAND_USE_CODES, LAND_USE_NAMES, BRUSH_USES, SHARE_RANGE, SHOP_USES } from '../core/parcels/landUse';
import { FACILITIES, FACILITY_KINDS, facilityName, facilityScale } from '../core/parcels/facilities';
import { ROAD_CLASS_NAMES } from '../core/network/roadClassNames';
import { defaultLayout, LAYOUT_NAMES, LAYOUTS } from '../core/parcels/layouts';
import type { Intensity, LandUse, Layout } from '../core/parcels/types';
import { LAND_USE_COLORS } from '../render/ParcelOverlay';
import { areaText, floorAreaText } from '../tools/ZoningTool';
import type { SelectedParcelInfo, ZoningBrush } from '../tools/zoningPanel';
import { Button, GroupTitle, Panel, Segmented, Stepper } from './components';
import { ParcelStatsSection } from './ParcelStatsSection';
import { OptionRow } from './RoadSubPanel';
import { useUiStore } from './store';
import { hexColor } from './trafficFormat';
import './zoning.css';

/** 选中"区划"时出现在屏幕右侧：上面是刷用地的画笔，下面是选中地块的性质和指标。 */
export function ZoningPanel({ app }: { app: AppApi }) {
  const active = useUiStore((s) => s.activeToolId === 'zoning');
  const info = useUiStore((s) => s.zoning);
  if (!active) return null;
  return (
    <div className="ui-scope zoning-panel">
      <Panel title="区划" subtitle="刷用地、画切分线">
        {info.selected && <ParcelSection app={app} parcel={info.selected} />}
        <BrushSection app={app} brush={info.brush} />
      </Panel>
    </div>
  );
}

function BrushSection({ app, brush }: { app: AppApi; brush: ZoningBrush }) {
  return (
    <>
      <GroupTitle>画笔 · 刷用地</GroupTitle>
      <UseGrid value={brush.use} onPick={(use) => app.setZoningBrush({ use: brush.use === use ? null : use })} />
      <OptionRow label="强度档">
        <IntensityPicker value={brush.intensity} onChange={(intensity) => app.setZoningBrush({ intensity })} />
      </OptionRow>
      {brush.use === 'mixed' && (
        <OptionRow label="商业占比" title="商业建筑面积占地上建筑面积的比例">
          <ShareStepper value={brush.commercialShare} onStep={(d) => app.setZoningBrush({ shareDelta: d })} />
        </OptionRow>
      )}
      <FacilityBrush app={app} brush={brush} />
      <div className="panel-note">
        {brush.use === null ? '选一种性质，再点地块或按住拖过几个地块。不拿画笔时点红线画切分线' : '点地块或按住拖过几个地块；再点一次所选性质或按 Esc 放下画笔'}
      </div>
    </>
  );
}

/** 放设施：选种类和规模档，再点地块里靠近红线的位置，自动切出子地块。 */
function FacilityBrush({ app, brush }: { app: AppApi; brush: ZoningBrush }) {
  const f = brush.facility;
  return (
    <>
      <GroupTitle>画笔 · 放设施</GroupTitle>
      <div className="zoning-uses">
        {FACILITY_KINDS.map((k) => (
          <Button key={k} selected={f?.kind === k} title={`${FACILITIES[k].name}：${LAND_USE_CODES.public}`} onClick={() => app.setZoningBrush({ facility: f?.kind === k ? null : { kind: k, scale: FACILITIES[k].scales[0]!.id } })}>
            <span className="zoning-swatch" style={{ background: hexColor(LAND_USE_COLORS.public) }} />
            {FACILITIES[k].name}
          </Button>
        ))}
      </div>
      {f && (
        <>
          <OptionRow label="规模" title="用地面积：有国标依据的档来自 GB 50180-2018 表 C.0.1，其余为暂定值">
            <Segmented items={FACILITIES[f.kind].scales.map((s) => ({ value: s.id, label: s.label }))} value={f.scale} onChange={(scale) => app.setZoningBrush({ facility: { kind: f.kind, scale } })} />
          </OptionRow>
          <div className="panel-note">用地约 {facilityScale(f)!.landArea} m²{facilityScale(f)!.source ? '' : '（暂定）'}。点地块里靠近红线的位置放下；再点一次所选设施或按 Esc 放下</div>
        </>
      )}
    </>
  );
}

function ParcelSection({ app, parcel }: { app: AppApi; parcel: SelectedParcelInfo }) {
  const m = parcel.marker;
  const spec = parcel.spec;
  const farStep = spec && spec.farMax < 0.5 ? 0.01 : 0.1;
  return (
    <div className="zoning-selected">
      <GroupTitle>所选地块</GroupTitle>
      {m && spec && parcel.floorArea && (
        <div className="zoning-facts zoning-summary">
          <span>面积</span>
          <b>{areaText(parcel.area)}</b>
          <span>性质</span>
          <b>{LAND_USE_NAMES[m.use]}</b>
          <span>强度档</span>
          <b>{m.facility ? facilityName(m.facility) : INTENSITY_NAMES[m.intensity]}</b>
          <span>建筑面积</span>
          <b>{floorAreaText(parcel.floorArea.total)}</b>
        </div>
      )}
      {!m && (
        <div className="zoning-facts zoning-summary">
          <span>面积</span>
          <b>{areaText(parcel.area)}</b>
        </div>
      )}
      <div className="zoning-sublabel">改所选地块的性质</div>
      <UseGrid value={m?.use ?? 'none'} onPick={(use) => app.setParcelUse(use)} />
      {m && spec && parcel.floorArea && (
        <>
          {m.facility ? (
            <OptionRow label="设施" title="设施的容积率、限高由规模档定，可在下面微调">
              <b>{facilityName(m.facility)}</b>
            </OptionRow>
          ) : (
            <OptionRow label="强度档" title={spec.source ? `${spec.label}，${spec.source}` : '暂定值'}>
              <IntensityPicker value={m.intensity} onChange={(i) => app.setParcelIntensity(i)} />
            </OptionRow>
          )}
          {m.use !== 'green' && (
            <OptionRow label="排法" title="楼栋、内部路、花园、配套的排布方式；默认按性质和档取">
              <Segmented
                items={LAYOUTS.map((l) => ({ value: l, label: LAYOUT_NAMES[l] }))}
                value={m.layout ?? defaultLayout(m.use, m.intensity)}
                onChange={(l: Layout) => app.setParcelLayout(l)}
              />
            </OptionRow>
          )}
          <OptionRow label="容积率" title={`本档 ${spec.farMin}～${spec.farMax}${spec.source ? `（${spec.source}）` : '（暂定）'}；可改到档外，超出上限时提示`}>
            <Stepper
              text={String(m.far)}
              minusDisabled={m.far <= FAR_RANGE.min}
              plusDisabled={m.far >= FAR_RANGE.max}
              onMinus={() => app.adjustParcelIndicators({ far: -farStep })}
              onPlus={() => app.adjustParcelIndicators({ far: farStep })}
            />
            <span className="zoning-range">本档 {spec.farMin}～{spec.farMax}</span>
          </OptionRow>
          <OptionRow label="限高" title={`本档 ${spec.height} m；可改到档外，超出时提示`}>
            <Stepper
              text={`${m.height} m`}
              minusDisabled={m.height <= HEIGHT_RANGE.min}
              plusDisabled={m.height >= HEIGHT_RANGE.max}
              onMinus={() => app.adjustParcelIndicators({ height: -3 })}
              onPlus={() => app.adjustParcelIndicators({ height: 3 })}
            />
            <span className="zoning-range">本档 {spec.height} m</span>
          </OptionRow>
          {m.use === 'mixed' && (
            <OptionRow label="商业占比" title="商业建筑面积占地上建筑面积的比例">
              <ShareStepper value={m.commercialShare!} onStep={(d) => app.adjustParcelIndicators({ commercialShare: d })} />
            </OptionRow>
          )}
          {SHOP_USES.has(m.use) && (
            <OptionRow label="沿街底商" title="临次干路、支路一侧的楼栋底层是商店，面积计入商业建筑面积">
              <Button selected={m.shops === true} disabled={parcel.shopFrontage < 1} onClick={() => app.setParcelShops(m.shops !== true)}>
                {m.shops ? '已开' : '关'}
              </Button>
            </OptionRow>
          )}
          <div className="zoning-facts">
            {(m.use === 'mixed' || parcel.floorArea.shop > 0) && (
              <>
                <span>其中商业</span>
                <b>{floorAreaText(parcel.floorArea.commercial)}</b>
                {m.use !== 'office' && (
                  <>
                    <span>其中住宅</span>
                    <b>{floorAreaText(parcel.floorArea.residential)}</b>
                  </>
                )}
                {parcel.floorArea.shop > 0 && (
                  <>
                    <span>底商</span>
                    <b>{floorAreaText(parcel.floorArea.shop)}</b>
                  </>
                )}
              </>
            )}
            <span>建筑密度</span>
            <b>≤ {Math.round(spec.coverageMax * 100)}%</b>
            <span>绿地率</span>
            <b>≥ {Math.round(spec.greenMin * 100)}%</b>
          </div>
          <div className="panel-note">
            {LAND_USE_CODES[m.use]} · {spec.source ? `${spec.label}，${spec.source}` : '非居住指标为暂定值'}
          </div>
          {parcel.warnings.map((w) => (
            <div key={w} className="panel-warn">
              {w}
            </div>
          ))}
          <DoorSection app={app} parcel={parcel} />
          <ParcelStatsSection app={app} marker={m.id} />
        </>
      )}
      {!m && <div className="panel-note">未规划。点下面的性质给它刷上</div>}
    </div>
  );
}

const DOOR_NAMES = { vehicle: '车行门', pedestrian: '人行门', road: '断头路成的门' } as const;

/** 地块的门：每个门开在哪种路上、是不是自动开的；拖过门以后可恢复自动。 */
function DoorSection({ app, parcel }: { app: AppApi; parcel: SelectedParcelInfo }) {
  return (
    <>
      <GroupTitle>门</GroupTitle>
      <div className="zoning-facts">
        {parcel.doors.map((d, i) => (
          <Fragment key={i}>
            <span>{DOOR_NAMES[d.kind]}</span>
            <b>
              {ROAD_CLASS_NAMES[d.roadClass]}
              {d.kind !== 'road' && (d.auto ? ' · 自动' : ' · 玩家放的')}
            </b>
          </Fragment>
        ))}
      </div>
      {parcel.doorWarnings.map((w) => (
        <div key={w} className="panel-warn">
          {w}
        </div>
      ))}
      <div className="panel-note">在地图上指着门（白点车行门、绿点人行门、橙点离路口不够远）按住沿红线拖动</div>
      {parcel.marker?.doors && (
        <Button title="去掉拖过的门，按规则重新开门" onClick={() => app.resetParcelDoors()}>
          门恢复自动
        </Button>
      )}
    </>
  );
}

/** 六种性质和"清除"的按钮，带性质颜色的色块。 */
function UseGrid({ value, onPick }: { value: LandUse | 'none' | null; onPick: (use: LandUse | 'none') => void }) {
  return (
    <div className="zoning-uses">
      {BRUSH_USES.map((u) => (
        <Button key={u} selected={value === u} title={LAND_USE_CODES[u]} onClick={() => onPick(u)}>
          <span className="zoning-swatch" style={{ background: hexColor(LAND_USE_COLORS[u]) }} />
          {LAND_USE_NAMES[u]}
        </Button>
      ))}
      <Button selected={value === 'none'} title="清除规划：地块回到未规划" onClick={() => onPick('none')}>
        <span className="zoning-swatch zoning-swatch-none" />
        未规划
      </Button>
    </div>
  );
}

function IntensityPicker({ value, onChange }: { value: Intensity; onChange: (i: Intensity) => void }) {
  return <Segmented items={INTENSITIES.map((i) => ({ value: i, label: INTENSITY_NAMES[i] }))} value={value} onChange={onChange} />;
}

/** 商业占比每次加减 5%。 */
function ShareStepper({ value, onStep }: { value: number; onStep: (delta: number) => void }) {
  return (
    <Stepper
      text={`${Math.round(value * 100)}%`}
      minusDisabled={value - 0.05 < SHARE_RANGE.min - 1e-9}
      plusDisabled={value + 0.05 > SHARE_RANGE.max + 1e-9}
      onMinus={() => onStep(-0.05)}
      onPlus={() => onStep(0.05)}
    />
  );
}
