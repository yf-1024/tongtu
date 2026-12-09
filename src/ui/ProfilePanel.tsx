import { useRef, useState } from "react";
import type { AppApi } from "../app/AppApi";
import type { ProfileData } from "../core/network/longitudinalProfile";
import { MIN_CLEARANCE, belowLimitText } from "../core/network/rules";
import type { NodeId } from "../core/network/types";
import { useUiStore } from "./store";

// 纵断面图（决策记录"隧道建造与地下视图"）：横轴沿路距离，竖轴高程（竖向放大，标尺是真实米数）。
// 地面线、路面线（按坡度对规范的档位着色）、变坡点、交点净空、洞口、分层底色；调整工具里能竖直拖变坡点。

const W = 720;
const H = 200;
const LEFT = 46;
const RIGHT = 12;
const TOP = 14;
const BOTTOM = 22;
const PLOT_W = W - LEFT - RIGHT;
const PLOT_H = H - TOP - BOTTOM;
const MIN_RANGE = 12;
const COLLAPSED_KEY = "tongtu.profileCollapsed";
/** 拖动时高程取整到的步长（米）。 */
const DRAG_STEP = 0.1;

interface Range {
  readonly min: number;
  readonly max: number;
}

function loadCollapsed(): boolean {
  try {
    // 没存过时默认收起：纵断面是点开才看的细节入口
    return localStorage.getItem(COLLAPSED_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveCollapsed(v: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, v ? "1" : "0");
  } catch {
    // 本地存储不可用时只是不记住
  }
}

function rangeOf(data: ProfileData): Range {
  let min = Infinity;
  let max = -Infinity;
  for (const p of data.samples) {
    min = Math.min(min, p.ground, p.road);
    max = Math.max(max, p.ground, p.road);
  }
  for (const n of data.nodes) {
    min = Math.min(min, n.elevation);
    max = Math.max(max, n.elevation);
  }
  for (const c of data.crossings) {
    min = Math.min(min, c.other);
    max = Math.max(max, c.other);
  }
  const pad = Math.max(1.5, (max - min) * 0.1);
  min -= pad;
  max += pad;
  if (max - min < MIN_RANGE) {
    const mid = (max + min) / 2;
    min = mid - MIN_RANGE / 2;
    max = mid + MIN_RANGE / 2;
  }
  return { min, max };
}

function tickStep(range: number): number {
  for (const s of [1, 2, 5, 10, 20, 50]) if (range / s <= 6) return s;
  return 100;
}

const LAYER_FILL: Record<string, string> = {
  elevated: "rgba(120, 170, 255, 0.10)",
  ground: "transparent",
  open: "rgba(255, 200, 97, 0.14)",
  covered: "rgba(160, 120, 90, 0.26)",
};

const LEVEL_CLASS = { ok: "ok", warn: "warn", bad: "bad" } as const;

export function ProfilePanel({ app }: { app: AppApi }) {
  const profile = useUiStore((s) => s.profile);
  // 编辑模式里纵断面只在圆盘的"高度"分组里显示
  const hidden = useUiStore((s) => s.activeToolId === 'edit' && s.radial.stage !== 'height');
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const svgRef = useRef<SVGSVGElement>(null);
  // 拖动开始时冻结竖轴范围，避免图随光标重新缩放
  const [drag, setDrag] = useState<{
    id: NodeId;
    range: Range;
    z: number;
    start: number;
    offset: number;
  } | null>(null);
  if (!profile || hidden) return null;
  const toggle = (v: boolean) => {
    setCollapsed(v);
    saveCollapsed(v);
  };
  const { data } = profile;
  if (collapsed) {
    return (
      <div className="tongtu-profile collapsed tongtu-panel">
        <button type="button" onClick={() => toggle(false)}>
          纵断面图 ▴
        </button>
      </div>
    );
  }
  const range = drag?.range ?? rangeOf(data);
  const x = (s: number) => LEFT + (s / data.length) * PLOT_W;
  const y = (z: number) =>
    TOP + ((range.max - z) / (range.max - range.min)) * PLOT_H;
  const zOf = (clientY: number): number => {
    const box = svgRef.current!.getBoundingClientRect();
    const py = ((clientY - box.top) / box.height) * H;
    return (
      Math.round(
        (range.max - ((py - TOP) / PLOT_H) * (range.max - range.min)) /
          DRAG_STEP,
      ) * DRAG_STEP
    );
  };

  const step = tickStep(range.max - range.min);
  const ticks: number[] = [];
  for (let z = Math.ceil(range.min / step) * step; z <= range.max; z += step)
    ticks.push(z);
  const xStep =
    [20, 50, 100, 200, 500, 1000].find((s) => data.length / s <= 8) ?? 2000;
  const xTicks: number[] = [];
  for (let s = 0; s <= data.length; s += xStep) xTicks.push(s);

  const line = (
    pick: (p: ProfileData["samples"][number]) => number,
    from = 0,
    to = data.length,
  ) =>
    data.samples
      .filter((p) => p.s >= from - 1e-6 && p.s <= to + 1e-6)
      .map((p) => `${x(p.s).toFixed(1)},${y(pick(p)).toFixed(1)}`)
      .join(" ");
  const groundArea = `${x(0)},${TOP + PLOT_H} ${line((p) => p.ground)} ${x(data.length)},${TOP + PLOT_H}`;

  const notes: { text: string; tone: "warn" | "bad" }[] = [];
  data.segments.forEach((g, i) => {
    if (g.level === "ok") return;
    const at = data.segments.length > 1 ? `（第 ${i + 1} 段）` : "";
    notes.push({
      text: `纵坡 ${Math.abs(g.grade).toFixed(1)}%${at}，超过${g.tunnelRule ? "地下道路" : ""}${g.level === "bad" ? `最大值 ${g.max}%` : `一般值 ${g.general}%`}`,
      tone: g.level === "bad" ? "bad" : "warn",
    });
  });
  for (const v of data.verticalCurves)
    for (const w of v.warnings) notes.push({ text: w, tone: "bad" });
  for (const c of data.crossings)
    if (c.insufficient)
      notes.push({
        text: `净空不足：${belowLimitText(c.clearance, MIN_CLEARANCE)} m（至少 ${MIN_CLEARANCE} m）`,
        tone: "bad",
      });
  for (const w of data.warnings) notes.push({ text: w, tone: "bad" });
  for (const w of profile.warnings) notes.push({ text: w, tone: "warn" });
  if (profile.error)
    notes.push({ text: `不能这样改：${profile.error}`, tone: "bad" });

  const onDown = (e: React.PointerEvent, id: NodeId) => {
    if (!profile.editable) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    app.selectProfileNode(id);
    const start = data.nodes.find((n) => n.nodeId === id)!.elevation;
    const range0 = rangeOf(data);
    const box = svgRef.current!.getBoundingClientRect();
    const py = ((e.clientY - box.top) / box.height) * H;
    const pointerZ =
      range0.max - ((py - TOP) / PLOT_H) * (range0.max - range0.min);
    // 记下抓取点与节点的高差：节点按抓取时的偏移跟随指针，单击不会让它跳
    setDrag({ id, range: range0, z: start, start, offset: pointerZ - start });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const z =
      Math.round((zOf(e.clientY) - drag.offset) / DRAG_STEP) * DRAG_STEP;
    if (z === drag.z) return;
    setDrag({ ...drag, z });
    app.previewProfileNode(drag.id, z);
  };
  const onUp = (e: React.PointerEvent) => {
    if (!drag) return;
    (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    setDrag(null);
    // 没有拖动过（单击）：只选中，不提交
    if (drag.z === drag.start) app.cancelProfileDrag();
    else app.commitProfileNode(drag.id, drag.z);
  };

  return (
    <div className="tongtu-profile tongtu-panel">
      <div className="tongtu-profile-head">
        <span>
          纵断面图 · 全长 {Math.round(data.length)} m（横轴、竖轴单位：米）
          {profile.editable ? " · 竖直拖变坡点改高程" : "（只读）"}
        </span>
        <button type="button" title="收起纵断面图" onClick={() => toggle(true)}>
          收起 ▾
        </button>
      </div>
      <svg
        ref={svgRef}
        className="tongtu-profile-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="纵断面图"
      >
        <defs>
          <clipPath id="tongtu-profile-clip">
            <rect x={LEFT} y={TOP} width={PLOT_W} height={PLOT_H} />
          </clipPath>
        </defs>
        {ticks.map((z) => (
          <g key={z}>
            <line
              className="grid"
              x1={LEFT}
              x2={W - RIGHT}
              y1={y(z)}
              y2={y(z)}
            />
            <text className="tick" x={LEFT - 4} y={y(z) + 4} textAnchor="end">
              {z}
            </text>
          </g>
        ))}
        {xTicks.map((s) => (
          <text key={s} className="tick" x={x(s)} y={H - 6} textAnchor="middle">
            {s}
          </text>
        ))}
        <g clipPath="url(#tongtu-profile-clip)">
          {data.layers.map((l, i) => (
            <rect
              key={i}
              x={x(l.s0)}
              y={TOP}
              width={Math.max(0, x(l.s1) - x(l.s0))}
              height={PLOT_H}
              fill={LAYER_FILL[l.layer]}
            />
          ))}
          {data.verticalCurves.map((v) => (
            <rect
              key={v.nodeId}
              className={v.warnings.length > 0 ? "vcurve bad" : "vcurve"}
              x={x(v.s0)}
              y={TOP}
              width={Math.max(2, x(v.s1) - x(v.s0))}
              height={PLOT_H}
            />
          ))}
          <polygon className="earth" points={groundArea} />
          <polyline className="ground" points={line((p) => p.ground)} />
          {data.segments.map((g) => (
            <polyline
              key={g.segmentId}
              className={`road ${LEVEL_CLASS[g.level]}`}
              points={line((p) => p.road, g.s0, g.s1)}
            />
          ))}
          {data.crossings.map((c, i) => (
            <g key={i} className={c.insufficient ? "crossing bad" : "crossing"}>
              <line x1={x(c.s)} x2={x(c.s)} y1={y(c.road)} y2={y(c.other)} />
              <line
                className="other"
                x1={x(c.s) - 14}
                x2={x(c.s) + 14}
                y1={y(c.other)}
                y2={y(c.other)}
              />
              <text x={x(c.s) + 4} y={(y(c.road) + y(c.other)) / 2 + 4}>
                {c.insufficient ? belowLimitText(c.clearance, MIN_CLEARANCE) : c.clearance.toFixed(1)} m
              </text>
            </g>
          ))}
          {data.portals.map((s) => (
            <line
              key={s}
              className={data.portalWarn ? "portal bad" : "portal"}
              x1={x(s)}
              x2={x(s)}
              y1={TOP}
              y2={TOP + PLOT_H}
            />
          ))}
        </g>
        {data.segments.map((g) => {
          const w = x(g.s1) - x(g.s0);
          if (w < 46) return null;
          const mid = (g.s0 + g.s1) / 2;
          const p = data.samples.reduce((best, q) =>
            Math.abs(q.s - mid) < Math.abs(best.s - mid) ? q : best,
          );
          return (
            <text
              key={g.segmentId}
              className={`grade ${LEVEL_CLASS[g.level]}`}
              x={x(mid)}
              y={Math.max(TOP + 10, y(p.road) - 6)}
              textAnchor="middle"
            >
              {g.grade > 0 ? "+" : ""}
              {g.grade.toFixed(1)}%
            </text>
          );
        })}
        {data.nodes.map((n) => {
          const z = drag?.id === n.nodeId ? drag.z : n.elevation;
          const selected = profile.selectedNode === n.nodeId;
          return (
            <circle
              key={n.nodeId}
              className={`node${selected ? " selected" : ""}${profile.editable ? " editable" : ""}`}
              cx={x(n.s)}
              cy={y(z)}
              r={selected ? 6 : 4.5}
              onPointerDown={(e) => onDown(e, n.nodeId)}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={() => {
                setDrag(null);
                app.cancelProfileDrag();
              }}
            />
          );
        })}
      </svg>
      {notes.length > 0 && (
        <ul className="tongtu-profile-notes">
          {notes.map((n, i) => (
            <li key={i} className={n.tone}>
              {n.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
