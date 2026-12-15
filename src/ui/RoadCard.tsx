import type { CrossSectionInfo } from './store';

/** 一张横断面卡片：横断面示意条、名称、格数、宽度、限速。修路子面板和右侧编辑面板共用。 */
function trim(x: number): string {
  return String(Number(x.toFixed(1)));
}

export function RoadCard({ info, selected, disabled = false, onSelect }: { info: CrossSectionInfo; selected: boolean; disabled?: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      className={selected ? 'tongtu-card active' : 'tongtu-card'}
      title={disabled ? `${info.fullName}（不能替换为这一类，需先拆除）` : info.fullName}
      disabled={disabled}
      onClick={onSelect}
    >
      <div className="tongtu-strip" aria-hidden="true">
        {info.strip.map((p, i) => (
          <span
            key={i}
            style={{
              flexGrow: p.width,
              background: p.color,
              boxShadow: p.divider ? `inset 1px 0 0 ${p.divider}` : undefined,
            }}
          />
        ))}
      </div>
      <div className="tongtu-card-name">{info.name}</div>
      <div className="tongtu-card-meta">
        {info.cells} 格 · {trim(info.width)} m · 限速 {info.speedLimitKmh}
      </div>
    </button>
  );
}
