import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BulldozeIcon, CarIcon, EditIcon, InfoIcon, PauseIcon, RedoIcon, RoadIcon, UndoIcon } from '../../icons';
import { Button, Card, Chip, GroupTitle, Hint, ListRow, Panel, Segmented, Stepper, Switch, Tabs, Toast, Toolbar, ToolbarSeparator, ToolButton } from '../index';

/** 规范页：页上的组件就是游戏里用的组件，颜色和字号从 CSS 变量和实际渲染结果读出，不重抄数值 */

const COLORS: { name: string; use: string }[] = [
  { name: '--ui-panel', use: '面板、工具条、圆形按钮' },
  { name: '--ui-card', use: '卡片、数字结论块' },
  { name: '--ui-row', use: '列表行默认' },
  { name: '--ui-row-hover', use: '列表行悬停' },
  { name: '--ui-control', use: '次要按钮、加减、小标签' },
  { name: '--ui-control-hover', use: '控件悬停' },
  { name: '--ui-hover', use: '文字按钮、分页、工具条按钮悬停' },
  { name: '--ui-sunken', use: '分段选择、倍速组的槽' },
  { name: '--ui-line', use: '分隔线、面板边框' },
  { name: '--ui-text', use: '正文、数字' },
  { name: '--ui-text-2', use: '标签、说明、未选中的分页' },
  { name: '--ui-text-3', use: '补充说明、箭头' },
  { name: '--ui-accent', use: '主色：选中的工具、分段、开关' },
  { name: '--ui-accent-hover', use: '主要按钮悬停' },
  { name: '--ui-accent-press', use: '主要按钮按下' },
  { name: '--ui-accent-text', use: '深色底上的蓝色文字' },
  { name: '--ui-on-accent', use: '主色底上的文字' },
  { name: '--ui-selected', use: '选中的卡片、次要按钮、小标签的底' },
  { name: '--ui-selected-line', use: '选中的描边' },
  { name: '--ui-selected-text', use: '选中的次要按钮、小标签文字' },
  { name: '--ui-knob', use: '开关关闭时的圆点' },
  { name: '--ui-success', use: '成功' },
  { name: '--ui-success-text', use: '成功文字' },
  { name: '--ui-warning', use: '警告' },
  { name: '--ui-warning-text', use: '警告文字' },
  { name: '--ui-warning-bg', use: '警告提示条底' },
  { name: '--ui-error', use: '错误、危险操作' },
  { name: '--ui-error-text', use: '错误文字' },
  { name: '--ui-error-bg', use: '错误提示条底' },
  { name: '--ui-traffic-1', use: '路况：畅通' },
  { name: '--ui-traffic-2', use: '路况：基本畅通' },
  { name: '--ui-traffic-3', use: '路况：轻度拥堵' },
  { name: '--ui-traffic-4', use: '路况：中度拥堵' },
  { name: '--ui-traffic-5', use: '路况：严重拥堵' },
  { name: '--ui-mode-car', use: '出行方式：开车' },
  { name: '--ui-mode-walk', use: '出行方式：步行' },
  { name: '--ui-mode-bike', use: '出行方式：骑车' },
];

const TYPES: { use: string; style: { fontSize: string; fontWeight: string } }[] = [
  { use: '数字结论', style: { fontSize: 'var(--ui-fs-number)', fontWeight: 'var(--ui-fw-strong)' } },
  { use: '面板标题', style: { fontSize: 'var(--ui-fs-title)', fontWeight: 'var(--ui-fw-strong)' } },
  { use: '正文、按钮、分页（按钮、分页 500）', style: { fontSize: 'var(--ui-fs-body)', fontWeight: 'var(--ui-fw-medium)' } },
  { use: '标签、说明、组名、工具条文字', style: { fontSize: 'var(--ui-fs-small)', fontWeight: 'var(--ui-fw-medium)' } },
  { use: '快捷键标记', style: { fontSize: 'var(--ui-fs-key)', fontWeight: 'var(--ui-fw-normal)' } },
];

const RADII: [string, string][] = [
  ['--ui-r-panel', '面板'],
  ['--ui-r-toolbar', '工具条'],
  ['--ui-r-card', '卡片、数字结论块'],
  ['--ui-r-control', '按钮、分页、分段、列表行'],
  ['--ui-r-pill', '胶囊'],
];

function Swatch({ name, use }: { name: string; use: string }) {
  const [value, setValue] = useState('');
  useLayoutEffect(() => {
    setValue(getComputedStyle(document.documentElement).getPropertyValue(name).trim());
  }, [name]);
  return (
    <div className="kit-swatch">
      <i>
        <b style={{ ['--c' as string]: `var(${name})` }} />
      </i>
      <div>
        <code>{name}</code>
        <span>
          {value} · {use}
        </span>
      </div>
    </div>
  );
}

/** 读出元素实际渲染出的字号字重，显示在样例旁 */
function TypeRow({ use, style }: { use: string; style: { fontSize: string; fontWeight: string } }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState('');
  useLayoutEffect(() => {
    const css = getComputedStyle(ref.current!);
    setText(`${css.fontSize} / ${css.fontWeight}`);
  }, []);
  return (
    <div>
      <small>
        {use}：{text}
      </small>
      <span ref={ref} style={style}>
        平均车速 38 km/h
      </span>
    </div>
  );
}

function RadiusRow({ name, use }: { name: string; use: string }) {
  const [value, setValue] = useState('');
  useLayoutEffect(() => {
    setValue(getComputedStyle(document.documentElement).getPropertyValue(name).trim());
  }, [name]);
  return (
    <span>
      {use}：{value}
    </span>
  );
}

/** 一个组件四种状态各一行：默认、悬停（固定显示）、选中、禁用 */
function States({ none = [], children }: { none?: ('hover' | 'selected')[]; children: (state: 'default' | 'hover' | 'selected' | 'disabled') => ReactNode }) {
  const rows: ['default' | 'hover' | 'selected' | 'disabled', string][] = [
    ['default', '默认'],
    ['hover', '悬停'],
    ['selected', '选中'],
    ['disabled', '禁用'],
  ];
  return (
    <div className="kit-rows">
      {rows.map(([state, name]) => (
        <div key={state} style={{ display: 'contents' }}>
          <span className="kit-state">{name}</span>
          <div className="kit-cell">{none.includes(state as 'hover' | 'selected') ? <span className="kit-none">无此状态</span> : children(state)}</div>
        </div>
      ))}
    </div>
  );
}

function Card2({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`kit-card ui-glass${wide ? ' kit-wide' : ''}`}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const noop = () => {};

export function UiKit() {
  const [tab, setTab] = useState('a');
  const [seg, setSeg] = useState('a');
  const [chip, setChip] = useState(true);
  const [sw, setSw] = useState(true);
  const [value, setValue] = useState(12);
  const segItems = (hoverIndex: number, disabled?: boolean) => [
    { value: 'a', label: '无控制', keyHint: '1', forceHover: hoverIndex === 0, disabled },
    { value: 'b', label: '让行', keyHint: '2', forceHover: hoverIndex === 1, disabled },
    { value: 'c', label: '信号灯', keyHint: '3', forceHover: hoverIndex === 2, disabled },
  ];

  return (
    <div className="kit ui-scope">
      <h1>界面组件库</h1>
      <p className="kit-lead">页上的组件就是游戏里用的组件；颜色、字号、圆角从变量和实际渲染读出。规范见 docs/design/ui-style.md、ui-components.md。悬停行是固定显示的悬停样式，鼠标放上去也能看到真实悬停。</p>
      <div className="kit-grid">
        <Card2 title="按钮">
          <States>
            {(s) => (
              <>
                <Button kind="primary" forceHover={s === 'hover'} selected={s === 'selected'} disabled={s === 'disabled'}>
                  {s === 'selected' ? '开始（按下）' : '开始'}
                </Button>
                <Button kind="secondary" forceHover={s === 'hover'} selected={s === 'selected'} disabled={s === 'disabled'}>
                  调红绿灯时间
                </Button>
                <Button kind="text" forceHover={s === 'hover'} selected={s === 'selected'} disabled={s === 'disabled'}>
                  更多数据
                </Button>
                <Button kind="danger" forceHover={s === 'hover'} selected={s === 'selected'} disabled={s === 'disabled'}>
                  {s === 'selected' ? '确认拆除' : '拆除'}
                </Button>
              </>
            )}
          </States>
        </Card2>

        <Card2 title="分页">
          <States>
            {(s) => (
              <Tabs
                value={s === 'selected' ? 'a' : 'x'}
                onChange={noop}
                items={[
                  { value: 'a', label: '概览' },
                  { value: 'b', label: '道路', forceHover: s === 'hover', disabled: s === 'disabled' },
                  { value: 'c', label: '出行', disabled: s === 'disabled' },
                ]}
              />
            )}
          </States>
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'a', label: '概览' },
              { value: 'b', label: '道路' },
              { value: 'c', label: '出行' },
            ]}
          />
        </Card2>

        <Card2 title="分段选择（几选一）">
          <States>
            {(s) => <Segmented value={s === 'selected' ? 'c' : 'x'} onChange={noop} items={segItems(s === 'hover' ? 1 : -1, s === 'disabled')} />}
          </States>
          <Segmented value={seg} onChange={setSeg} items={segItems(-1)} />
        </Card2>

        <Card2 title="小标签（可多选）">
          <States>
            {(s) => (
              <>
                <Chip selected={s === 'selected'} onChange={noop} forceHover={s === 'hover'} disabled={s === 'disabled'}>
                  吸附
                </Chip>
                <Chip selected={s === 'selected'} onChange={noop} forceHover={s === 'hover'} disabled={s === 'disabled'}>
                  对齐
                </Chip>
              </>
            )}
          </States>
          <Chip selected={chip} onChange={setChip}>
            可点击：吸附
          </Chip>
        </Card2>

        <Card2 title="开关">
          <States none={['hover']}>
            {(s) => (
              <Switch on={s === 'selected'} onChange={noop} disabled={s === 'disabled'}>
                允许掉头
              </Switch>
            )}
          </States>
          <Switch on={sw} onChange={setSw}>
            可点击：人行横道
          </Switch>
        </Card2>

        <Card2 title="加减">
          <States none={['selected']}>
            {(s) => <Stepper text="12 秒" onMinus={noop} onPlus={noop} forceHover={s === 'hover'} disabled={s === 'disabled'} />}
          </States>
          <Stepper text={`${value} 秒`} onMinus={() => setValue(value - 1)} onPlus={() => setValue(value + 1)} />
        </Card2>

        <Card2 title="列表行">
          <States none={['selected']}>
            {(s) => (
              <div style={{ width: 300 }}>
                <ListRow
                  leading={<span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--ui-traffic-4)' }} />}
                  meta="等 52 秒"
                  forceHover={s === 'hover'}
                  disabled={s === 'disabled'}
                  onClick={noop}
                >
                  人民路 × 中山路
                </ListRow>
              </div>
            )}
          </States>
        </Card2>

        <Card2 title="工具条按钮和工具条">
          <States>
            {(s) => <ToolButton icon={<RoadIcon />} label="道路" selected={s === 'selected'} forceHover={s === 'hover'} disabled={s === 'disabled'} title="道路（R）" />}
          </States>
          <Toolbar>
            <ToolButton icon={<PauseIcon />} label="暂停" />
            <ToolbarSeparator />
            <ToolButton icon={<InfoIcon />} label="信息" />
            <ToolButton icon={<RoadIcon />} label="道路" selected />
            <ToolButton icon={<EditIcon />} label="编辑" />
            <ToolButton icon={<CarIcon />} label="交通" />
            <ToolButton icon={<BulldozeIcon />} label="拆除" />
            <ToolbarSeparator />
            <ToolButton icon={<UndoIcon />} label="撤销" />
            <ToolButton icon={<RedoIcon />} label="重做" disabled />
          </Toolbar>
        </Card2>

        <Card2 title="提示条">
          <div className="kit-toasts">
            <Toast kind="success">已保存</Toast>
            <Toast kind="warning" onClose={noop}>这里太陡：坡度 9%，次干路最大 6%</Toast>
            <Toast kind="error" onClose={noop}>保存失败：存储空间不足</Toast>
            <Hint>点地图放下起点</Hint>
          </div>
        </Card2>

        <Card2 title="面板" wide>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            <div style={{ width: 360 }}>
              <Panel title="人民路 × 中山路" subtitle="信号路口 · 4 个进口" onClose={noop}>
                <Card>
                  <div className="ui-panel-sub">平均车速</div>
                  <div className="ui-number">38 <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--ui-text-2)' }}>km/h</span></div>
                  <div style={{ fontSize: 12, color: 'var(--ui-success-text)' }}>比 5 分钟前快 2 km/h</div>
                </Card>
                <GroupTitle>管制方式</GroupTitle>
                <Segmented value="c" onChange={noop} items={[{ value: 'a', label: '无控制' }, { value: 'b', label: '让行' }, { value: 'c', label: '信号灯' }]} />
                <GroupTitle>进口</GroupTitle>
                <ListRow meta="8 辆" onClick={noop}>南进口</ListRow>
                <Button kind="danger">拆除</Button>
              </Panel>
            </div>
            <div style={{ width: 360 }}>
              <Panel
                tabs={<Tabs value="a" onChange={noop} items={[{ value: 'a', label: '概览' }, { value: 'b', label: '道路' }, { value: 'c', label: '出行' }]} />}
                onClose={noop}
              >
                <div className="ui-panel-sub">按类别分页的面板用分页代替标题</div>
              </Panel>
            </div>
          </div>
        </Card2>

        <Card2 title="颜色（变量名、值、用途）" wide>
          <div className="kit-swatches">
            {COLORS.map((c) => (
              <Swatch key={c.name} {...c} />
            ))}
          </div>
        </Card2>

        <Card2 title="字号和字重（读自实际渲染）">
          <div className="kit-type">
            {TYPES.map((t) => (
              <TypeRow key={t.use} {...t} />
            ))}
          </div>
        </Card2>

        <Card2 title="圆角">
          <div className="kit-sizes">
            {RADII.map(([name, use]) => (
              <RadiusRow key={name} name={name} use={use} />
            ))}
          </div>
        </Card2>
      </div>
    </div>
  );
}
