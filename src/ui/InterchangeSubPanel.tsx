import type { ReactNode } from 'react';
import type { AppApi } from '../app/AppApi';
import {
  type InterchangeForm,
  type InterchangeTier,
  INTERCHANGE_FORM_NAMES,
  INTERCHANGE_TIER_NAMES,
  TIERED_FORMS,
} from '../core/network/interchangeTemplate';
import type { InterchangePanelInfo } from '../tools/InterchangeTool';
import { Segmented } from './components';
import './panels.css';

// 道路面板"立交"模式的内容：卡片区放立交形式卡片，选项栏放规格。面板框架、模式按钮由 RoadSubPanel 提供，三种模式下位置和大小相同。

const FORMS: readonly InterchangeForm[] = ['diamond', 'spui', 'parclo', 'cloverleaf'];
const TIERS: readonly InterchangeTier[] = ['standard', 'compact'];

/** 各形式的适用条件（卡片悬停说明）。 */
const FORM_TITLES: Readonly<Record<InterchangeForm, string>> = {
  diamond: '上层是双幅快速路或高速公路，下层是主干路等双向道路。四条匝道接到被交路上主线两侧的两个端部路口（JTG/T D21-2014 第 6.4.7 条）。',
  spui: '上层是双幅快速路或高速公路，下层是主干路等双向道路，主线比被交路高 6.5 m 以上。四条匝道汇到主线正下方的一个三相位信号路口。',
  parclo:
    '上层是双幅快速路或高速公路，下层是主干路等双向道路。A 型：出口斜匝道、入口环形匝道，在每幅驶向被交路之前的两个对角象限，端部路口设信号灯（JTG/T D21-2014 第 6.4.5 条）。',
  cloverleaf: '两条都是双幅快速路或高速公路。四条环形匝道、四条外侧匝道，上层主线两侧设集散车道。',
};

/** 卡片上的一句适用条件。 */
const FORM_METAS: Readonly<Record<InterchangeForm, string>> = {
  diamond: '主线下接主干路等，两个端部路口',
  spui: '主线下接主干路等，一个信号路口',
  parclo: '主线下接主干路等，端部设信号灯',
  cloverleaf: '两条快速路或高速公路相交',
};

const TIER_TITLES: Readonly<Record<InterchangeTier, string>> = {
  standard: '环形匝道、外侧匝道的半径取一般值。',
  compact: '环形匝道、外侧匝道的半径取极限值，占地更小；规划会提示"低于一般值"。',
};

/** 平面示意：横线是上层主线，竖线是被交路，细线是匝道。 */
const FORM_ICONS: Readonly<Record<InterchangeForm, ReactNode>> = {
  diamond: (
    <>
      <path d="M8 21 L22 6 M40 21 L26 6 M8 27 L22 42 M40 27 L26 42" />
    </>
  ),
  spui: (
    <>
      <path d="M6 21 Q18 20 23 24 M42 21 Q30 20 25 24 M6 27 Q18 28 23 24 M42 27 Q30 28 25 24" />
    </>
  ),
  parclo: (
    <>
      <circle cx="17" cy="15" r="6" />
      <circle cx="31" cy="33" r="6" />
      <path d="M6 21 L22 6 M42 27 L26 42" />
    </>
  ),
  cloverleaf: (
    <>
      <circle cx="17" cy="15" r="6" />
      <circle cx="31" cy="15" r="6" />
      <circle cx="17" cy="33" r="6" />
      <circle cx="31" cy="33" r="6" />
    </>
  ),
};

/** 立交形式卡片，和道路卡片叠在同一格里：不是立交模式时隐藏但保留占位，面板大小不变。 */
export function InterchangeCards({ app, info, shown }: { app: AppApi; info: InterchangePanelInfo; shown: boolean }) {
  return (
    <div className={shown ? 'tongtu-cards' : 'tongtu-cards inactive'} aria-hidden={!shown}>
      {FORMS.map((f) => (
        <button
          key={f}
          type="button"
          title={FORM_TITLES[f]}
          className={info.form === f ? 'tongtu-card tongtu-ic-card active' : 'tongtu-card tongtu-ic-card'}
          onClick={() => app.setInterchangeForm(f)}
        >
          <svg className="tongtu-ic-icon" viewBox="0 0 48 48" aria-hidden="true">
            <path className="main" d="M0 24 H48" />
            <path className={f === 'cloverleaf' ? 'main' : undefined} d="M24 0 V48" />
            {FORM_ICONS[f]}
          </svg>
          <span className="tongtu-ic-text">
            <span className="tongtu-card-name">{INTERCHANGE_FORM_NAMES[f]}</span>
            <span className="tongtu-ic-meta">{FORM_METAS[f]}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** 立交模式的选项：规格，只有分档的形式有。 */
export function InterchangeOptions({ app, info }: { app: AppApi; info: InterchangePanelInfo }) {
  if (!TIERED_FORMS.has(info.form)) return null;
  return (
    <div className="panel-row">
      <span className="row-label">规格</span>
      <Segmented
        items={TIERS.map((t) => ({ value: t, label: INTERCHANGE_TIER_NAMES[t], title: TIER_TITLES[t] }))}
        value={info.tier}
        onChange={(t) => app.setInterchangeTier(t)}
      />
    </div>
  );
}
