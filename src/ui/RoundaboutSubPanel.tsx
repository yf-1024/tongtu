import type { AppApi } from '../app/AppApi';
import { ROUNDABOUT_ADVISED_RADIUS_MAX, ROUNDABOUT_ADVISED_RADIUS_MIN, ringSpeedKmh } from '../core/network/roundabout';
import { ROUNDABOUT_RADIUS_LIMITS, type RoundaboutPanelInfo } from '../tools/RoundaboutTool';
import { Segmented, Stepper } from './components';
import { OptionRow } from './RoadSubPanel';

/** 环岛模式的说明卡片，和道路卡片叠在同一格里：不是环岛模式时隐藏但保留占位，面板大小不变。 */
export function RoundaboutCards({ shown }: { shown: boolean }) {
  return (
    <div className={shown ? 'tongtu-cards' : 'tongtu-cards inactive'} aria-hidden={!shown}>
      <div className="tongtu-card-group">
        <div className="tongtu-card-group-title">建环岛</div>
        <p className="tongtu-hint-text">
          1. 点圆心（通常在几条路交汇处）
          <br />
          2. 移动鼠标定中心岛半径，也可按 [ ] 调整
          <br />
          3. 再点一下放下；按住拖动、松开也可放下
          <br />
          绿色可建，黄色有规范建议，红色不能建
        </p>
      </div>
    </div>
  );
}

/** 环岛模式的选项：中心岛半径、环道车道数。 */
export function RoundaboutOptions({ app, info }: { app: AppApi; info: RoundaboutPanelInfo }) {
  return (
    <>
      <OptionRow label="中心岛半径" title={`GB 50647 建议 ${ROUNDABOUT_ADVISED_RADIUS_MIN}～${ROUNDABOUT_ADVISED_RADIUS_MAX} m；环道限速按半径取 20～40 km/h`}>
        <Stepper
          text={`${info.radius} m · ${ringSpeedKmh(info.radius)} km/h`}
          title="中心岛半径和环道设计速度（[ ] 一次 1 m，Shift 一次 5 m）"
          minusDisabled={info.radius <= ROUNDABOUT_RADIUS_LIMITS.min}
          plusDisabled={info.radius >= ROUNDABOUT_RADIUS_LIMITS.max}
          onMinus={() => app.setRoundaboutRadius(info.radius - 1)}
          onPlus={() => app.setRoundaboutRadius(info.radius + 1)}
        />
      </OptionRow>
      <OptionRow label="环道车道">
        <Segmented
          value={String(info.lanes)}
          onChange={(v) => app.setRoundaboutLanes(v === '2' ? 2 : 1)}
          items={[
            { value: '1', label: '1 车道', title: '单车道环道' },
            { value: '2', label: '2 车道', title: '双车道环道（环道车道数不应少于进口车道数）' },
          ]}
        />
      </OptionRow>
    </>
  );
}
