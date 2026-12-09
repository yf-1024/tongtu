import { GRADE_MAX } from '../core/network/rules';
import type { EntryState } from './roadPenTypes';

/** 键入的锁定半径上限（米）。 */
const MAX_LOCK_RADIUS = 20000;

/** handleKey 需要从修路笔取的信息和要通知的事。 */
export interface EntryHost {
  /** 匝道笔接管点击，或曲线模式：半径才有意义。 */
  radiusAllowed(): boolean;
  notify(text: string): void;
  /** 当前横断面的半径规范档位（极限值、一般值）。 */
  presets(): { name: string; value: number }[];
  /** 状态变了：要重新吸附和规划；resetCandidate 为 true 时 Tab 切换的候选序号归零。 */
  changed(resetCandidate: boolean): void;
}

/** R、G 共用的键入框：R 半径（米）锁定圆弧，G 坡度（%）按坡度建造。 */
export class PenEntry {
  /** 按坡度建造：终点高程 = 起点高程 + 坡度 × 弧长；null 表示按离地高度。 */
  gradePercent: number | null = null;
  /** R 锁定的圆弧半径（米）；null 为自动。 */
  lockedRadius: number | null = null;
  /** 正在键入的数值（半径或坡度）；null 表示没在输入。 */
  entry: EntryState | null = null;

  /** 没在输入时 G 开始键入坡度，R 开始键入半径（已锁定时取消锁定）；输入中按 R、G 切换对象。 */
  handleKey(e: KeyboardEvent, host: EntryHost): boolean {
    const entry = this.entry;
    const isR = e.code === 'KeyR';
    const isG = e.code === 'KeyG';
    let resetCandidate = false;
    if (!entry) {
      if (isG) this.entry = { kind: 'grade', text: '' };
      else if (isR) {
        if (!host.radiusAllowed()) {
          host.notify('半径只在曲线模式（2）下用');
          return true;
        }
        if (this.lockedRadius !== null) {
          this.lockedRadius = null;
          resetCandidate = true;
        } else this.entry = { kind: 'radius', text: '' };
      } else return false;
      host.changed(resetCandidate);
      return true;
    }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      const v = Number(entry.text);
      if (entry.kind === 'grade') {
        this.gradePercent = entry.text === '' || !Number.isFinite(v) ? null : Math.max(-GRADE_MAX * 100, Math.min(GRADE_MAX * 100, v));
      } else if (entry.text !== '' && Number.isFinite(v) && v > 0) {
        this.lockedRadius = Math.min(MAX_LOCK_RADIUS, v);
        resetCandidate = true;
      }
      this.entry = null;
    } else if (e.code === 'Escape') {
      this.entry = null;
    } else if (e.code === 'Backspace') {
      this.entry = { kind: entry.kind, text: entry.text.slice(0, -1) };
    } else if (isR) {
      if (entry.kind === 'radius') {
        const presets = host.presets();
        const at = presets.findIndex((p) => p.name === entry.preset);
        const next = presets[(at + 1) % presets.length];
        if (next) this.entry = { kind: 'radius', text: String(next.value), preset: next.name };
      } else this.entry = { kind: 'radius', text: '' };
    } else if (isG) {
      this.entry = { kind: 'grade', text: '' };
    } else if (/^[0-9]$/.test(e.key) || (e.key === '.' && !entry.text.includes('.')) || (e.key === '-' && entry.kind === 'grade' && entry.text === '')) {
      this.entry = { kind: entry.kind, text: entry.text + e.key };
    } else {
      return true;
    }
    host.changed(resetCandidate);
    return true;
  }
}
